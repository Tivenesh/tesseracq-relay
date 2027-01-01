//! Deliberate, local checks for a live handoff source. Caller paths never select cwd.

use crate::commands::{validate_path_is_trusted, wrap_cmd};
use crate::error_reporter::user_err;
use crate::races::{cancel_check, run_check, RaceCheckResult};
use crate::tasks::register_setup_run;
use crate::terminal::{TerminalConfig, TerminalStatus};
use crate::AppState;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{command, State, WebviewWindow};
use tokio::sync::Notify;

const CHECK_TIMEOUT: Duration = Duration::from_secs(600);

fn require_main(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(user_err("Handoff checks are available only in the main window."));
    }
    Ok(())
}

fn fixed_command(command: &str) -> Result<&'static str, String> {
    match command {
        "node --test" => Ok("node --test"),
        "npm test" => Ok("npm test"),
        "npm run test:run" => Ok("npm run test:run"),
        "python -m pytest" => Ok("python -m pytest"),
        "cargo test" => Ok("cargo test"),
        _ => Err(user_err("Choose an allowed handoff check command.")),
    }
}

fn run_key(run_id: &str) -> Result<String, String> {
    if run_id.is_empty()
        || run_id.len() > 128
        || !run_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(user_err("Invalid handoff check run id."));
    }
    // Do not collide with a task setup or race using the same renderer id.
    Ok(format!("handoff-check:{run_id}"))
}

// cmd.exe treats a verbatim Windows path as UNC and silently changes cwd.
// Accept only local drive paths that can be expressed with ordinary syntax.
fn command_directory(path: &Path) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::path::{Component, Prefix};
        let text = path.to_str()
            .ok_or_else(|| user_err("The source directory cannot be used by the check shell."))?;
        let ordinary = PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text));
        if !matches!(ordinary.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
            || !ordinary.is_absolute()
            || ordinary.as_os_str().encode_wide().count() >= 260
        {
            return Err(user_err("Handoff checks require a local drive directory supported by the check shell."));
        }
        Ok(ordinary)
    }
    #[cfg(not(windows))]
    {
        Ok(path.to_path_buf())
    }
}

fn source_directory(
    source: Option<&TerminalConfig>,
    id: &str,
    expected_directory: &str,
) -> Result<PathBuf, String> {
    let source = source.filter(|s| s.id == id)
        .ok_or_else(|| user_err("The source session is no longer available."))?;
    if matches!(source.status, TerminalStatus::Stopped | TerminalStatus::Error) {
        return Err(user_err("The source session is no longer running."));
    }
    // Shell/script surfaces cannot grant filesystem trust, even if another
    // trusted session happens to cover this directory.
    if matches!(source.claude_args.first().map(String::as_str), Some("__shell__" | "__script__")) {
        return Err(user_err("Choose an active agent session for handoff checks."));
    }
    if source.working_directory.is_empty() || source.working_directory != expected_directory {
        return Err(user_err("The source working directory changed. Reopen the handoff."));
    }
    // Resolve only the live configuration. The caller value is an equality
    // precondition, never a path used for filesystem access or execution.
    let cwd = PathBuf::from(&source.working_directory);
    if !cwd.is_absolute() {
        return Err(user_err("The source working directory no longer exists."));
    }
    command_directory(&cwd)?;
    if !cwd.is_dir() {
        return Err(user_err("The source working directory no longer exists."));
    }
    let canonical = cwd.canonicalize()
        .map_err(|_| user_err("Cannot access the source working directory."))?;
    let ordinary = command_directory(&canonical)?;
    if ordinary.canonicalize().ok().as_ref() != Some(&canonical) {
        return Err(user_err("The source directory cannot be safely used by the check shell."));
    }
    Ok(ordinary)
}

struct PreparedCheck {
    command: &'static str,
    cwd: PathBuf,
}

impl PreparedCheck {
    fn new(
        source: Option<&TerminalConfig>,
        id: &str,
        command: &str,
        expected_directory: &str,
    ) -> Result<Self, String> {
        Ok(Self {
            command: fixed_command(command)?,
            cwd: source_directory(source, id, expected_directory)?,
        })
    }

