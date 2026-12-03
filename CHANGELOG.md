# Changelog

## 0.4.4

- Added direct Google Drive downloads for stored files selected through Google Picker. Direct transfers use the desktop engine’s speed limits, integrity checks, and split connections when Drive verifies byte ranges.
- Added local import of a Google OAuth Desktop App client and protected storage for Drive authorization.

## 0.4.3

- Opened matching Google Drive downloads in the desktop app while keeping the original, signed-in browser transfer. The progress window can pause, resume, or cancel that transfer and show the completed file.

## 0.4.2

- Kept saved bytes when a download can no longer safely resume. Restarting from zero now requires confirmation.
- Opened the download progress window for new desktop and browser transfers. This can be turned off in General settings.
- Made MB/s the default display unit and added website resume status to the transfer list and progress window.

## 0.4.1

- Added the desktop app icon to the browser toolbar, extensions page, and popup.
- Retried automatic capture when a browser download receives its file information during an active check, and added more installer and document types to the default list.

## 0.4.0

- Reduced transfer refresh overhead by sending progress for active rows only. Stopped background clocks when their corresponding features are inactive.
- Grouped the green Settings interface and moved Scheduler and Browser integration into it. Added automatic Kbps/Mbps display and a saved-file dialog.
- Improved direct file and media discovery, smaller browser capturable files, and redirects. Verified Chrome cold launch and fallback.
- Added manual stable update checks, SHA-256-verified installer downloads, and a combined GitHub Actions archive.

## 0.3.0

- Added per-file and shared speed limits, bit and byte units, and a rolling speed display.
- Added replacement-link review, guarded segmented resume, SHA-256 checks, and OS-protected URL storage.
- Added queue and history controls, download notifications, timeout settings, green light and dark themes, and settings backup and restore.
- Added separate Chrome, Edge and Firefox packages plus native packaging and runtime checks in GitHub Actions.

## 0.2.1

- Fixed Windows timer credit loss when applying bandwidth limits. Verified a complete 8.43 GiB ISO against Microsoft’s SHA-256 after segmented pause and relaunch.
