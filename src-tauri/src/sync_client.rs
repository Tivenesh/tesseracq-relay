//! Legacy sync data types and regression tests. No HTTP transport is present.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;


#[derive(Debug, Serialize)]
pub struct PullRequest {
    pub since: Option<String>,
    pub since_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tables: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct PullResponse {
    #[serde(default)]
    pub profiles: Option<Vec<Value>>,
    #[serde(default)]
    pub custom_agents: Option<Vec<Value>>,
    #[serde(default)]
    pub workspaces: Option<Vec<Value>>,
    pub server_time: String,
    #[serde(default)]
    pub next_since: Option<String>,
    #[serde(default)]
    pub next_since_id: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
pub struct PushRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profiles: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_agents: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspaces: Option<Vec<Value>>,
}

#[derive(Debug, Deserialize)]
pub struct PushResponse {
    pub accepted: HashMap<String, Vec<String>>,
    pub skipped: HashMap<String, Vec<String>>,
    /// Rows the broker refused without storing, per table. Today the only
    /// reason is `clock_skew` (stamped > 5 min ahead of server time). Default
    /// empty so a broker that omits it still parses.
    #[serde(default)]
    pub rejected: HashMap<String, Vec<RejectedRow>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RejectedRow {
    pub id: String,
    pub reason: String,
}

pub struct SyncClient {
    access_token: String,
    blocked: Option<SyncBlock>,
}

impl SyncClient {
    pub fn new(access_token: String) -> Self {
        Self {
            access_token,
            blocked: None,
        }
    }

    pub fn set_access_token(&mut self, token: String) {
        self.access_token = token;
        self.retry_user_action();
        // A new access token means a new sign-in, which ends an expired session.
        if self.blocked == Some(SyncBlock::SessionExpired) {
            self.blocked = None;
        }
    }

    pub fn is_blocked(&self) -> bool {
        self.blocked.is_some()
    }

    pub fn blocked_error(&self) -> Option<SyncError> {
        self.blocked.map(SyncError::Blocked)
    }

    pub fn retry_user_action(&mut self) {
        if self.blocked == Some(SyncBlock::CredentialAccessCanceled) {
            self.blocked = None;
        }
    }

    pub async fn pull(&mut self, req: PullRequest) -> Result<PullResponse, SyncError> {
        self.post_with_refresh("/api/sync/pull", &req).await
    }

    pub async fn push(&mut self, req: PushRequest) -> Result<PushResponse, SyncError> {
        self.post_with_refresh("/api/sync/push", &req).await
    }

    async fn post_with_refresh<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &mut self,
        path: &str,
        body: &Req,
    ) -> Result<Resp, SyncError> {
        if let Some(reason) = self.blocked {
            return Err(SyncError::Blocked(reason));
        }
        let result = self.send_with_refresh(path, body).await;
        if let Err(err) = &result {
            self.blocked = err.block_reason();
            if let Some(reason) = self.blocked {
                return Err(SyncError::Blocked(reason));
            }
        }
        result
    }

    async fn send_with_refresh<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &mut self,
        _path: &str,
        _body: &Req,
    ) -> Result<Resp, SyncError> {
        Err(SyncError::Refresh(crate::auth::LOCAL_ONLY_MESSAGE.into()))
    }

}

#[derive(Debug)]
pub enum SyncError {
    Blocked(SyncBlock),
    Network(reqwest::Error),
    Refresh(String),
    Server(u16, String),
    Decode(reqwest::Error),
}

