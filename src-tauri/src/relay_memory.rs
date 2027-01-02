//! Explicit local memory reads. Renderer paths never grant filesystem access.
use crate::commands::wrap_cmd;
use crate::error_reporter::user_err;
use crate::terminal::{TerminalConfig, TerminalStatus};
use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::{command, AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MAX_QUERY: usize = 6_000;
const MAX_PASSAGES: usize = 256;
const MAX_PASSAGE: usize = 1_150;
const MAX_INPUT: usize = 2 * 1024 * 1024;
const MAX_OUTPUT: usize = 64 * 1024;
const MAX_TEXT: usize = 24_000;
const MAX_GRAPH: usize = 8 * 1024 * 1024;
const WORKER_TIMEOUT: Duration = Duration::from_secs(90);
static WORKER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static SOURCES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SemanticMatch {
    index: usize,
    score: f64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SemanticResult {
    matches: Vec<SemanticMatch>,
    cached: usize,
}

#[derive(Debug, Serialize)]
pub struct SourceItem {
    name: String,
    text: String,
}

#[derive(Debug, Serialize)]
pub struct SourceResult {
    root: String,
    items: Vec<SourceItem>,
    skipped: usize,
}

fn require_main(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(user_err("Shared knowledge is available only in the main window."));
    }
    Ok(())
}

fn validate_query(query: &str) -> Result<(), String> {
    if query.trim().is_empty() || query.chars().count() > MAX_QUERY || query.contains('\0') {
        return Err(user_err("Enter a task of 1 to 6,000 characters."));
    }
    Ok(())
}

fn validate_passages(passages: &[String]) -> Result<(), String> {
    if passages.len() > MAX_PASSAGES || passages.iter().any(|p| {
        p.trim().is_empty() || p.chars().count() > MAX_PASSAGE || p.contains('\0')
    }) {
        return Err(user_err("Semantic search accepts at most 256 nonempty passages of 1,150 characters."));
    }
    Ok(())
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn no_links(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err(user_err("Choose an absolute local folder."));
    }
    for ancestor in path.ancestors() {
        let meta = fs::symlink_metadata(ancestor)
            .map_err(|_| user_err("The selected folder or file is unavailable."))?;
        if linked(&meta) {
            return Err(user_err("Shared knowledge does not follow symbolic links or junctions."));
        }
    }
    Ok(())
}

fn canonical_folder(path: &Path) -> Result<PathBuf, String> {
    no_links(path)?;
    let root = path.canonicalize().map_err(|_| user_err("Cannot access the selected folder."))?;
    if !root.is_dir() {
        return Err(user_err("Choose a folder for shared knowledge."));
    }
    Ok(root)
}

// Match the caller against a live native configuration before touching any path.
fn active_directory(configs: &[TerminalConfig], requested: &str) -> Result<PathBuf, String> {
    let config = configs.iter().find(|c| {
        !c.working_directory.is_empty() && c.working_directory == requested
            && !matches!(c.status, TerminalStatus::Stopped | TerminalStatus::Error)
            && !matches!(c.claude_args.first().map(String::as_str), Some("__shell__" | "__script__"))
    }).ok_or_else(|| user_err("Choose an active agent in this exact project folder."))?;
    canonical_folder(Path::new(&config.working_directory))
}

async fn project_directory(state: &State<'_, AppState>, directory: &str) -> Result<PathBuf, String> {
    let configs = state.terminals.lock().await.get_all_configs();
    active_directory(&configs, directory)
}

async fn still_active(state: &State<'_, AppState>, directory: &str, root: &Path) -> Result<(), String> {
    if project_directory(state, directory).await? != root {
        return Err(user_err("The project folder changed. Search shared knowledge again."));
    }
    Ok(())
}

fn project_id(root: &Path) -> String {
    let path = root.to_string_lossy().replace('\\', "/");
    #[cfg(windows)]
    let path = path.to_lowercase();
    format!("{:x}", Sha256::digest(path.trim_end_matches('/').as_bytes()))
}

// Canonical paths stay native internally. The renderer accepts ordinary drive
// and UNC paths, and deliberately rejects Windows device-path syntax.
fn display_root(root: &Path) -> String {
    let text = root.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(drive) = text.strip_prefix(r"\\?\") {
            return drive.to_string();
        }
    }
    text.into_owned()
}

// Inspect the actual opened handle on Windows, so a directory changed between
// validation and open cannot redirect a read outside the granted root.
#[cfg(windows)]
fn opened_path(file: &File) -> Result<PathBuf, String> {
    use std::ffi::OsString;
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFinalPathNameByHandleW(handle: *mut std::ffi::c_void, path: *mut u16, len: u32, flags: u32) -> u32;
    }
    let mut buffer = vec![0u16; 32_768];
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), buffer.as_mut_ptr(), buffer.len() as u32, 0) };
    if len == 0 || len as usize >= buffer.len() {
        return Err(user_err("Cannot verify the opened knowledge file."));
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len as usize])))
}

