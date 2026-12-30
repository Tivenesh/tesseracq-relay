//! Compatibility commands for a local-only desktop build.
//! Provider CLI authentication is owned by each CLI and is unaffected.

#[cfg(test)]
pub const NETWORK_ERROR_PREFIX: &str = "network:";
pub const LOCAL_ONLY_MESSAGE: &str = "Cloud accounts and sync are unavailable in this local build of Tesseracq Relay.";

fn unavailable<T>() -> Result<T, String> {
    Err(LOCAL_ONLY_MESSAGE.into())
}

#[tauri::command]
pub async fn start_oauth_login() -> Result<(), String> { unavailable() }
#[tauri::command]
pub async fn signup_credentials() -> Result<(), String> { unavailable() }
#[tauri::command]
pub async fn signin_credentials() -> Result<(), String> { unavailable() }
#[tauri::command]
pub async fn fetch_current_user() -> Result<(), String> { unavailable() }

#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RehydrateOutcome { NoSession }

#[tauri::command]
pub async fn rehydrate_auth() -> Result<RehydrateOutcome, String> {
    Ok(RehydrateOutcome::NoSession)
}

#[derive(serde::Serialize)]
pub struct LogoutOutcome { pub server_revoked: bool, pub local_error: Option<String> }
#[tauri::command]
pub async fn logout() -> Result<LogoutOutcome, String> {
    Ok(LogoutOutcome { server_revoked: false, local_error: None })
}
#[tauri::command]
pub async fn mark_auth_prompt_seen() -> Result<(), String> { Ok(()) }
#[tauri::command]
pub async fn get_auth_prompt_seen() -> Result<bool, String> { Ok(true) }

#[cfg(test)]
use crate::database;
// Retained only for database migration regression tests; never used at runtime.
#[cfg(test)]
#[derive(Debug, Default, serde::Serialize, Clone)]
pub struct GuestMigrationCounts {
    pub profiles: usize,
    pub custom_agents: usize,
    pub workspaces: usize,
}

#[cfg(test)]
impl GuestMigrationCounts {
    pub fn total(&self) -> usize {
        self.profiles + self.custom_agents + self.workspaces
    }
}

/// Exercises the historical guest-row migration for database regression tests.
#[cfg(test)]
pub fn run_guest_migration(db: &database::Database) -> Result<GuestMigrationCounts, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let tx = db.conn().unchecked_transaction().map_err(|e| e.to_string())?;
    // Remove internal entries accidentally enqueued by older builds.
    tx.execute("DELETE FROM sync_queue WHERE table_name = 'workspaces' AND row_key IN
        (SELECT sync_id FROM workspaces WHERE substr(name, 1, 2) = '__')", [])
        .map_err(|e| e.to_string())?;
    let mut counts = GuestMigrationCounts::default();
    for (table, key_col) in [
        ("profiles", "id"),
        ("custom_agents", "id"),
        ("workspaces", "sync_id"),
    ] {
        let filter = if table == "workspaces" { " AND substr(name, 1, 2) != '__'" } else { "" };
        let sql_ids = format!("SELECT {key_col} FROM {table} WHERE sync_state = 'local_only'{filter}");
        let ids: Vec<String> = tx
            .prepare(&sql_ids)
            .map_err(|e| e.to_string())?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        for id in &ids {
            let update = format!(
                "UPDATE {table} SET updated_at = ?1, sync_state = 'synced' WHERE {key_col} = ?2"
            );
            tx.execute(&update, rusqlite::params![now, id])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT OR REPLACE INTO sync_queue (table_name, row_key, enqueued_at, attempts, last_error)
                 VALUES (?1, ?2, ?3, 0, NULL)",
                rusqlite::params![table, id, now],
            )
            .map_err(|e| e.to_string())?;
        }
        match table {
            "profiles" => counts.profiles = ids.len(),
            "custom_agents" => counts.custom_agents = ids.len(),
            "workspaces" => counts.workspaces = ids.len(),
            _ => {}
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(counts)
}

#[cfg(test)]
mod local_only_tests {
    use super::*;
    #[tokio::test]
    async fn cloud_commands_stay_offline() {
        for result in [start_oauth_login().await, signup_credentials().await,
            signin_credentials().await, fetch_current_user().await] {
            assert_eq!(result.unwrap_err(), LOCAL_ONLY_MESSAGE);
        }
        assert_eq!(rehydrate_auth().await.unwrap(), RehydrateOutcome::NoSession);
        assert!(get_auth_prompt_seen().await.unwrap());
    }
}
