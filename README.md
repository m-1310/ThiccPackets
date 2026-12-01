# ThiccPackets

ThiccPackets is a desktop download manager for Windows and macOS. Keep large transfers organized, pause them safely, and hand off direct HTTP(S) links from a browser.

[![Build and test status](https://github.com/m-1310/ThiccPackets/actions/workflows/ci.yml/badge.svg)](https://github.com/m-1310/ThiccPackets/actions/workflows/ci.yml)

![ThiccPackets desktop queue with a completed transfer](docs/images/thiccpackets.png)

## Features

- Segmented downloads, pause and resume, retries with backoff, and category folders.
- Search, history, numbered batches such as `file[001-010].zip`, and named queues with independent schedules.
- Live speed limits for the whole app and individual transfers. New installs display Kbps or Mbps automatically. Byte units are available in Settings.
- Replacement-link review with metadata, byte-range validation, and preservation of unverified partial downloads.
- Optional SHA-256 verification, transfer notifications, and settings backups.
- Browser handoff with automatic desktop launch, direct-media discovery, and optional capture with browser fallback.
- Saved-file dialog with Open file and Show in folder. Check for stable updates and download verified installers from Settings.

## Install

- **Windows x64:** Run the NSIS installer. Uninstall from Windows Settings.
- **macOS 13 or later:** Open the DMG and drag ThiccPackets into Applications. Use `arm64` for Apple Silicon and `x64` for Intel. Signed release builds use Developer ID and notarization.
- **Download links:** Check [GitHub Releases](https://github.com/m-1310/ThiccPackets/releases) for signed releases. To test a development package, use an artifact from a successful [Actions run](https://github.com/m-1310/ThiccPackets/actions). Development artifacts use development signing and may show an operating-system trust warning.

By default the app uses the account’s OS Downloads folder, including a redirected Windows Downloads folder. Change it in **Settings → General**. Use **Default** to restore the OS location. Category folder routing is optional.

### Browser extensions

Open **Settings → Browser integration**, choose Chrome, Edge or Firefox and connect the native host. Load the revealed folder using your browser’s developer tools. Right-click a downloadable link or use **Find files & media** in the popup. The popup can test the native connection and configure opt-in capture. Installation and browser verification are documented in the [extension guide](docs/browser-extensions.md).

## Speed and settings

**Settings → Speed** controls the aggregate cap, display unit and refresh interval. Download details applies a per-file cap immediately. Turn either cap off for unlimited use at that level. **Downloads** configures concurrent files, range workers, duplicates, checksums and automatic resume. **Network** configures retries and timeouts. **Categories** and **Scheduler** manage file routing and daily queue windows. **General** covers appearance, notifications, the saved-file dialog, startup and tray behavior. **Advanced** backs up or resets settings and copies redacted diagnostics.

**Settings → Updates** checks the latest stable GitHub release and offers the installer that matches your operating system and architecture when GitHub provides a SHA-256 digest. ThiccPackets verifies the download before saving the installer. Open the installer when you’re ready to upgrade.

[Speed measurement and IDM comparison](docs/speed.md)

## Replace an expired URL

Pause the job, open its details, paste the new link and select **Check replacement URL**. Review the source and destination, metadata, and byte-range result before confirming. Continuation requires verifiable resource identity, matching length and an actual range response. If identity or range support cannot be established, the app offers to add a separate paused download. The original partial file and job remain available.

Use an expected SHA-256 from a trusted source when one exists. The app can use a supported server-provided representation digest, or hash a completed file from its details. Displayed hashes only establish a match when compared against a trusted expected value.

## Develop and test

Use Node.js 24 and Go 1.26 or newer. The development app can run without Go. Packaging requires Go. For reproducible builds use the lockfile.

```sh
npm ci
npm start
npm run lint
npm test
npm run build:extension
```

Use `npm run build:win` on Windows or `npm run build:mac` on macOS. [Build and signing instructions](docs/building.md) cover environment variables, cross-built previews, checksums and release gates.

## Project guide

- [Architecture](docs/architecture.md)
- [Troubleshooting and limitations](docs/troubleshooting.md)
- [Contributing](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

ThiccPackets handles direct HTTP(S) resources. Browser session credentials stay in the browser. Firefox packages are temporary developer installations unless Mozilla signs them. The interface is currently English. See the [verification matrix](docs/testing.md) for platform and browser test coverage.

[MIT License](LICENSE)