fn read_bounded(root: &Path, path: &Path, max: usize) -> Result<String, String> {
    no_links(path)?;
    let real = path.canonicalize().map_err(|_| user_err("Cannot access the knowledge file."))?;
    if !real.starts_with(root) {
        return Err(user_err("The knowledge file is outside the selected folder."));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path).map_err(|_| user_err("Cannot read the knowledge file."))?;
    let meta = file.metadata().map_err(|_| user_err("Cannot inspect the knowledge file."))?;
    if !meta.is_file() || linked(&meta) || meta.len() > max as u64 {
        return Err(user_err("The knowledge file is linked, oversized or not a regular file."));
    }
    #[cfg(windows)]
    if !opened_path(&file)?.starts_with(root) {
        return Err(user_err("The opened knowledge file is outside the selected folder."));
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        let opened = fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
            .map_err(|_| user_err("Cannot verify the opened knowledge file."))?;
        if !opened.starts_with(root) {
            return Err(user_err("The opened knowledge file is outside the selected folder."));
        }
    }
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes)
        .map_err(|_| user_err("Cannot read the knowledge file."))?;
    if bytes.len() > max || bytes.contains(&0) {
        return Err(user_err("The knowledge file is oversized or binary."));
    }
    String::from_utf8(bytes).map_err(|_| user_err("The knowledge file must use UTF-8 text."))
}

fn sensitive_name(name: &str) -> bool {
    let name = name.to_lowercase();
    name.starts_with('.') || ["secret", "credential", ".env", "key", "token", "password"]
        .iter().any(|s| name.contains(s))
}

fn read_obsidian(root: &Path) -> Result<SourceResult, String> {
    let root = canonical_folder(root)?;
    let mut entries = Vec::new();
    let mut skipped = 0;
    // Direct files only; never recurse into .obsidian, attachments or other projects.
    for entry in fs::read_dir(&root).map_err(|_| user_err("Cannot list the chosen notes folder."))?.take(513) {
        if entries.len() == 512 {
            skipped += 1;
            break;
        }
        match entry { Ok(entry) => entries.push(entry.path()), Err(_) => skipped += 1 }
    }
    entries.sort();
    let mut items = Vec::new();
    for path in entries {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let regular_visible = fs::symlink_metadata(&path).is_ok_and(|meta| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                meta.is_file() && !linked(&meta) && meta.file_attributes() & 0x6 == 0
            }
            #[cfg(not(windows))]
            { meta.is_file() && !linked(&meta) }
        });
        if items.len() >= 8 || name.is_empty() || sensitive_name(name)
            || !regular_visible
            || !path.extension().is_some_and(|s| s.eq_ignore_ascii_case("md")) {
            skipped += 1;
            continue;
        }
        match read_bounded(&root, &path, MAX_TEXT * 4) {
            Ok(text) if !text.trim().is_empty() && text.chars().count() <= MAX_TEXT
                && !text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) => {
                items.push(SourceItem { name: name.into(), text });
            }
            _ => skipped += 1,
        }
    }
    Ok(SourceResult { root: display_root(&root), items, skipped })
}

fn grant_file(project: &Path) -> Result<PathBuf, String> {
    let app = format!("TesseracqRelay{}", crate::instance_suffix());
    let dirs = directories::ProjectDirs::from("com", "tesseracqlabs", &app)
        .ok_or_else(|| user_err("The local application folder is unavailable."))?;
    let folder = dirs.data_dir().join("knowledge-grants");
    fs::create_dir_all(&folder).map_err(|_| user_err("Cannot create the local knowledge grants folder."))?;
    no_links(&folder)?;
    Ok(folder.join(format!("{}.json", project_id(project))))
}

fn save_grant(path: &Path, root: &Path) -> Result<(), String> {
    let parent = canonical_folder(path.parent().ok_or_else(|| user_err("Invalid local grant folder."))?)?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let temp = parent.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = options.open(&temp).map_err(|_| user_err("Cannot save the chosen notes folder."))?;
        let text = serde_json::to_vec(&root.to_string_lossy()).map_err(|_| user_err("Invalid notes folder."))?;
        file.write_all(&text).and_then(|_| file.sync_all()).map_err(|_| user_err("Cannot save the chosen notes folder."))?;
        if fs::symlink_metadata(path).is_ok() {
            no_links(path)?;
            fs::remove_file(path).map_err(|_| user_err("Cannot replace the previous notes folder grant."))?;
        }
        fs::rename(&temp, path).map_err(|_| user_err("Cannot save the chosen notes folder."))
    })();
    if temp.exists() { let _ = fs::remove_file(temp); }
    result
}

