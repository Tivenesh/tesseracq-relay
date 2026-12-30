<p align="center">
  <img src="src/assets/app-icon.png" width="112" height="112" alt="Tesseracq Labs mark" />
</p>

<h1 align="center">Tesseracq Relay</h1>

<p align="center"><strong>Keep the task. Carry the context. Check the work.</strong></p>
<p align="center">Keep your task, Git changes and test notes together when you switch coding agents.</p>

<p align="center">
  <a href="#run-on-windows">Run locally</a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#source-and-license">Source &amp; license</a>
</p>

---

**0.1.0 · Initial source release.** Maintained by [Tivenesh](https://github.com/Tivenesh) at Tesseracq Labs. Build from source using the instructions below. Automated checks are defined in [CI](.github/workflows/ci.yml). This release does not provide signed installers or automatic updates.

## What you can do

| Work | Keep it together |
| --- | --- |
| Run coding CLIs | Open Claude Code, Codex, Cursor and Antigravity terminal sessions in tabs or a grid. |
| Isolate tasks | Use Git worktrees and task context without mixing each task into the same working directory. |
| Switch agents | Move task context between agents and record test notes with the handoff. |
| Review the result | Inspect changed files and diffs before finishing a task. |
| Return to work | Restore local sessions and workspace state. |

The CLI tools, provider accounts and any paid plans are separate from Relay. Install the tools you intend to use and sign in through their own supported flows. Their network use and charges follow their providers' terms.

Relay stores its workspace state locally. Cloud accounts, sync, analytics, feedback and automatic updates are disabled. Coding CLIs and features that access a remote repository or web page can still use the network.

## Run on Windows

Install these first.

- Windows with Microsoft Edge WebView2 Runtime.
- Node.js 22, version 22.12.0 or newer, with npm.
- Stable Rust with the MSVC toolchain, plus Visual Studio Build Tools with **Desktop development with C++** and a Windows SDK.
- Git and at least one supported coding CLI on `PATH`.

Run these commands in Windows PowerShell 5.1.

```powershell
git clone https://github.com/Tivenesh/tesseracq-relay.git
Set-Location tesseracq-relay
npm ci
npm run tauri -- dev
```

`npm run dev` starts the frontend preview only. Native terminal, filesystem and Git operations require the Tauri app.

Build an unsigned local Windows installer.

```powershell
npm run tauri -- build --bundles nsis
```

The installer is written under `src-tauri/target/release/bundle/nsis/`. Windows may show an unknown-publisher prompt for this unsigned build.

## Check a change

```powershell
npm run build
npm run test:run
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

CI runs frontend builds and tests and Rust tests on Linux with Tauri's native build dependencies. It does not publish releases or deploy services. macOS and Linux packaging remain inherited build targets. Platform support needs testing on the target machine.

## Direction

Relay's focus is a clear task boundary, useful handoff context and visible evidence of what was checked. This release adds Tesseracq branding, separate app identity and local storage, disconnected upstream services, and a verification evidence field in handoffs. It retains the upstream terminal, task, worktree and review foundations.

The evidence field records what a person or agent reports. It does not independently prove that a test passed. There is no hosted Relay service or new autonomous orchestration engine in this release.

## Source and license

Tesseracq Relay is derived from [Agentrium v1.47.1](https://github.com/talayash/agentrium/tree/c83372b83f7d1fc547d3e9eac3c0c13743e7b030), by Tal Ayash and contributors, based on commit [`c83372b83f7d1fc547d3e9eac3c0c13743e7b030`](https://github.com/talayash/agentrium/commit/c83372b83f7d1fc547d3e9eac3c0c13743e7b030). The upstream [MIT license](LICENSE), including its original copyright notice, is preserved unchanged.

See [third-party notices](THIRD_PARTY_NOTICES.md) for fonts, dependencies and brand attribution. The Tesseracq Labs mark identifies Relay. Third-party product names identify their respective tools. This project does not claim their endorsement or exclusive authorship of the upstream code.
