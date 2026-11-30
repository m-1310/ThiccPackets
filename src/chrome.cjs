'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { app, shell } = require('electron');

const run = promisify(execFile);
const hostName = 'app.thiccpackets.desktop';
const firefoxId = 'thiccpackets@thiccpackets.app';
const browsers = {
  chrome: { name: 'Chrome', registry: 'Google\\Chrome', mac: ['Google', 'Chrome'], extension: 'chrome-extension' },
  edge: { name: 'Edge', registry: 'Microsoft\\Edge', mac: ['Microsoft Edge'], extension: 'chrome-extension' },
  firefox: { name: 'Firefox', registry: 'Mozilla', mac: ['Mozilla'], extension: 'firefox-extension' }
};

async function connectChrome(selection = 'chrome') {
  if (!Object.hasOwn(browsers, selection)) throw new Error('Choose a supported browser.');
  const browser = browsers[selection];
  const packagePath = app.getAppPath();
  if (path.extname(packagePath) !== '.asar') throw new Error('Install a ThiccPackets build to connect the browser.');
  const resources = path.dirname(packagePath);
  const extension = path.join(resources, browser.extension);
  const manifest = JSON.parse(await fs.readFile(path.join(extension, 'manifest.json'), 'utf8'));
  const origin = selection === 'firefox' ? { allowed_extensions: [firefoxId] } : {
    allowed_origins: ['chrome-extension://' + createHash('sha256').update(Buffer.from(manifest.key, 'base64'))
      .digest('hex').slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16))) + '/']
  };
  const host = path.join(resources, 'bridge',
    process.platform === 'win32' ? 'thiccpackets-bridge.exe' : 'thiccpackets-bridge');
  await fs.access(host, constants.X_OK);
  const directory = process.platform === 'win32'
    ? path.join(app.getPath('userData'), selection)
    : path.join(app.getPath('home'), 'Library', 'Application Support', ...browser.mac, 'NativeMessagingHosts');
  const installation = path.join(directory, hostName + '.json');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(installation, JSON.stringify({
    name: hostName,
    description: 'ThiccPackets browser integration',
    path: host,
    type: 'stdio',
    ...origin
  }, null, 2) + '\n', { mode: 0o600 });
  if (process.platform === 'win32') {
    const registryKey = 'HKCU\\Software\\' + browser.registry + '\\NativeMessagingHosts\\' + hostName;
    await run('reg.exe', ['ADD', registryKey, '/ve', '/t', 'REG_SZ', '/d', installation, '/f'],
      { windowsHide: true });
  }
  shell.showItemInFolder(extension);
  return extension;
}

module.exports = { connectChrome };