    async fn run(self, timeout: Duration, cancel: Arc<Notify>) -> Result<RaceCheckResult, String> {
        // Use the already checked canonical path; never resolve a caller path
        // or a fresh configuration after trust validation.
        run_check(self.command, &self.cwd, timeout, cancel).await
    }
}

#[command]
pub async fn run_handoff_check(
    window: WebviewWindow,
    state: State<'_, AppState>,
    id: String,
    run_id: String,
    command: String,
    expected_directory: String,
) -> Result<RaceCheckResult, String> {
    wrap_cmd("run_handoff_check", async move {
        require_main(window.label())?;
        fixed_command(&command)?;
        // Register before the first await; an early cancel stores a permit.
        let (cancel, _guard) = register_setup_run(&run_key(&run_id)?)?;
        let check = {
            let terminals = state.terminals.lock().await;
            PreparedCheck::new(terminals.terminals.get(&id).map(|t| &t.config), &id, &command, &expected_directory)?
        };
        validate_path_is_trusted(&state, &check.cwd.to_string_lossy()).await?;
        // Trust lookup yields: reject a closed/replaced session or cwd change.
        {
            let terminals = state.terminals.lock().await;
            let source = terminals.terminals.get(&id).map(|t| &t.config);
            if source_directory(source, &id, &expected_directory)? != check.cwd {
                return Err(user_err("The source working directory changed. Reopen the handoff."));
            }
        }
        check.run(CHECK_TIMEOUT, cancel).await
    }).await
}

