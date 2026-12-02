'use strict';

const { readdirSync, readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { zipSync } = require('fflate');
const { version } = require('../package.json');

const root = path.resolve(__dirname, '..');
const extension = path.join(root, 'extension');
const browserNames = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' };

function extensionFiles(browser) {
  const entries = Object.fromEntries(readdirSync(extension).map(file => [file, readFileSync(path.join(extension, file))]));
  entries['icon.png'] = readFileSync(path.join(root, 'src', 'icon.png'));
  const manifest = JSON.parse(entries['manifest.json']);
  manifest.version = version;
  if (browser === 'firefox') {
    delete manifest.key;
    manifest.background = { scripts: ['capture-settings.js', 'background.js'] };
    manifest.browser_specific_settings = {
      gecko: { id: 'thiccpackets@thiccpackets.app', strict_min_version: '140.0',
        data_collection_permissions: { required: ['none'] } }
    };
  }
  entries['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return entries;
}

function stageExtensions() {
  const directories = {};
  for (const browser of ['chrome', 'firefox']) {
    const directory = path.join(root, 'build', 'extensions', browser);
    mkdirSync(directory, { recursive: true });
    for (const [name, data] of Object.entries(extensionFiles(browser))) writeFileSync(path.join(directory, name), data);
    directories[browser] = directory;
  }
  return directories;
}

if (require.main === module) {
  stageExtensions();
  const output = path.join(root, 'dist');
  mkdirSync(output, { recursive: true });
  for (const [browser, name] of Object.entries(browserNames)) {
    writeFileSync(path.join(output, 'ThiccPackets-' + version + '-' + name + '.zip'), zipSync(extensionFiles(browser)));
  }
}

module.exports = { extensionFiles, stageExtensions };