fn load_grant(path: &Path) -> Result<PathBuf, String> {
    let parent = canonical_folder(path.parent().ok_or_else(|| user_err("Invalid local grant folder."))?)?;
    let text = read_bounded(&parent, path, 32_768)
        .map_err(|_| user_err("Choose the project notes folder before refreshing Obsidian."))?;
    let root: String = serde_json::from_str(&text)
        .map_err(|_| user_err("Choose the project notes folder again."))?;
    canonical_folder(Path::new(&root))
}

fn disconnect_grant(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(user_err("Cannot inspect the saved notes folder grant.")),
        Ok(_) => {
            no_links(path)?;
            fs::remove_file(path).map_err(|_| user_err("Cannot disconnect the notes folder."))
        }
    }
}

fn query_tokens(query: &str) -> Vec<String> {
    let mut tokens: Vec<_> = query.split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|s| s.chars().count() >= 2).take(64).map(str::to_lowercase).collect();
    tokens.sort();
    tokens.dedup();
    tokens
}

fn field(value: &serde_json::Value, name: &str) -> String {
    value.get(name).and_then(|s| s.as_str()).unwrap_or("").chars().take(300)
        .map(|c| if c.is_control() || c == '`' { ' ' } else { c }).collect()
}

fn citation(node: &serde_json::Value) -> Option<String> {
    let source = field(node, "source_file").replace('\\', "/");
    if source.is_empty() || source.contains(':') || Path::new(&source).is_absolute()
        || Path::new(&source).components().any(|c| !matches!(c, Component::Normal(_)))
        || source.split('/').any(sensitive_name) {
        return None;
    }
    let location = field(node, "source_location");
    let line = location.trim_start_matches('L').split(|c: char| !c.is_ascii_digit()).next().unwrap_or("");
    let line = line.parse::<u32>().ok().filter(|n| *n > 0)?;
    Some(format!("{source}:{line}"))
}

fn graph_summary(text: &str, root: &Path, query: &str) -> Result<SourceResult, String> {
    let graph: serde_json::Value = serde_json::from_str(text).map_err(|_| user_err("Graphify graph.json is not valid JSON."))?;
    let nodes = graph.get("nodes").and_then(|n| n.as_array()).ok_or_else(|| user_err("Graphify graph has no nodes."))?;
    let links = graph.get("links").or_else(|| graph.get("edges")).and_then(|n| n.as_array());
    if nodes.len() > 20_000 || links.is_some_and(|n| n.len() > 100_000) {
        return Err(user_err("Graphify graph is too large for this local snapshot."));
    }
    let tokens = query_tokens(query);
    let mut ranked = Vec::new();
    let mut by_id = HashMap::new();
    for (index, node) in nodes.iter().enumerate() {
        let id = field(node, "id");
        if id.is_empty() || citation(node).is_none() { continue; }
        by_id.insert(id, node);
        let label = field(node, "label").to_lowercase();
        let file = field(node, "source_file").to_lowercase();
        let score: usize = tokens.iter().map(|t| usize::from(label.contains(t)) * 3 + usize::from(file.contains(t))).sum();
        if score > 0 { ranked.push((score, index, node)); }
    }
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    let selected: HashSet<_> = ranked.iter().take(12).map(|(_, _, n)| field(n, "id")).collect();
    let mut summary = String::from("# Graphify project snapshot\n\nQuery-relevant symbols from graphify-out/graph.json. Graph relationships can be inferred; verify source files.\n\n## Symbols\n");
    for (_, _, node) in ranked.iter().take(12) {
        summary.push_str(&format!("- {} — {}\n", field(node, "label"), citation(node).unwrap_or_default()));
    }
    let mut relationships = 0;
    if !selected.is_empty() {
        summary.push_str("\n## Relationships\n");
        for link in links.into_iter().flatten() {
            let source = field(link, "source");
            let target = field(link, "target");
            if !selected.contains(&source) && !selected.contains(&target) { continue; }
            if let (Some(from), Some(to), Some(at)) = (by_id.get(&source), by_id.get(&target), citation(link)) {
                let line = format!("- {} → {} ({}, {}) — {}\n", field(from, "label"), field(to, "label"), field(link, "relation"), field(link, "confidence"), at);
                if summary.chars().count() + line.chars().count() > MAX_TEXT { break; }
                summary.push_str(&line);
                relationships += 1;
                if relationships == 24 { break; }
            }
        }
    }
    let items = if selected.is_empty() { vec![] } else { vec![SourceItem { name: "Graphify.md".into(), text: summary }] };
    Ok(SourceResult { root: display_root(root), items, skipped: nodes.len().saturating_sub(selected.len()) + links.map_or(0, |l| l.len()).saturating_sub(relationships) })
}

