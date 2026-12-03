'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { DriveClient, driveFileURL } = require('../src/drive.cjs');
const { DownloadManager } = require('../src/downloads.cjs');

const clientID = '123-fixture.apps.googleusercontent.com';
const fileID = 'stored-drive-zip';
const scope = 'https://www.googleapis.com/auth/drive.file';
const payload = Buffer.alloc(5 * 1024 ** 2, 'verified Drive bytes');
const sha256 = createHash('sha256').update(payload).digest('hex');
const protector = {
  encrypt: value => Buffer.from(value).toString('base64'),
  decrypt: value => Buffer.from(value, 'base64').toString()
};

async function fixture(t, { ranged = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thiccpackets-drive-test-'));
  const vault = path.join(root, 'auth');
  const database = path.join(root, 'transfers.json');
  const directory = path.join(root, 'files');
  const ranges = [];
  const engines = [];
  let changed = false;
  let refreshes = 0;
  let challenge;
  let leakRedirect = false;
  const makeClient = () => new DriveClient({ vault, protector,
    async openBrowser(address) {
      const url = new URL(address);
      assert.equal(url.origin, 'https://accounts.google.com');
      assert.equal(url.searchParams.get('scope'), scope);
      assert.equal(url.searchParams.get('trigger_onepick'), 'true');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      challenge = url.searchParams.get('code_challenge');
      const callback = new URL(url.searchParams.get('redirect_uri'));
      assert.equal(callback.hostname, '127.0.0.1');
      callback.searchParams.set('code', 'local-auth-code');
      callback.searchParams.set('picked_file_ids', fileID + ',workspace-doc,' + fileID);
      callback.searchParams.set('state', 'incorrect');
      assert.equal((await fetch(callback)).status, 404);
      callback.searchParams.set('state', url.searchParams.get('state'));
      assert.match(await (await fetch(callback)).text(), /File selection received/);
    },
    async fetcher(input, options) {
      const url = new URL(input);
      options.signal?.throwIfAborted();
      if (url.origin === 'https://oauth2.googleapis.com') {
        assert.equal(options.redirect, 'error');
        assert.equal(options.body.get('client_id'), clientID);
        assert.equal(options.body.get('client_secret'), 'fixture-secret');
        const type = options.body.get('grant_type');
        if (type === 'authorization_code') {
          assert.equal(options.body.get('code'), 'local-auth-code');
          assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge);
        } else {
          assert.equal(type, 'refresh_token');
          assert.equal(options.body.get('refresh_token'), 'fixture-refresh');
          refreshes++;
        }
        return Response.json({ access_token: type === 'authorization_code' ? 'initial' : 'refreshed',
          refresh_token: 'fixture-refresh', token_type: 'Bearer', expires_in: 3600, scope });
      }
      assert.equal(url.origin, 'https://www.googleapis.com');
      assert.equal(options.redirect, 'manual');
      assert.match(options.headers.get('Authorization'), /^Bearer (initial|refreshed)$/);
      const id = url.pathname.split('/').at(-1);
      if (!url.searchParams.has('alt')) {
        if (id === 'workspace-doc') return Response.json({ id, name: 'Doc', mimeType: 'application/vnd.google-apps.document' });
        return Response.json({ id, name: 'drive.zip', size: String(payload.length), mimeType: 'application/zip',
          version: changed ? '8' : '7', headRevisionId: changed ? 'new' : 'original',
          sha256Checksum: sha256, capabilities: { canDownload: true } });
      }
      if (leakRedirect) return new Response(null, { status: 302, headers: { Location: 'https://untrusted.invalid/data' } });
      const range = options.headers.get('Range');
      if (range && ranged) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        const start = Number(match[1]);
        const end = match[2] ? Number(match[2]) : payload.length - 1;
        ranges.push([start, end]);
        return new Response(payload.subarray(start, end + 1), { status: 206, headers: {
          'Content-Type': 'application/zip', 'Content-Length': end - start + 1,
          'Content-Range': 'bytes ' + start + '-' + end + '/' + payload.length
        } });
      }
      return new Response(payload, { headers: { 'Content-Type': 'application/zip', 'Content-Length': payload.length } });
    } });
  const manager = drive => {
    const engine = new DownloadManager({ database, directory, protector, drive });
    engines.push(engine);
    return engine;
  };
  t.after(async () => {
    for (const engine of engines) await engine.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  });
  const first = makeClient();
  first.configure({ installed: { client_id: clientID, client_secret: 'fixture-secret' } });
  return { first, ranges, manager, makeClient, vault, database, refreshes: () => refreshes,
    change: () => { changed = true; }, redirect: () => { leakRedirect = true; } };
}

async function finished(engine, id) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const job = engine.jobs.find(item => item.id === id);
    if (['completed', 'failed'].includes(job?.status)) return job;
    await wait(25);
  }
  throw new Error('Timed out waiting for a direct Drive transfer.');
}

test('Desktop Picker authorizes selected files and the download engine splits and throttles Drive bytes', async t => {
  const setup = await fixture(t);
  const { files, skipped } = await setup.first.choose();
  assert.equal(skipped, 1);
  assert.equal(files.length, 1);
  const drive = setup.makeClient();
  const engine = setup.manager(drive);
  engine.configure({ connections: 3, speedLimit: { enabled: true, value: 2, unit: 'MB/s' } });
  const id = engine.addDriveFile(files[0]);
  const start = performance.now();
  const job = await finished(engine, id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.name, 'drive.zip');
  assert.equal(job.verifiedSha256, sha256);
  assert(job.segmentCount > 1);
  assert.deepEqual(setup.ranges[0], [0, 0]);
  assert(setup.ranges.some(([offset]) => offset > 0));
  assert(performance.now() - start > 1900, 'Global speed limit must cover all Drive connections.');
  assert.equal(setup.refreshes(), 1);
  assert.doesNotMatch(await fs.readFile(setup.vault, 'utf8'), /fixture-refresh|fixture-secret/);
  assert.doesNotMatch(await fs.readFile(setup.database, 'utf8'), /stored-drive-zip|fixture-refresh/);
});

test('Drive applies a per-file cap on one stream and rejects changed files or unexpected redirects', async t => {
  const setup = await fixture(t, { ranged: false });
  const { files: [file] } = await setup.first.choose();
  const engine = setup.manager(setup.first);
  const id = engine.addDriveFile(file, { later: true });
  await engine.action(id, 'speed', { enabled: true, value: 2, unit: 'MB/s' });
  const start = performance.now();
  await engine.action(id, 'resume');
  const job = await finished(engine, id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.segmentCount, 1);
  assert.equal(job.verifiedSha256, sha256);
  assert(performance.now() - start > 1900, 'The per-file cap must apply to Drive.');
  assert.deepEqual(setup.ranges, []);
  setup.redirect();
  await assert.rejects(setup.first.download(file, {}, true), /unexpected download redirect/);
  setup.change();
  await assert.rejects(setup.first.verify(file, new AbortController().signal, false), /file changed/);
  assert.throws(() => driveFileURL('../unsafe'), /invalid file ID/);
});
