# Troubleshooting

- **Download link expired** — Open the job’s details and check a fresh link. Check the response status and metadata. If the server changes or can’t verify a range, keep the existing partial in place and add a separate copy.
- **Cannot save** — Pick a writable Downloads or category folder. A disconnected volume can make existing transfer fragments unavailable.
- **Checksum mismatch** — Keep the partial file until you have a trusted checksum or a new verified source. The manager keeps a mismatched file out of its completed output.
- **Unexpectedly low speed** — Check both the global and per-file caps and verify the units. A site may restrict ranges or connection counts. Inspect the Details panel for retry and assembly state.
- **Browser cannot connect** — Connect the appropriate browser in the desktop app, reload the extension and use Check desktop connection. Signed-in and session-dependent downloads can remain in the browser.
- **Google Drive download opens in the browser** — Enable automatic capture in the ThiccPackets extension and click **Download** in Drive. Matching downloads appear in ThiccPackets while the browser continues handling the original request. Reload the extension to reconnect an in-progress Drive download if the desktop connection closed.
- **Saved link is unavailable** — If the OS cannot decrypt a saved link, the app keeps the transfer paused. Use the replacement-link review to continue.
- **Resume blocked** — The app kept the saved bytes. Resume needs a matching HTTP byte range and a file validator or expected SHA-256. Check a replacement link, supply the publisher’s SHA-256 if available, or use **Restart from beginning** in Download details to discard saved bytes after confirmation.
- **New download starts in the background** — Turn on **Open the progress window when a download starts** in **Settings → General**.

The desktop UI is English. Proxy overrides, custom user agents, FTP, stream extraction, recursive site mirroring and persistent file logs are outside the current implementation. Apps can use their OS release support and release verification matrix to determine native coverage. ThiccPackets does not manage FTP credentials or browser sessions.
