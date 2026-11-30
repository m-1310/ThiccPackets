# Verification matrix

| Check | Coverage |
| --- | --- |
| Node transfer tests | Rate conversion and sharing, live cap updates, queue limits, retries, idle timeout, sequential and segmented resume, URL replacement, checksums, and protected persistence. |
| Go native host tests | Chromium and Gecko caller checks, frame size validation. |
| Win32 x64 desktop | Packaged launch, OS Downloads, sandboxed IPC, a verified download, and protected URL persistence. |
| Google Chrome on Windows | Unpacked install, native messaging, direct link handoff, page picking, automatic capture, and browser fallback. |
| Microsoft Edge on Windows | Unpacked install, native messaging, direct link handoff, page picking, automatic capture, and browser fallback. |
| Mozilla Firefox 161 on Windows | Temporary add-on installation, popup connection check, native link handoff, and byte-for-byte verification of the saved file. |
| macOS | Local cross-built DMGs can be inspected on Windows. Native Apple Silicon and Intel build and launch verification runs in GitHub Actions. |

Run `npm run lint` and `npm test`. For the native helper, run `go test ./bridge/main.go ./bridge/main_test.go`. Use `npm audit --audit-level=high` to gate high and critical advisories. The dependency audit currently reports a moderate advisory through Electron Builder's development-only minimatch dependency chain. The app package has no npm runtime dependencies.

For manual browser checks, use a temporary browser profile and a test download with a known checksum. Connect the native host, load the correct package, test the popup connection, send a link, and compare the saved bytes. For automatic capture, start with a direct download that can be replayed by the desktop. Then test a link that requires a browser session and confirm the browser keeps its transfer.

Stable release binaries require signing and architecture-specific smoke tests. Local previews and CI development artifacts carry narrower guarantees.