fn read_graphify(project: &Path, query: &str) -> Result<SourceResult, String> {
    let root = canonical_folder(project)?;
    let text = read_bounded(&root, &root.join("graphify-out").join("graph.json"), MAX_GRAPH)?;
    graph_summary(&text, &root, query)
}

#[command]
pub async fn relay_read_sources(window: WebviewWindow, app: AppHandle, state: State<'_, AppState>, directory: String, query: String, kind: String, choose: bool) -> Result<SourceResult, String> {
    wrap_cmd("relay_read_sources", async move {
        require_main(window.label())?;
        if !matches!(kind.as_str(), "obsidian" | "graphify") || (kind == "graphify" && choose) {
            return Err(user_err("Choose Obsidian notes or the project Graphify graph."));
        }
        // Connecting project notes does not require an existing task draft.
        if kind == "graphify" {
            validate_query(&query)?;
        } else if query.chars().count() > MAX_QUERY || query.contains('\0') {
            return Err(user_err("The shared knowledge task must contain at most 6,000 characters."));
        }
        let project = project_directory(&state, &directory).await?;
        let _guard = SOURCES.try_lock().map_err(|_| user_err("Another shared knowledge read is in progress."))?;
        let chosen = if choose {
            let (send, receive) = tokio::sync::oneshot::channel();
            app.dialog().file().set_title("Choose this project's Obsidian notes folder")
                .pick_folder(move |folder| { let _ = send.send(folder); });
            let folder = receive.await.map_err(|_| user_err("The folder picker closed."))?
                .ok_or_else(|| user_err("No notes folder was selected."))?;
            Some(folder.into_path().map_err(|_| user_err("Choose a local notes folder."))?)
        } else { None };
        still_active(&state, &directory, &project).await?;
        let project_copy = project.clone();
        let result = tokio::task::spawn_blocking(move || {
            if kind == "graphify" { return read_graphify(&project_copy, &query); }
            let grant = grant_file(&project_copy)?;
            let root = match chosen { Some(path) => canonical_folder(&path)?, None => load_grant(&grant)? };
            let result = read_obsidian(&root)?;
            // Save only a native picker grant; a successful refresh cannot alter it.
            if choose { save_grant(&grant, &root)?; }
            Ok(result)
        }).await.map_err(|_| user_err("The local knowledge reader stopped."))??;
        still_active(&state, &directory, &project).await?;
        Ok(result)
    }).await
}

#[command]
pub async fn relay_disconnect_sources(window: WebviewWindow, state: State<'_, AppState>, directory: String, kind: String) -> Result<(), String> {
    wrap_cmd("relay_disconnect_sources", async move {
        require_main(window.label())?;
        if kind != "obsidian" { return Err(user_err("Only an Obsidian folder connection can be disconnected.")); }
        let project = project_directory(&state, &directory).await?;
        let _guard = SOURCES.try_lock().map_err(|_| user_err("Wait for the current shared knowledge read before disconnecting."))?;
        tokio::task::spawn_blocking(move || disconnect_grant(&grant_file(&project)?))
            .await.map_err(|_| user_err("The local knowledge reader stopped."))?
    }).await
}

fn trusted_python(project: &Path) -> Result<PathBuf, String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    for folder in std::env::split_paths(&path) {
        if !folder.is_absolute() { continue; }
        #[cfg(windows)]
        let candidate = folder.join("python.exe");
        #[cfg(not(windows))]
        let candidate = folder.join("python3");
        if no_links(&candidate).is_err() { continue; }
        let Ok(real) = candidate.canonicalize() else { continue; };
        if !real.is_file() || real.starts_with(project) { continue; }
        #[cfg(windows)]
        {
            // Reject project launchers/shims: use a real installed CPython tree.
            let Some(parent) = real.parent() else { continue; };
            if !parent.join("Lib").join("encodings").join("__init__.py").is_file() { continue; }
        }
        return Ok(real);
    }
    Err(user_err("Install Python with the Relay semantic dependencies, then restart Relay."))
}

