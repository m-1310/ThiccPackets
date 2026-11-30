'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createPackage } = require('@electron/asar');
const { zipSync } = require('fflate');
const { buildBridge } = require('./build-bridge.cjs');
const { extensionFiles } = require('./build-extension.cjs');
const { version, devDependencies } = require('../package.json');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const build = path.join(root, 'build', 'mac');
const electronVersion = devDependencies.electron;
const go = process.env.GO_BINARY || 'go';
const moduleVersion = 'github.com/jetbrains/go-dmg-writer@v0.0.0-20260914114223-48284c0071ae';
const moduleHash = 'h1:XpbbIE/eqEL2j8hQEntUv8lLn+61DM81shSrtHno9F0=';
const appleArchitectures = { arm64: 'arm64', x64: 'amd64' };
const electronHashes = {
  arm64: '00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245',
  x64: '9ce4b0e25ce95e743b2d8f04ebfbfd76027060ff8b47829de22334fbdbdd4cc4'
};

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function prepareImageWriter() {
  const downloaded = JSON.parse(execFileSync(go, ['mod', 'download', '-json', moduleVersion], { cwd: build, encoding: 'utf8' }));
  if (downloaded.Sum !== moduleHash) throw new Error('Unexpected disk image writer source checksum.');
  const vendored = fs.mkdtempSync(path.join(build, 'image-writer-'));
  for (const entry of ['go.mod', 'go.sum', 'internal']) {
    fs.cpSync(path.join(downloaded.Dir, entry), path.join(vendored, entry), { recursive: true });
  }
  const command = path.join(vendored, 'cmd', 'thiccpackets-image');
  fs.mkdirSync(command, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'mac-image.go'), path.join(command, 'main.go'));
  return vendored;
}

async function appArchive() {
  const tree = path.join(build, 'source');
  fs.mkdirSync(tree, { recursive: true });
  fs.cpSync(path.join(root, 'src'), path.join(tree, 'src'), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(tree, 'package.json'));
  const archive = path.join(build, 'app.asar');
  await createPackage(tree, archive);
  return fs.readFileSync(archive);
}

function macPlist() {
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>ThiccPackets</string>
  <key>CFBundleExecutable</key><string>ThiccPackets</string>
  <key>CFBundleIconFile</key><string>ThiccPackets.icns</string>
  <key>CFBundleIdentifier</key><string>app.thiccpackets.desktop</string>
  <key>CFBundleName</key><string>ThiccPackets</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
}

function macIcon(png) {
  const header = Buffer.alloc(16);
  header.write('icns', 0);
  header.writeUInt32BE(16 + png.length, 4);
  header.write('ic08', 8);
  header.writeUInt32BE(8 + png.length, 12);
  return Buffer.concat([header, png]);
}

async function buildMac(arch, writer, packed) {
  const directory = path.join(build, arch);
  fs.mkdirSync(directory, { recursive: true });
  const electronZip = process.env.ELECTRON_MAC_ZIP_DIR
    ? path.join(process.env.ELECTRON_MAC_ZIP_DIR, 'electron-v' + electronVersion + '-darwin-' + arch + '.zip')
    : await require('@electron/get').downloadArtifact({ version: electronVersion, artifactName: 'electron', platform: 'darwin', arch });
  if (await hashFile(electronZip) !== electronHashes[arch]) throw new Error('Electron archive checksum failed for ' + arch);
  const nativeHost = buildBridge('darwin', arch, directory);
  const launcher = path.join(directory, 'ThiccPackets');
  execFileSync(go, ['build', '-trimpath', '-ldflags', '-s -w', '-o', launcher, './scripts/mac-launcher.go'], {
    cwd: root,
    env: { ...process.env, GOOS: 'darwin', GOARCH: appleArchitectures[arch], CGO_ENABLED: '0' },
    stdio: 'inherit'
  });
  const contents = 'ThiccPackets.app/Contents/';
  const files = {
    [contents + 'MacOS/ThiccPackets']: [fs.readFileSync(launcher), { os: 3, attrs: (0o100755 << 16) >>> 0 }],
    [contents + 'Info.plist']: macPlist(),
    [contents + 'Resources/app.asar']: packed,
    [contents + 'Resources/ThiccPackets.icns']: macIcon(fs.readFileSync(path.join(root, 'src', 'icon.png'))),
    [contents + 'Resources/bridge/thiccpackets-bridge']: [fs.readFileSync(nativeHost), { os: 3, attrs: (0o100755 << 16) >>> 0 }]
  };
  for (const browser of ['chrome', 'firefox']) {
    for (const [file, data] of Object.entries(extensionFiles(browser))) {
      files[contents + 'Resources/' + browser + '-extension/' + file] = data;
    }
  }
  const applicationZip = path.join(directory, 'ThiccPackets.zip');
  fs.writeFileSync(applicationZip, zipSync(files));
  const image = path.join(output, 'ThiccPackets-' + version + '-macOS-' + arch + '.dmg');
  execFileSync(go, ['run', './cmd/thiccpackets-image', electronZip, applicationZip, image], {
    cwd: writer, stdio: 'inherit'
  });
  console.log('Built ' + image);
}

async function main() {
  const targets = process.argv.slice(2);
  if (targets.some(arch => !Object.hasOwn(appleArchitectures, arch))) throw new Error('Specify arm64 or x64.');
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(build, { recursive: true });
  const writer = prepareImageWriter();
  try {
    const archive = await appArchive();
    for (const arch of targets.length ? targets : Object.keys(appleArchitectures)) await buildMac(arch, writer, archive);
  } finally {
    fs.rmSync(writer, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
