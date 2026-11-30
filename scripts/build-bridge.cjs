'use strict';

const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const manifest = require('../extension/manifest.json');

const root = path.resolve(__dirname, '..');
const arches = { x64: 'amd64', arm64: 'arm64' };
const platforms = { win32: 'windows', darwin: 'darwin' };

function buildBridge(platform, arch, directory = path.join(root, 'build', 'bridge')) {
  if (!platforms[platform] || !arches[arch]) throw new Error('Specify win32/darwin and x64/arm64.');
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
    .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const origin = 'chrome-extension://' + id + '/';
  const executable = path.join(directory, 'thiccpackets-bridge' + (platform === 'win32' ? '.exe' : ''));
  mkdirSync(directory, { recursive: true });
  execFileSync(process.env.GO_BINARY || 'go', [
    'build', '-trimpath', '-ldflags', '-s -w -X main.allowedOrigin=' + origin, '-o', executable, './bridge/main.go'
  ], {
    cwd: root,
    env: { ...process.env, GOOS: platforms[platform], GOARCH: arches[arch], CGO_ENABLED: '0' },
    stdio: 'inherit'
  });
  return executable;
}

if (require.main === module) buildBridge(process.argv[2], process.argv[3]);
module.exports = { buildBridge };