fn worker_command(python: &Path, script: &str) -> Result<tokio::process::Command, String> {
    let mut cmd = tokio::process::Command::new(python);
    cmd.args(["-I", "-c", script]).env_clear();
    // Keep only OS/runtime and standard user-site/cache locations, never provider
    // credentials, project environments, PYTHONPATH, proxy or QDRANT settings.
    for name in ["SystemRoot", "WINDIR", "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(name) { cmd.env(name, value); }
    }
    let parent = python.parent().ok_or_else(|| user_err("Python installation folder is unavailable."))?;
    let mut search = vec![parent.to_path_buf()];
    #[cfg(windows)]
    if let Some(windows) = std::env::var_os("SystemRoot") {
        search.push(PathBuf::from(&windows).join("System32"));
        search.push(PathBuf::from(windows));
    }
    cmd.env("PATH", std::env::join_paths(search).map_err(|_| user_err("Python runtime PATH is unavailable."))?);
    for name in ["OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"] { cmd.env(name, "1"); }
    cmd.env("HF_HUB_OFFLINE", "1").env("TRANSFORMERS_OFFLINE", "1");
    cmd.current_dir(parent).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    Ok(cmd)
}

async fn run_worker(python: &Path, script: &str, input: Vec<u8>, timeout: Duration) -> Result<Vec<u8>, String> {
    if input.len() > MAX_INPUT { return Err(user_err("Semantic search input is too large.")); }
    let mut child = worker_command(python, script)?.spawn()
        .map_err(|_| user_err("Could not start the installed Python semantic helper."))?;
    let mut stdin = child.stdin.take().ok_or_else(|| user_err("Semantic helper input is unavailable."))?;
    let stdout = child.stdout.take().ok_or_else(|| user_err("Semantic helper output is unavailable."))?;
    let operation = async {
        let write = async {
            stdin.write_all(&input).await.map_err(|_| user_err("Cannot send the local semantic search request."))?;
            drop(stdin);
            Ok::<_, String>(())
        };
        let read = async {
            let mut output = Vec::new();
            stdout.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut output).await
                .map_err(|_| user_err("Cannot read the local semantic search response."))?;
            if output.len() > MAX_OUTPUT { return Err(user_err("The local semantic response exceeded its size limit.")); }
            Ok(output)
        };
        let wait = async { child.wait().await.map_err(|_| user_err("Cannot wait for the local semantic helper.")) };
        let (_, output, status) = tokio::try_join!(write, read, wait)?;
        if !status.success() { return Err(user_err("Local semantic search failed. Check the installed dependencies and model.")); }
        Ok(output)
    };
    let result = match tokio::time::timeout(timeout, operation).await {
        Ok(result) => result,
        Err(_) => Err(user_err("Local semantic search timed out. Try fewer passages.")),
    };
    if result.is_err() { let _ = child.kill().await; let _ = child.wait().await; }
    result
}

fn semantic_response(output: &[u8], count: usize) -> Result<SemanticResult, String> {
    let value: serde_json::Value = serde_json::from_slice(output).map_err(|_| user_err("The local semantic helper returned invalid JSON."))?;
    if value.get("error").is_some() {
        // Never echo arbitrary child output, which could contain imported text.
        return Err(user_err("Local semantic search is unavailable. Run the Relay model setup and check the Python dependencies."));
    }
    let result: SemanticResult = serde_json::from_value(value).map_err(|_| user_err("Invalid local semantic response."))?;
    let mut seen = HashSet::new();
    if result.cached > count || result.matches.len() > 8 || result.matches.iter().any(|m| {
        m.index >= count || !m.score.is_finite() || !(-1.001..=1.001).contains(&m.score) || !seen.insert(m.index)
    }) {
        return Err(user_err("The local semantic helper returned invalid passage references."));
    }
    Ok(result)
}