#[command]
pub async fn cancel_handoff_check(window: WebviewWindow, run_id: String) -> Result<bool, String> {
    wrap_cmd("cancel_handoff_check", async move {
        require_main(window.label())?;
        Ok(cancel_check(&run_key(&run_id)?))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::Path;

    fn fixture_source(directory: &Path) -> TerminalConfig {
        TerminalConfig {
            id: "local-fixture".into(), label: "Local fixture".into(), nickname: None,
            profile_id: None, working_directory: directory.to_string_lossy().into_owned(),
            claude_args: vec![], env_vars: HashMap::new(), created_at: chrono::Utc::now(),
            status: TerminalStatus::Running, color_tag: None, claude_session_id: None,
            agent: crate::config::AgentKind::Codex, credential_bindings: vec![], task: None,
            prompt_delivery: None, view_mode: crate::terminal::ViewMode::Cli,
            legacy_insight_layer: false,
        }
    }

    async fn fixture_run(source: &TerminalConfig, run_id: &str, timeout: Duration) -> RaceCheckResult {
        let (cancel, _guard) = register_setup_run(&run_key(run_id).unwrap()).unwrap();
        PreparedCheck::new(Some(source), &source.id, "node --test", &source.working_directory)
            .unwrap().run(timeout, cancel).await.unwrap()
    }

    #[test]
    fn handoff_checks_reject_non_main_and_non_exact_commands() {
        assert!(require_main("main").is_ok());
        for label in ["", "settings", "detached-main", "Main"] {
            assert!(require_main(label).is_err());
        }
        for command in ["node --test", "npm test", "npm run test:run", "python -m pytest", "cargo test"] {
            assert_eq!(fixed_command(command).unwrap(), command);
        }
        for command in ["", " node --test", "node --test ", "node --test; echo injected", "node --test & echo injected", "node --test\nwhoami", "node --test --test-only", "npm test -- --update", "python -m pytest /other", "cargo test\0"] {
            assert!(fixed_command(command).is_err(), "{command:?}");
        }
    }

    #[test]
    fn handoff_checks_reject_closed_untrusted_and_caller_paths() {
        let temp = tempfile::tempdir().unwrap();
        let mut source = fixture_source(temp.path());
        let expected = source.working_directory.clone();
        assert_eq!(source_directory(Some(&source), &source.id, &expected).unwrap().canonicalize().unwrap(), temp.path().canonicalize().unwrap());
        assert!(source_directory(None, &source.id, &expected).is_err());
        assert!(source_directory(Some(&source), "other-session", &expected).is_err());
        for directory in ["", ".", "..", "C:/", "/", "../elsewhere", "\\\\server\\share"] {
            assert!(source_directory(Some(&source), &source.id, directory).is_err(), "{directory}");
        }
        let child = temp.path().join("nested");
        std::fs::create_dir(&child).unwrap();
        assert!(source_directory(Some(&source), &source.id, &child.to_string_lossy()).is_err());
        for status in [TerminalStatus::Stopped, TerminalStatus::Error] {
            source.status = status;
            assert!(source_directory(Some(&source), &source.id, &expected).is_err());
        }
        source.status = TerminalStatus::Idle;
        assert!(source_directory(Some(&source), &source.id, &expected).is_ok());
        for kind in ["__shell__", "__script__"] {
            source.claude_args = vec![kind.into()];
            assert!(source_directory(Some(&source), &source.id, &expected).is_err());
        }
        source.claude_args.clear();
        source.working_directory = child.join("missing").to_string_lossy().into_owned();
        assert!(source_directory(Some(&source), &source.id, &source.working_directory).is_err());
        source.working_directory = temp.path().join("file").to_string_lossy().into_owned();
        std::fs::write(&source.working_directory, "fixture").unwrap();
        assert!(source_directory(Some(&source), &source.id, &source.working_directory).is_err());
        source.working_directory = ".".into();
        assert!(source_directory(Some(&source), &source.id, ".").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn handoff_checks_windows_shell_rejects_unc_and_special_paths() {
        for path in [r"\\server\share", r"\\?\UNC\server\share", r"\\.\C:\", r"\\?\GLOBALROOT\Device", r"C:relative"] {
            assert!(command_directory(Path::new(path)).is_err(), "{path}");
        }
        assert!(command_directory(Path::new(&format!(r"C:\{}", "a".repeat(260)))).is_err());
        assert_eq!(command_directory(Path::new(r"\\?\C:\fixture")).unwrap(), PathBuf::from(r"C:\fixture"));
        let temp = tempfile::tempdir().unwrap();
        let source = fixture_source(temp.path());
        let prepared = PreparedCheck::new(Some(&source), &source.id, "node --test", &source.working_directory).unwrap();
        assert!(!prepared.cwd.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(prepared.cwd.canonicalize().unwrap(), temp.path().canonicalize().unwrap());
    }

    #[tokio::test]
    async fn handoff_checks_ids_are_isolated_unique_and_cleaned_up() {
        for id in ["", "../other", "handoff-check:other", "with space", "id\n"] {
            assert!(run_key(id).is_err());
        }
        assert!(run_key(&"x".repeat(129)).is_err());
        let id = "handoff-id-isolation";
        let key = run_key(id).unwrap();
        let (other_cancel, other_guard) = register_setup_run(id).unwrap();
        let (cancel, guard) = register_setup_run(&key).unwrap();
        assert!(register_setup_run(&key).is_err());
        assert!(cancel_check(&key));
        assert!(tokio::time::timeout(Duration::from_millis(20), cancel.notified()).await.is_ok());
        assert!(tokio::time::timeout(Duration::from_millis(20), other_cancel.notified()).await.is_err());
        drop(guard);
        assert!(!cancel_check(&key));
        assert!(cancel_check(id));
        drop(other_guard);
        assert!(register_setup_run(&key).is_ok());
    }

    #[tokio::test]
    async fn handoff_checks_actual_node_failure_then_pass_in_same_directory() {
        let temp = tempfile::tempdir().unwrap();
        let source = fixture_source(temp.path());
        let test = temp.path().join("handoff.test.cjs");
        std::fs::write(&test, "const { test } = require('node:test'); const assert = require('node:assert/strict'); test('local check', () => { assert.equal(require('node:fs').realpathSync(process.cwd()), require('node:fs').realpathSync(__dirname)); assert.equal(1, 2); });\n").unwrap();
        let failed = fixture_run(&source, "handoff-node-fail", Duration::from_secs(20)).await;
        assert!(failed.exit_code.is_some_and(|code| code != 0), "{failed:?}");
        assert!(!failed.timed_out && !failed.cancelled);
        assert!(failed.output_tail.contains("local check"), "{failed:?}");
        assert!(!cancel_check(&run_key("handoff-node-fail").unwrap()));
        std::fs::write(&test, "const { test } = require('node:test'); const assert = require('node:assert/strict'); test('local check', () => { assert.equal(require('node:fs').realpathSync(process.cwd()), require('node:fs').realpathSync(__dirname)); assert.equal(2, 2); });\n").unwrap();
        let passed = fixture_run(&source, "handoff-node-pass", Duration::from_secs(20)).await;
        assert_eq!(passed.exit_code, Some(0), "{passed:?}");
        assert!(!passed.timed_out && !passed.cancelled);
        assert!(passed.output_tail.contains("local check"));
        assert!(!cancel_check(&run_key("handoff-node-pass").unwrap()));
    }

    #[tokio::test]
    async fn handoff_checks_actual_cancel_and_timeout_cleanup() {
        let temp = tempfile::tempdir().unwrap();
        let source = fixture_source(temp.path());
        std::fs::write(temp.path().join("slow.test.cjs"), "const { test } = require('node:test'); require('node:fs').writeFileSync('started.txt', 'ready'); test('wait', () => new Promise(resolve => setTimeout(resolve, 30000)));\n").unwrap();
        let key = run_key("handoff-node-cancel").unwrap();
        let (cancel, guard) = register_setup_run(&key).unwrap();
        let run_source = source.clone();
        let run = tokio::spawn(async move {
            let _guard = guard;
            PreparedCheck::new(Some(&run_source), &run_source.id, "node --test", &run_source.working_directory)
                .unwrap().run(Duration::from_secs(20), cancel).await
        });
        tokio::time::timeout(Duration::from_secs(10), async {
            while !temp.path().join("started.txt").is_file() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.expect("local Node fixture did not start");
        assert!(cancel_check(&key));
        let cancelled = tokio::time::timeout(Duration::from_secs(10), run).await.unwrap().unwrap().unwrap();
        assert!(cancelled.cancelled && !cancelled.timed_out, "{cancelled:?}");
        assert_eq!(cancelled.exit_code, None);
        assert!(!cancel_check(&key));
        let timed_out = fixture_run(&source, "handoff-node-timeout", Duration::from_millis(500)).await;
        assert!(timed_out.timed_out && !timed_out.cancelled, "{timed_out:?}");
        assert_eq!(timed_out.exit_code, None);
        assert!(!cancel_check(&run_key("handoff-node-timeout").unwrap()));
    }

    #[tokio::test]
    async fn handoff_checks_early_cancel_and_error_release_registration() {
        let temp = tempfile::tempdir().unwrap();
        let source = fixture_source(temp.path());
        std::fs::write(temp.path().join("slow.test.cjs"), "setTimeout(() => {}, 30000);\n").unwrap();
        let key = run_key("handoff-early-cancel").unwrap();
        let (cancel, guard) = register_setup_run(&key).unwrap();
        assert!(cancel_check(&key));
        let result = PreparedCheck::new(Some(&source), &source.id, "node --test", &source.working_directory)
            .unwrap().run(Duration::from_secs(20), cancel).await.unwrap();
        assert!(result.cancelled && !result.timed_out, "{result:?}");
        drop(guard);
        assert!(!cancel_check(&key));
        let key = run_key("handoff-invalid-cleanup").unwrap();
        let (_cancel, guard) = register_setup_run(&key).unwrap();
        assert!(PreparedCheck::new(Some(&source), &source.id, "node --test & whoami", &source.working_directory).is_err());
        drop(guard);
        assert!(!cancel_check(&key));
    }
}