impl SyncError {
    pub fn block_reason(&self) -> Option<SyncBlock> {
        match self {
            Self::Blocked(reason) => Some(*reason),
            Self::Server(_, body) => {
                let body = if body.starts_with("retry_after_seconds=") {
                    body.split_once(';').map(|(_, body)| body).unwrap_or(body)
                } else {
                    body
                };
                let value: Value = serde_json::from_str(body).ok()?;
                (value.get("error").and_then(Value::as_str) == Some("desktop_update_required"))
                    .then_some(SyncBlock::UpdateRequired)
            }
            Self::Refresh(message)
                if message.starts_with("keyring ")
                    && (message.contains("User canceled the operation")
                        || message.contains("User cancelled the operation")) =>
            {
                Some(SyncBlock::CredentialAccessCanceled)
            }
            _ => None,
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn is_unauthorized(&self) -> bool {
        matches!(self, SyncError::Server(401, _))
    }
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SyncError::Blocked(SyncBlock::UpdateRequired) => write!(f, "desktop_update_required"),
            SyncError::Blocked(SyncBlock::CredentialAccessCanceled) => {
                write!(f, "credential_access_canceled")
            }
            SyncError::Blocked(SyncBlock::SessionExpired) => write!(f, "session_expired"),
            SyncError::Network(e) => write!(f, "network: {e}"),
            SyncError::Refresh(s) => write!(f, "refresh: {s}"),
            SyncError::Server(code, body) => write!(f, "server {code}: {body}"),
            SyncError::Decode(e) => write!(f, "decode: {e}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncBlock {
    UpdateRequired,
    CredentialAccessCanceled,
    /// The refresh token is gone or was rejected; cleared by a new sign-in.
    SessionExpired,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_actionable_update_and_keychain_errors() {
        for body in [
            r#"{"error":"desktop_update_required"}"#,
            r#"retry_after_seconds=60;{"error":"desktop_update_required"}"#,
        ] {
            assert_eq!(
                SyncError::Server(503, body.into()).block_reason(),
                Some(SyncBlock::UpdateRequired)
            );
        }
        assert_eq!(
            SyncError::Refresh(
                "keyring get: Platform secure storage failure: User canceled the operation.".into()
            )
            .block_reason(),
            Some(SyncBlock::CredentialAccessCanceled)
        );
        for err in [
            SyncError::Server(503, "Service unavailable".into()),
            SyncError::Server(500, r#"{"message":"desktop_update_required"}"#.into()),
            SyncError::Refresh(
                "keyring get: Platform secure storage failure: Access denied".into(),
            ),
            SyncError::Refresh("User canceled the operation".into()),
        ] {
            assert_eq!(err.block_reason(), None);
        }
    }

    #[tokio::test]
    async fn blocked_requests_do_not_contact_broker_and_require_explicit_resume() {
        let mut client = SyncClient::new(String::new());
        for reason in [
            SyncBlock::UpdateRequired,
            SyncBlock::CredentialAccessCanceled,
            SyncBlock::SessionExpired,
        ] {
            client.blocked = Some(reason);
            let result: Result<Value, _> = client.post_with_refresh("/unused", &()).await;
            assert!(matches!(result, Err(SyncError::Blocked(r)) if r == reason));
            // Retrying cannot bring back a missing refresh token or a newer build.
            client.retry_user_action();
            assert_eq!(client.is_blocked(), reason != SyncBlock::CredentialAccessCanceled);
            client.blocked = Some(reason);
            // A fresh sign-in clears everything except the update requirement.
            client.set_access_token("rotated".into());
            assert_eq!(client.is_blocked(), reason == SyncBlock::UpdateRequired);
        }
    }
}

#[cfg(test)]
mod local_transport_tests {
    use super::*;
    #[tokio::test]
    async fn pull_and_push_have_no_remote_transport() {
        let mut client = SyncClient::new(String::new());
        let pull = client.pull(PullRequest { since: None, since_id: None, tables: None }).await.unwrap_err();
        let push = client.push(PushRequest { profiles: None, custom_agents: None, workspaces: None }).await.unwrap_err();
        for error in [pull, push] {
            assert_eq!(error.to_string(), format!("refresh: {}", crate::auth::LOCAL_ONLY_MESSAGE));
        }
    }
}
