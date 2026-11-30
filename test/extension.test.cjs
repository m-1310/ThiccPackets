'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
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
    if (browser === 'firefox') {
      assert.equal(manifest.browser_specific_settings.gecko.id, 'thiccpackets@thiccpackets.app');
      assert(extensions[manifest.background.scripts[0]]);
      assert(!manifest.key);
    } else {
      assert(manifest.key);
      assert(extensions[manifest.background.service_worker]);
    }
  }
});
