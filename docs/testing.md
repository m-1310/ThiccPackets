# Verification matrix

| Check | Coverage |
| --- | --- |
| Node transfer tests | Rate conversion and sharing, live cap updates, queue limits, retries, idle timeout, sequential and segmented resume, URL replacement, checksums, and protected persistence. |
| Go native host tests | Chromium and Gecko caller checks, frame size validation. |
| Win32 x64 desktop | NSIS install, packaged launch, OS Downloads, sandboxed IPC, a verified download, protected URL persistence, and uninstall. |
| Google Chrome on Windows | Unpacked install, native messaging, direct link handoff, page picking, automatic capture, and browser fallback. |
| Microsoft Edge on Windows | Unpacked install, native messaging, direct link handoff, page picking, automatic capture, and browser fallback. |
| Mozilla Firefox 161 on Windows | Temporary add-on installation, popup connection check, native link handoff, and byte-for-byte verification of the saved file. |
| macOS Apple Silicon and Intel | Both native development DMGs built, mounted, and launched. The smoke test verified OS Downloads, IPC, SHA-256, and protected URL persistence. Browser handoff on macOS remains untested. |

The 0.4.0 Windows Chrome retest covered Settings groups and both app themes, the saved-file dialog, direct-media selection, capture and fallback. With the app fully closed, a redirected 512 KiB browser download started the registered desktop app, saved the expected bytes, and stopped Chrome’s duplicate. Capture checks used a disposable browser profile with the downloads permission granted in its test manifest.

For performance comparisons, use the same Windows host and Electron launch flags for both builds. Load 250 completed history entries, measure settled idle and an active 96 MiB eight-connection loopback transfer, and sample the full Electron process tree. Report CPU as a share of one logical core. Working sets can count shared pages more than once and can vary with the OS cache. Compare repeated runs and keep browser tests outside the sampling window.

See the [0.3.0 build verification run](https://github.com/m-1310/ThiccPackets/actions/runs/46435274591) for the native smoke logs and development artifacts.

Run `npm run lint` and `npm test`. For the native helper, run `go test ./bridge/main.go ./bridge/main_test.go`. Use `npm audit --audit-level=high` to gate high and critical advisories. The dependency audit currently reports a moderate advisory through Electron Builder's development-only minimatch dependency chain. The app package has no npm runtime dependencies.

For manual browser checks, use a temporary browser profile and a test download with a known checksum. Connect the native host, load the correct package, test the popup connection, send a link, and compare the saved bytes. For automatic capture, start with a direct download that can be replayed by the desktop. Then test a link that requires a browser session and confirm the browser keeps its transfer.

Stable release binaries require signing and architecture-specific smoke tests. Local previews and CI development artifacts carry narrower guarantees.
