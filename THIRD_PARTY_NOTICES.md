# Third-party notices

## Agentrium

Tesseracq Relay is derived from [Agentrium v1.47.1](https://github.com/talayash/agentrium/tree/c83372b83f7d1fc547d3e9eac3c0c13743e7b030), commit `c83372b83f7d1fc547d3e9eac3c0c13743e7b030`, by Tal Ayash and contributors. The original MIT license and `Copyright (c) 2026 ADE-1` notice are retained verbatim in [LICENSE](LICENSE). A copy also ships in [public/notices/Agentrium-MIT.txt](public/notices/Agentrium-MIT.txt).

Tivenesh maintains Tesseracq Relay. Its changes include product identity and artwork, separate local storage, disconnected upstream services, handoff verification evidence, documentation and build checks. This does not replace upstream authorship or license terms.

## Bundled fonts

The WOFF2 files in `src/fonts/` are retained from the upstream release without modification. They remain under the SIL Open Font License, Version 1.1, rather than the application's MIT license.

| Font | Copyright and source | Full license |
| --- | --- | --- |
| Inter | Copyright 2020 The Inter Project Authors. [Inter](https://github.com/rsms/inter), [Google Fonts license source](https://github.com/google/fonts/blob/main/ofl/inter/OFL.txt). | [Inter-OFL.txt](public/notices/Inter-OFL.txt) |
| JetBrains Mono | Copyright 2020 The JetBrains Mono Project Authors. [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), [Google Fonts license source](https://github.com/google/fonts/blob/main/ofl/jetbrainsmono/OFL.txt). | [JetBrainsMono-OFL.txt](public/notices/JetBrainsMono-OFL.txt) |

The full font licenses are included in `public/notices/` so Vite copies them into the frontend distribution. Upstream did not include separate font license files. These notices are supplied from the font projects' Google Fonts distribution.

## Software dependencies

The application uses third-party JavaScript and Rust packages under their respective licenses. Dependency versions are recorded in `package-lock.json` and `src-tauri/Cargo.lock`. Those packages retain their own copyright and license terms. Installed package license files remain authoritative. [JavaScript package notices](public/notices/npm-dependencies.txt) collect the available license and notice texts from the locked production dependency tree.

Two published npm packages omit a license file at their package root. The collected notices include their source copyright statements and license sources.

- [`@xterm/addon-serialize` 0.13.0](https://github.com/xtermjs/xterm.js/tree/5.5.0/addons/addon-serialize) is MIT-licensed under the [xterm.js 5.5.0 root license](https://github.com/xtermjs/xterm.js/blob/5.5.0/LICENSE).
- [`format` 0.2.2](https://github.com/samsonjs/format) declares the [MIT license](https://sjs.mit-license.org/). Its packaged `Readme.md` credits `Copyright 2010 - 2014 Sami Samhuri sami@samhuri.net`. Its source header also retains `Copyright 2010 - 2013 Sami Samhuri <sami@samhuri.net>`.

## Names and artwork

The Tesseracq Labs mark was supplied by the project owner and is used for Relay's identity. Claude Code, Codex, Cursor, Antigravity and other product names or symbols identify third-party tools and belong to their respective owners. Their inclusion does not imply affiliation or endorsement.
