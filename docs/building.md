# Build and release

Install Node.js 24 and Go 1.26 or newer. Run `npm ci`. The app uses the Node runtime bundled with Electron.

| Target | Command | Location |
| --- | --- | --- |
| Windows installer | `npm run build:win` on Windows | `dist/desktop/ThiccPackets-<version>-Windows-x64.exe` with x64 Node |
| macOS disk image | `npm run build:mac` on the target Mac | `dist/desktop/ThiccPackets-<version>-macOS-<arch>.dmg` |
| macOS preview from Windows | `npm run build:mac:preview` | `dist/` |
| Extension ZIPs | `npm run build:extension` | `dist/` |

The macOS preview is a cross-built development package. The native macOS CI job builds, mounts and launches each DMG on its target architecture. Run `node scripts/smoke-desktop.cjs <path-to-installed-executable>` for a temporary-profile smoke test. The Windows CI job installs, launches and uninstalls the NSIS package. Windows ARM64 packaging can be attempted with ARM64 Node and Go, but the release matrix currently validates x64.

`GO_BINARY` optionally points to an alternate Go executable. `ELECTRON_MAC_ZIP_DIR` optionally points to verified archives for the Windows preview. The .env example documents these overrides. They are read from the process environment; npm does not load a .env automatically.

## Publish

Supply these through GitHub Secrets before an authorized maintainer pushes the version tag:

- Windows Authenticode `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`
- Apple Developer ID `CSC_LINK` and `CSC_KEY_PASSWORD`
- Apple notarization `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`

Check that the version matches `package.json`, update the changelog and release notes, and confirm CI on main. A matching `v<version>` tag requests signed builds. Release creation waits for installer and app smoke tests, publisher verification, Apple notarization, and all expected artifacts. The workflow publishes SHA-256 checksums alongside the binaries.

Successful non-tag runs collect all native installers and extension ZIPs in a single `ThiccPackets-development-<run>` Actions artifact with `SHA256SUMS.txt`. The archive is retained for 30 days.

Verify downloaded release files against `SHA256SUMS.txt`. Use `Get-FileHash -Algorithm SHA256` on Windows or `shasum -a 256` on macOS. Before upgrading, quit the app. Existing settings and history are read from the same app data directory. The first upgraded launch moves legacy saved URLs into OS-protected storage.

The app checks the public GitHub stable release endpoint when requested under **Settings → Updates**. It accepts an installer for the current platform only when the asset URL matches the repository, tag, and filename, and GitHub supplies an SHA-256 digest. The desktop app verifies that digest during download. Installation is user-initiated.
