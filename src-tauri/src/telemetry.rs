//! Remote usage telemetry is disabled in Tesseracq Relay.
//! The embedded loopback-only OTLP receiver remains available for local metrics.
pub fn set_enabled(_enabled: bool) {}
pub fn enabled() -> bool { false }
pub async fn send_heartbeat(_installation_id: String, _app_version: String) {}
#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn telemetry_cannot_be_enabled() {
        super::set_enabled(true);
        assert!(!super::enabled());
        super::send_heartbeat(String::new(), String::new()).await;
    }
}
