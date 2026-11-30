'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
let failures = 0;
for (const section of ['src', 'extension', 'scripts', 'test']) {
  for (const entry of fs.readdirSync(path.join(root, section), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.(?:cjs|js|json)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (file.endsWith('.json')) {
      try { JSON.parse(fs.readFileSync(file, 'utf8')); } catch { console.error('Invalid JSON:', file); failures++; }
    } else if (spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' }).status !== 0) failures++;
    if (/^[\t ]+$/m.test(fs.readFileSync(file, 'utf8'))) {
      console.error('Whitespace-only line:', file);
      failures++;
    }
  }
}
if (failures) process.exitCode = 1;
else console.log('JavaScript syntax and JSON checks passed.');