#[command]
pub async fn relay_semantic_search(window: WebviewWindow, state: State<'_, AppState>, directory: String, query: String, passages: Vec<String>) -> Result<SemanticResult, String> {
    wrap_cmd("relay_semantic_search", async move {
        require_main(window.label())?;
        validate_query(&query)?;
        validate_passages(&passages)?;
        let project = project_directory(&state, &directory).await?;
        let _guard = WORKER.try_lock().map_err(|_| user_err("Another local semantic search is running. Try again when it finishes."))?;
        let python = trusted_python(&project)?;
        let input = serde_json::to_vec(&serde_json::json!({ "project": project_id(&project), "query": query, "passages": passages }))
            .map_err(|_| user_err("Cannot encode the local semantic request."))?;
        let output = run_worker(&python, include_str!("relay_vectors.py"), input, WORKER_TIMEOUT).await?;
        let result = semantic_response(&output, passages.len())?;
        still_active(&state, &directory, &project).await?;
        Ok(result)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(root: &Path) -> TerminalConfig {
        TerminalConfig {
            id: "memory-fixture".into(), label: "Memory fixture".into(), nickname: None,
            profile_id: None, working_directory: root.to_string_lossy().into_owned(),
            claude_args: vec![], env_vars: HashMap::new(), created_at: chrono::Utc::now(),
            status: TerminalStatus::Running, color_tag: None, claude_session_id: None,
            agent: crate::config::AgentKind::Codex, credential_bindings: vec![], task: None,
            prompt_delivery: None, view_mode: crate::terminal::ViewMode::Cli,
            legacy_insight_layer: false,
        }
    }

    #[test]
    fn relay_memory_requires_main_and_bounded_nonempty_inputs() {
        assert!(require_main("main").is_ok());
        assert!(require_main("detached").is_err());
        for query in ["", "  ", "abc\0def"] { assert!(validate_query(query).is_err()); }
        assert!(validate_query(&"a".repeat(MAX_QUERY)).is_ok());
        assert!(validate_query(&"a".repeat(MAX_QUERY + 1)).is_err());
        assert!(validate_passages(&[]).is_ok());
        assert!(validate_passages(&vec!["a".into(); 256]).is_ok());
        assert!(validate_passages(&vec!["a".into(); 257]).is_err());
        for text in [" ".into(), "a\0b".into(), "a".repeat(1151)] {
            assert!(validate_passages(&[text]).is_err());
        }
    }

    #[test]
    fn relay_memory_derives_exact_live_native_folder_without_caller_path_access() {
        let root = tempfile::tempdir().unwrap();
        let child = root.path().join("child");
        fs::create_dir(&child).unwrap();
        let mut source = config(root.path());
        let expected = source.working_directory.clone();
        assert_eq!(active_directory(&[source.clone()], &expected).unwrap(), root.path().canonicalize().unwrap());
        assert!(active_directory(&[source.clone()], &child.to_string_lossy()).is_err());
        assert!(active_directory(&[source.clone()], "C:/unknown-project").is_err());
        assert!(active_directory(&[], &expected).is_err());
        for status in [TerminalStatus::Stopped, TerminalStatus::Error] {
            source.status = status;
            assert!(active_directory(&[source.clone()], &expected).is_err());
        }
        source.status = TerminalStatus::Running;
        for shell in ["__shell__", "__script__"] {
            source.claude_args = vec![shell.into()];
            assert!(active_directory(&[source.clone()], &expected).is_err());
        }
    }

    #[test]
    fn relay_memory_reads_only_direct_safe_markdown_and_preserves_lines() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("Notes.md"), "# Handoff\n\nExact line four follows.\nResume safely.\n").unwrap();
        for name in [".hidden.md", "credentials.md", "api-key.md", "token.md", "text.txt"] {
            fs::write(root.path().join(name), "must not import").unwrap();
        }
        fs::write(root.path().join("binary.md"), [0u8, 1, 2]).unwrap();
        fs::write(root.path().join("oversized.md"), "a".repeat(MAX_TEXT + 1)).unwrap();
        fs::create_dir(root.path().join("Other project")).unwrap();
        fs::write(root.path().join("Other project").join("Other.md"), "no recursion").unwrap();
        let result = read_obsidian(root.path()).unwrap();
        assert_eq!(result.items.len(), 1);
        assert_eq!(result.items[0].name, "Notes.md");
        assert_eq!(result.items[0].text.lines().nth(3), Some("Resume safely."));
        assert_eq!(result.skipped, 8);
    }

    #[test]
    fn relay_memory_caps_direct_notes_and_reports_empty_refresh() {
        let root = tempfile::tempdir().unwrap();
        assert!(read_obsidian(root.path()).unwrap().items.is_empty());
        for i in 0..10 { fs::write(root.path().join(format!("{i:02}.md")), "notes").unwrap(); }
        let result = read_obsidian(root.path()).unwrap();
        assert_eq!(result.items.len(), 8);
        assert_eq!(result.items[0].name, "00.md");
        assert_eq!(result.skipped, 2);
    }

    #[test]
    fn relay_memory_rejects_outside_binary_oversize_and_missing_files() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        let canonical = root.path().canonicalize().unwrap();
        assert!(read_bounded(&canonical, outside.path(), 100).is_err());
        let file = root.path().join("note.md");
        fs::write(&file, "abcdef").unwrap();
        assert!(read_bounded(&canonical, &file, 5).is_err());
        assert_eq!(read_bounded(&canonical, &file, 6).unwrap(), "abcdef");
        fs::write(&file, [255u8]).unwrap();
        assert!(read_bounded(&canonical, &file, 6).is_err());
        fs::write(&file, [0u8]).unwrap();
        assert!(read_bounded(&canonical, &file, 6).is_err());
        assert!(read_bounded(&canonical, &root.path().join("missing"), 6).is_err());
    }

    #[test]
    fn relay_memory_grants_survive_refresh_are_project_isolated_and_disconnect_preserves_notes() {
        let root = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let a = root.path().join(format!("{}.json", project_id(first.path())));
        let b = root.path().join(format!("{}.json", project_id(second.path())));
        let note = first.path().join("Notes.md");
        fs::write(&note, "retained original").unwrap();
        assert!(load_grant(&a).is_err());
        save_grant(&a, &first.path().canonicalize().unwrap()).unwrap();
        assert_eq!(load_grant(&a).unwrap(), first.path().canonicalize().unwrap());
        assert!(load_grant(&b).is_err());
        save_grant(&a, &second.path().canonicalize().unwrap()).unwrap();
        assert_eq!(load_grant(&a).unwrap(), second.path().canonicalize().unwrap());
        disconnect_grant(&a).unwrap();
        disconnect_grant(&a).unwrap();
        assert!(load_grant(&a).is_err());
        assert_eq!(fs::read_to_string(note).unwrap(), "retained original");
    }

    #[test]
    fn relay_memory_graph_is_query_relevant_bounded_and_cites_original_source_lines() {
        let graph = serde_json::json!({
            "nodes": [
                {"id":"a", "label":"resume_handoff", "source_file":"src/handoff.rs", "source_location":"L42"},
                {"id":"b", "label":"start_agent", "source_file":"src/agent.rs", "source_location":"L10"},
                {"id":"c", "label":"unrelated_banana", "source_file":"src/baking.rs", "source_location":"L9"},
                {"id":"unsafe", "label":"handoff_secret", "source_file":"../outside.md", "source_location":"L2"}
            ],
            "links":[{"source":"a", "target":"b", "relation":"calls", "confidence":"INFERRED", "source_file":"src/handoff.rs", "source_location":"L50"}]
        }).to_string();
        let result = graph_summary(&graph, Path::new("project"), "resume handoff").unwrap();
        assert_eq!(result.items.len(), 1);
        let summary = &result.items[0].text;
        assert!(summary.contains("resume_handoff — src/handoff.rs:42"));
        assert!(summary.contains("start_agent (calls, INFERRED) — src/handoff.rs:50"));
        assert!(!summary.contains("banana"));
        assert!(!summary.contains("outside"));
        assert!(summary.chars().count() <= MAX_TEXT);
        assert!(graph_summary(&graph, Path::new("project"), "nonexistent").unwrap().items.is_empty());
        assert!(graph_summary("{}", Path::new("project"), "handoff").is_err());
        assert!(graph_summary("invalid", Path::new("project"), "handoff").is_err());
    }

    #[test]
    fn relay_memory_graph_uses_only_fixed_project_location() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("graphify-out")).unwrap();
        fs::write(root.path().join("graphify-out").join("graph.json"), "{\"nodes\":[]}").unwrap();
        assert!(read_graphify(root.path(), "handoff").unwrap().items.is_empty());
        assert!(read_graphify(&root.path().join("not-the-project"), "handoff").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn relay_memory_source_roots_use_renderer_compatible_windows_paths() {
        assert_eq!(display_root(Path::new(r"\\?\C:\Projects\Relay")), r"C:\Projects\Relay");
        assert_eq!(display_root(Path::new(r"\\?\UNC\server\share\Relay")), r"\\server\share\Relay");
        let root = tempfile::tempdir().unwrap();
        assert!(!read_obsidian(root.path()).unwrap().root.starts_with(r"\\?\"));
        assert!(!graph_summary("{\"nodes\":[]}", &root.path().canonicalize().unwrap(), "memory").unwrap().root.starts_with(r"\\?\"));
    }

    #[test]
    fn relay_memory_distrusts_worker_indexes_scores_counts_and_raw_errors() {
        let valid = br#"{"matches":[{"index":0,"score":0.5}],"cached":1}"#;
        assert_eq!(semantic_response(valid, 1).unwrap().matches[0].index, 0);
        for json in [
            r#"{"matches":[{"index":1,"score":0.5}],"cached":0}"#,
            r#"{"matches":[{"index":0,"score":2}],"cached":0}"#,
            r#"{"matches":[{"index":0,"score":0.5},{"index":0,"score":0.4}],"cached":0}"#,
            r#"{"matches":[],"cached":2}"#,
            r#"{"matches":[],"cached":0,"unexpected":true}"#,
            "invalid",
        ] { assert!(semantic_response(json.as_bytes(), 1).is_err(), "{json}"); }
        let error = semantic_response(br#"{"error":"private imported content"}"#, 1).unwrap_err();
        assert!(!error.contains("private imported content"));
    }

    #[test]
    fn relay_memory_worker_command_has_no_project_or_provider_environment() {
        let python = Path::new(if cfg!(windows) { "C:/Python313/python.exe" } else { "/usr/bin/python3" });
        let command = worker_command(python, "print('ok')").unwrap();
        let std = command.as_std();
        assert_eq!(std.get_program(), python.as_os_str());
        assert_eq!(std.get_current_dir(), python.parent());
        let args: Vec<_> = std.get_args().collect();
        assert_eq!(args, ["-I", "-c", "print('ok')"]);
        let env: HashSet<_> = std.get_envs().map(|(k, _)| k.to_string_lossy().to_string()).collect();
        for name in ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "QDRANT_API_KEY", "PYTHONPATH", "HTTPS_PROXY"] { assert!(!env.contains(name)); }
        assert!(env.contains("PATH"));
        assert!(env.contains("OMP_NUM_THREADS"));
    }

    #[tokio::test]
    #[ignore = "requires installed Python, semantic dependencies/model and this project's graph"]
    async fn relay_memory_actual_native_connectors_and_worker() {
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().canonicalize().unwrap();
        let graph = read_graphify(&project, "handoff memory").unwrap();
        assert_eq!(graph.items.len(), 1);
        assert!(graph.items[0].text.contains(":") && graph.items[0].text.contains("## Symbols"));
        let fixture = tempfile::tempdir().unwrap();
        let default_notes = fixture.path().join("project-notes");
        fs::create_dir(&default_notes).unwrap();
        fs::write(default_notes.join("Handoff.md"), "# Recovery\nWhen an agent reaches its usage limit, continue the approved task in the other agent. Keep the project folder and user constraints.\n").unwrap();
        let notes_root = std::env::var_os("RELAY_MEMORY_WIKI").map(PathBuf::from).unwrap_or(default_notes);
        let notes = read_obsidian(&notes_root).unwrap();
        assert!(!notes.items.is_empty(), "The selected project wiki has no direct safe Markdown notes");
        assert!(!graph.root.starts_with(r"\\?\") && !notes.root.starts_with(r"\\?\"));
        let mut passages = vec![graph.items[0].text.chars().take(1_000).collect::<String>()];
        passages.extend(notes.items.iter().take(3).map(|i| i.text.chars().take(1_000).collect::<String>()));
        passages.push("A pastry recipe uses flour, butter and apples. Bake until golden.".into());
        validate_passages(&passages).unwrap();
        let python = trusted_python(&project).unwrap();
        let id = project_id(&fixture.path().canonicalize().unwrap());
        let input = serde_json::to_vec(&serde_json::json!({"project": id, "query":"Continue the coding task after an agent usage limit", "passages": passages})).unwrap();
        let start = std::time::Instant::now();
        let output = run_worker(&python, include_str!("relay_vectors.py"), input.clone(), WORKER_TIMEOUT).await.unwrap();
        let first = semantic_response(&output, passages.len()).unwrap();
        assert!(!first.matches.is_empty());
        assert_ne!(first.matches[0].index, passages.len() - 1, "Unrelated pastry must not be the top result");
        let output = run_worker(&python, include_str!("relay_vectors.py"), input, WORKER_TIMEOUT).await.unwrap();
        let second = semantic_response(&output, passages.len()).unwrap();
        assert_eq!(second.cached, passages.len());
        let empty = serde_json::to_vec(&serde_json::json!({"project": id, "query":"clear", "passages":[]})).unwrap();
        let cleared = run_worker(&python, include_str!("relay_vectors.py"), empty, WORKER_TIMEOUT).await.unwrap();
        assert!(semantic_response(&cleared, 0).unwrap().matches.is_empty());
        println!("Native graph: {} symbols/relationships omitted; notes: {} files; semantic passages: {}; first cache hits: {}; second cache hits: {}; elapsed: {:?}", graph.skipped, notes.items.len(), passages.len(), first.cached, second.cached, start.elapsed());
        // Exercise the identical production launcher against a controlled child,
        // without modifying the installed interpreter, PATH or environment.
        let probe = "import json,os,sys;d=json.load(sys.stdin);assert sys.flags.isolated;assert 'OPENAI_API_KEY' not in os.environ;assert 'QDRANT_API_KEY' not in os.environ;print(json.dumps(d))";
        let response = run_worker(&python, probe, b"{\"ok\":true}".to_vec(), Duration::from_secs(10)).await.unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&response).unwrap(), serde_json::json!({"ok":true}));
        assert!(run_worker(&python, "import time; time.sleep(5)", vec![], Duration::from_millis(100)).await.unwrap_err().contains("timed out"));
        assert!(run_worker(&python, "import sys;sys.stdout.write('x'*70000)", vec![], Duration::from_secs(10)).await.unwrap_err().contains("size limit"));
    }
}
