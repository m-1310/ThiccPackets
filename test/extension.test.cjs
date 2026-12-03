'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createContext, runInContext } = require('node:vm');
const { webcrypto } = require('node:crypto');
const { extensionFiles } = require('../scripts/build-extension.cjs');

test('all browser variants include the required scripts and matching native permissions', () => {
  for (const browser of ['chrome', 'edge', 'firefox']) {
    const extensions = extensionFiles(browser);
    const manifest = JSON.parse(extensions['manifest.json']);
    assert.equal(manifest.manifest_version, 3);
    assert(manifest.permissions.includes('nativeMessaging'));
    assert(manifest.optional_permissions.includes('downloads'));
    assert(!manifest.host_permissions);
    assert(extensions[manifest.action.default_popup]);
    const desktopIcon = readFileSync(path.join(__dirname, '../src/icon.png'));
    assert.deepEqual(extensions[manifest.icons[256]], desktopIcon);
    assert.deepEqual(extensions[manifest.action.default_icon], desktopIcon);
    if (browser === 'firefox') {
      assert.equal(manifest.browser_specific_settings.gecko.id, 'thiccpackets@thiccpackets.app');
      assert.deepEqual(manifest.background.scripts, ['capture-settings.js', 'background.js']);
      assert(manifest.background.scripts.every(script => extensions[script]));
      assert(!manifest.key);
    } else {
      assert(manifest.key);
      assert(extensions[manifest.background.service_worker]);
    }
  }
});

test('automatic capture retries when the download gains metadata during the first check', async () => {
  const variants = extensionFiles('chrome');
  let started;
  let resolveFirstSearch;
  const searching = new Promise(resolve => { started = resolve; });
  const firstSearch = new Promise(resolve => { resolveFirstSearch = resolve; });
  const changes = [];
  const item = { id: 7, state: 'in_progress', danger: 'safe', totalBytes: 90000,
    filename: 'example.msi', url: 'https://example.test/example.msi' };
  let searches = 0;
  const event = { addListener() {}, hasListener: () => false };
  const browser = {
    runtime: { id: 'fixture', onInstalled: event, onMessage: event,
      async sendNativeMessage(host, message) {
        changes.push(message.type + ':' + message.name);
        return { ok: true };
      } },
    contextMenus: { onClicked: event },
    permissions: { onAdded: event },
    storage: { local: { async get() { return { settings: { capture: true } }; } } },
    downloads: { onCreated: event, onChanged: event,
      async search() {
        if (++searches === 1) {
          started();
          await firstSearch;
          return [{ ...item, totalBytes: -1 }];
        }
        return [item];
      },
      async pause() { item.paused = true; changes.push('pause'); },
      async cancel() { changes.push('cancel'); },
      async resume() { changes.push('resume'); }
    }
  };
  const worker = createContext({ browser, URL, console });
  for (const name of ['capture-settings.js', 'background.js']) runInContext(variants[name].toString(), worker);
  const initial = runInContext('automaticCapture(7)', worker);
  await searching;
  await runInContext('automaticCapture(7)', worker);
  resolveFirstSearch();
  await initial;
  assert.deepEqual(changes, ['pause', 'capture:example.msi', 'cancel']);
});

test('Drive uses the original browser transfer and never sends its signed URL', async () => {
  const variants = extensionFiles('chrome');
  const item = { id: 18, state: 'in_progress', danger: 'safe', totalBytes: 90000, bytesReceived: 40000,
    filename: 'drive.zip', url: 'https://drive.usercontent.google.com/download?token=fixture-private' };
  const events = [];
  const event = { addListener() {}, hasListener: () => false };
  let receive;
  let disconnected;
  const finished = new Promise(resolve => { disconnected = resolve; });
  const port = {
    onMessage: { addListener(listener) { receive = listener; } },
    onDisconnect: event,
    postMessage(message) {
      events.push(message);
      if (message.type === 'progress' && !item.paused) return receive({ ok: true, action: 'pause', serial: '1' });
      receive({ ok: true });
    },
    disconnect: disconnected
  };
  const browser = {
    runtime: { id: 'fixture', onInstalled: event, onMessage: event, connectNative() { return port; } },
    contextMenus: { onClicked: event }, permissions: { onAdded: event },
    storage: { local: { async get() { return { settings: { capture: true } }; } } },
    downloads: { onCreated: event, onChanged: event,
      async search(query) { return query.state ? [] : [{ ...item }]; },
      async pause() {
        item.paused = true;
        item.state = 'complete';
        item.fileSize = 90000;
        item.bytesReceived = 90000;
      },
      async cancel() { assert.fail('Must keep the original Drive request.'); }
    }
  };
  const worker = createContext({ browser, URL, console, crypto: webcrypto, TextEncoder, Uint8Array, clearTimeout,
    setTimeout: (callback, delay) => setTimeout(callback, delay >= 14000 ? delay : 0) });
  for (const name of ['capture-settings.js', 'background.js']) runInContext(variants[name].toString(), worker);
  await runInContext('automaticCapture(18)', worker);
  await finished;
  assert.deepEqual(events.map(message => message.type), ['drive', 'progress', 'progress']);
  assert.equal(events[0].url, 'https://drive.usercontent.google.com');
  assert.match(events[0].id, /^[\da-f]{64}$/);
  assert.equal(events[1].received, 40000);
  assert.equal(events[2].state, 'complete');
  assert.equal(events[2].ack, '1');
});
