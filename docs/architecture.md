# Architecture

ThiccPackets uses Electron with a sandboxed HTML/CSS/JavaScript renderer. A narrow preload bridge exposes named IPC calls. The Electron main process owns network traffic, OS dialogs, settings, files and the queue. The download engine runs without Electron in the Node test suite. A small Go program bridges browser native messaging to the running desktop process through a short-lived local mailbox. Electron Builder packages the desktop app. The browser packages use shared scripts.

## Baseline assessment

The existing queue supports per-queue schedules and limits, category folders, retries, single-stream resume and validated segmented transfers. Version 0.2.1 completed a real 8.43 GiB ISO after pause and relaunch. Separate Windows tests exercised Chrome's capture and fallback. macOS DMGs had structural checks only.

The baseline sampled short-term speed per transfer and throttled all chunks through a shared byte budget. A many-segment job could submit more budget requests than a single-stream job. Settings accepted only integral KiB/s. Replacing a source wrote the new URL before verifying it. Persisted transfer records contained signed URLs in plaintext. A large merge had no distinct status. Installer and browser checks had no public CI pipeline.

## Implementation plan

1. Keep the queue, resume files, category rules and renderer boundary. Define canonical byte rates, fair shared limits, per-job limits and a stable speed window.
2. Probe replacement links before committing them. Require representation evidence for continuing partial files. Preserve the original job when a new independent copy is needed. Verify known SHA-256 values before publishing completed files.
3. Protect stored URLs, validate destination access, and expose useful timeouts, retry settings, file actions and diagnostics in the existing green interface.
4. Share extension code across browsers, generate their manifest variants and verify native host origin checks. Record browser and platform results separately.
5. Add native package validation, automated tests, publishing gates and contributor documentation. Review the staged repository for secrets and private artifacts before pushing the initial commit.
