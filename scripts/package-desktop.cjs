'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildBridge } = require('./build-bridge.cjs');
const { stageExtensions } = require('./build-extension.cjs');

const root = path.resolve(__dirname, '..');
const target = process.argv[2];
const arch = process.argv[3] || process.arch;
const signed = process.env.TP_SIGNED_BUILD === '1';

if (target !== process.platform || !['win32', 'darwin'].includes(target) || !['x64', 'arm64'].includes(arch)) {
  throw new Error('Build on the target operating system with x64 or arm64 Node.js.');
}
if (signed) {
  const required = target === 'win32' ? ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD']
    : ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  if (required.some(name => !process.env[name])) throw new Error('The signed build requires the publisher credentials documented in docs/building.md.');
}

stageExtensions();
buildBridge(target, arch);
const cli = require.resolve('electron-builder/cli.js');
const args = target === 'win32' ? ['--win', 'nsis'] : ['--mac', 'dmg'];
if (target === 'darwin') {
  execFileSync('/usr/bin/sips', ['-z', '1024', '1024', 'src/icon.png', '--out', 'build/mac-desktop-icon.png'],
    { cwd: root, stdio: 'inherit' });
}
if (signed) {
  args.push('-c.forceCodeSigning=true');
  if (target === 'darwin') args.push('-c.mac.notarize=true');
} else if (target === 'win32') args.push('-c.win.signExecutable=false');
else args.push('-c.mac.identity=-', '-c.mac.notarize=false', '-c.mac.hardenedRuntime=false');
execFileSync(process.execPath, [cli, ...args, '-c.directories.output=dist/desktop', '--' + arch, '--publish', 'never'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: signed ? 'true' : 'false' }
});
