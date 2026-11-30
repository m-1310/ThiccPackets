# Browser extensions

| Browser | Package | Developer installation |
| --- | --- | --- |
| Google Chrome | `ThiccPackets-<version>-Chrome.zip` | Open `chrome://extensions`, enable Developer mode and load the extracted folder. |
| Microsoft Edge | `ThiccPackets-<version>-Edge.zip` | Open `edge://extensions`, enable Developer mode and load the extracted folder. |
| Mozilla Firefox 140+ | `ThiccPackets-<version>-Firefox.zip` | Open `about:debugging#/runtime/this-firefox` and load the extracted manifest as a temporary add-on. Firefox removes temporary add-ons on restart. |

In the desktop app open **Browser integration**, choose the browser and connect. This writes a per-user native host manifest and reveals the bundled extension. Reconnect after moving the app. Use **Check desktop connection** in the extension to verify the host.

The shared Chromium manifest uses a stable public key for a stable extension ID. Firefox uses a stable Gecko ID and background script. The manifest and Go host check the caller identity. Native requests use length-prefixed JSON over standard I/O. The desktop application receives only the submitted URLs and limited download metadata. The browser keeps its authentication cookies.

Automatic capture is opt-in. Grant browser downloads access, set allowed extensions and optionally excluded domains. Capture considers safe downloads of at least 1 MiB. If the desktop can’t check the origin file or queue it, the extension asks the browser to resume the original transfer. Unsigned temporary and unpacked packages are provided for local installation. Browser-store publication is separate.

See [the verification matrix](testing.md) for actual test coverage.
