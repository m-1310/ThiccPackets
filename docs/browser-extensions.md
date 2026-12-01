# Browser extensions

| Browser | Package | Developer installation |
| --- | --- | --- |
| Google Chrome | `ThiccPackets-<version>-Chrome.zip` | Open `chrome://extensions`, enable Developer mode and load the extracted folder. |
| Microsoft Edge | `ThiccPackets-<version>-Edge.zip` | Open `edge://extensions`, enable Developer mode and load the extracted folder. |
| Mozilla Firefox 140+ | `ThiccPackets-<version>-Firefox.zip` | Open `about:debugging#/runtime/this-firefox` and load the extracted manifest as a temporary add-on. Firefox removes temporary add-ons on restart. |

In the desktop app open **Settings → Browser integration**, choose the browser and connect. This writes a per-user native host manifest and reveals the bundled extension. Reconnect after moving the app. Use **Check desktop connection** in the extension to verify the host. A handoff starts the registered app if it is closed.

The shared Chromium manifest uses a stable public key for a stable extension ID. Firefox uses a stable Gecko ID and background script. The manifest and Go host check the caller identity. Native requests use length-prefixed JSON over standard I/O. The desktop application receives only the submitted URLs and limited download metadata. The browser keeps its authentication cookies.

Automatic capture is opt-in. Grant browser downloads access, set allowed extensions and optionally exclude domains. Capture considers safe downloads of at least 64 KiB, including links redirected to a direct file. If the desktop can’t check the file or queue it, the extension asks the browser to resume the original transfer. Extremely fast downloads may finish in the browser before capture.

**Find files & media** searches the active page for file links, download buttons backed by links, and direct audio and video sources. Browser-managed downloads triggered by scripts can enter automatic capture when Chrome reports their file metadata. YouTube pages link to YouTube’s official download options. Blob URLs, adaptive stream manifests, and protected media stay in the browser.

Unsigned temporary and unpacked packages are provided for local installation. Browser-store publication is separate.

See [the verification matrix](testing.md) for actual test coverage.
