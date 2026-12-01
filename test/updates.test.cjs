'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkUpdate } = require('../src/updates.cjs');

const base = 'https://github.com/m-1310/ThiccPackets/releases';
const name = 'ThiccPackets-0.10.0-macOS-arm64.dmg';
const checksum = 'ab'.repeat(32);
const asset = { name, state: 'uploaded', browser_download_url: base + '/download/v0.10.0/' + name,
  digest: 'sha256:' + checksum };
const release = { tag_name: 'v0.10.0', draft: false, prerelease: false, assets: [asset] };
const respond = metadata => async () => ({ ok: true, json: async () => metadata });

test('updates select the exact stable installer for the running architecture', async () => {
  const match = await checkUpdate('0.9.0', 'darwin', 'arm64', respond(release));
  assert.deepEqual(match, { status: 'available', version: '0.10.0', release: base + '/tag/v0.10.0',
    asset: { name, url: asset.browser_download_url, sha256: checksum } });
  assert.deepEqual(await checkUpdate('0.10.0', 'darwin', 'arm64', respond(release)), { status: 'current' });
  assert.equal((await checkUpdate('0.9.0', 'darwin', 'x64', respond(release))).asset, null);
});

test('updates reject prereleases and unverifiable or unrelated installer assets', async () => {
  await assert.rejects(checkUpdate('0.9.0', 'darwin', 'arm64', respond({ ...release, prerelease: true })), /stable/);
  for (const fake of [{ ...asset, digest: '' }, { ...asset, browser_download_url: 'https://example.test/' + name }]) {
    assert.equal((await checkUpdate('0.9.0', 'darwin', 'arm64', respond({ ...release, assets: [fake] }))).asset, null);
  }
  assert.deepEqual(await checkUpdate('0.9.0', 'darwin', 'arm64', async () => ({ status: 404 })), { status: 'no-release' });
});
