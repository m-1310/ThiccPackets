# Browser extensions

## Connect the desktop app

1. Install and open ThiccPackets. [Desktop installation guide](installation.md)
2. Open **Settings → Browser integration**, select your browser, and click **Connect browser**. This registers the native host for your account and opens the bundled extension folder.
3. Use the revealed folder in the steps below. For a separate ZIP, choose the file ending in `-Chrome.zip`, `-Edge.zip`, or `-Firefox.zip`, extract it, and select the folder that contains `manifest.json`.

## Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the extension folder.
3. Open the **Extensions** menu and pin **ThiccPackets** for quick access. [Chrome’s unpacked extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Microsoft Edge

1. Open `edge://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the extension folder.
3. Open the **Extensions** menu and show **ThiccPackets** in the toolbar.

## Firefox 140+

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and select `manifest.json` from the Firefox extension folder.
3. Reload the temporary add-on after restarting Firefox. These packages are for developer installation.

## Verify the connection

1. Open the extension popup, expand **Browser settings**, and click **Check desktop connection**.
2. Right-click a direct download link and select **Send to ThiccPackets**, or paste the link into the popup.
3. Confirm the job appears in **Downloads**. Repeat with the app closed to check automatic launch.

If the connection fails, return to **Settings → Browser integration**, reconnect the same browser, and reload the extension. Reconnect after moving the app. [Verification matrix](testing.md)

## Automatic capture and video links

To turn on automatic capture, open the extension popup, expand **Browser settings**, check **Capture matching browser downloads**, and select **Save browser settings**. Approve downloads access when the browser asks. The default list includes common installers, archives, documents, and media. You can edit the list or exclude domains.

Capture considers safe downloads of at least 64 KiB, including links redirected to a direct file. If the desktop can’t check the file or queue it, the extension asks the browser to resume the original transfer. Extremely fast downloads may finish in the browser before capture.

For a matching Google Drive file, click **Download** in Drive. ThiccPackets opens the progress window and controls the original browser transfer. Keep the browser open. The same file continues from its current progress and saves in the browser’s chosen location. Pause, resume, and cancel use the browser’s download controls. For desktop speed limits, split connections, and scheduling, choose a stored file through [direct Google Drive downloads](google-drive.md).

**Find files & media** searches the active page for file links, download buttons backed by links, and direct audio and video sources. Downloads triggered by scripts can enter automatic capture when Chrome reports their file metadata. Blob URLs, adaptive stream manifests, and protected media stay in the browser.

YouTube watch links surface YouTube’s download options. Use YouTube Studio to download a video you uploaded or Google Takeout to export your uploads. YouTube Premium offline viewing stays in YouTube. [YouTube download help](https://support.google.com/youtube/answer/56100)

## How the connection works

The shared Chromium manifest uses a stable extension ID. Firefox uses a stable Gecko ID and background script. The manifest and native host check the caller identity, then exchange length-prefixed JSON over standard I/O. For Google Drive, the extension shares the site origin and transfer status. The browser keeps its authentication cookies and the full Drive URL.
