# Install ThiccPackets

## Download a build

Use a signed installer from GitHub Releases when one is available. To try a development build, sign in to GitHub, open a successful workflow run, and download the **ThiccPackets-development-…** artifact under **Artifacts**. The combined archive contains the Windows installer, both macOS disk images, the browser extension ZIPs, and `SHA256SUMS.txt`. Actions artifacts expire after 30 days. [Releases](https://github.com/m-1310/ThiccPackets/releases) · [Builds on main](https://github.com/m-1310/ThiccPackets/actions/workflows/ci.yml?query=branch%3Amain)

Extract the archive before opening an installer. To verify the download, compare the installer’s SHA-256 with its entry in `SHA256SUMS.txt`. From the extracted folder, run the command for your platform and replace the example filename with the one you downloaded.

**Windows PowerShell**

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\ThiccPackets-0.4.0-Windows-x64.exe
```

**macOS Terminal**

```sh
shasum -a 256 ThiccPackets-0.4.0-macOS-arm64.dmg
```

## Windows x64

1. Open `ThiccPackets-<version>-Windows-x64.exe` from the extracted archive.
2. Follow the installer prompts and choose the destination for the application.
3. Open **ThiccPackets** from the Start menu.

Development installers are unsigned. Use the signed release when your Windows security policy requires a verified publisher.

## macOS 13 or later

1. Open **Apple menu → About This Mac**. Choose `macOS-arm64.dmg` for an Apple chip or `macOS-x64.dmg` for an Intel processor.
2. Open the disk image, then drag **ThiccPackets** to **Applications**.
3. Eject the disk image and open **ThiccPackets** from **Applications**.

Development disk images use ad hoc signing. If Gatekeeper blocks a development build you obtained from this repository and verified against the archive checksum, Apple documents a per-app approval in **System Settings → Privacy & Security**. Use a signed and notarized release for normal installation. [Apple’s Gatekeeper guide](https://support.apple.com/en-us/102445)

## First download and browser setup

In ThiccPackets, select **Add download**, paste a direct HTTP(S) file URL, and choose **Start download**. Files go to your account’s Downloads folder by default. Change it in **Settings → General**. For handoff from Chrome, Edge, or Firefox, connect the browser and load the extension. [Browser setup guide](browser-extensions.md)

## Update or uninstall

Use **Settings → Updates → Check for updates** to look for the latest stable build. If an installer is offered, download it, let ThiccPackets verify it, and quit the app before running it. On macOS, replace the copy in Applications. Keep the same app data folder to retain settings and transfer history, and reconnect the browser if the app moves.

To uninstall on Windows, use **Settings → Apps → Installed apps**. On macOS, quit the app and move **ThiccPackets** from Applications to the Trash. Remove the browser extension from the browser’s extensions page. [Troubleshooting](troubleshooting.md)
