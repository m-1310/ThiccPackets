'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function main() {
  const directory = path.resolve(process.argv[2] || 'release');
  const entries = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:exe|dmg|zip)$/.test(entry.name) && /^ThiccPackets-/.test(entry.name))
    .map(entry => entry.name).sort();
  if (!entries.length) throw new Error('No release files found.');
  const lines = [];
  for (const file of entries) {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(path.join(directory, file))) hash.update(chunk);
    lines.push(hash.digest('hex') + '  ' + file);
  }
  fs.writeFileSync(path.join(directory, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
  console.log('Wrote SHA-256 checksums for ' + lines.length + ' release files.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
