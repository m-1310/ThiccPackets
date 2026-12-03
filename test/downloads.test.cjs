'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createHash, randomInt } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { DownloadManager, downloadURL, safeFilename } = require('../src/downloads.cjs');
const { acceptBrowserRequest } = require('../src/browser-bridge.cjs');
const { scheduleOpen } = require('../src/preferences.cjs');
const { Bandwidth } = require('../src/bandwidth.cjs');
const { rateBytes, normalizeLimit, formatRate, SpeedMeter } = require('../src/rates.js');

async function until(read, failure = 'condition timed out') {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await wait(20);
  }
  throw new Error(failure);
}

async function fixture(t, handler) {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'thiccpackets-test-'));
  const configuration = { directory: path.join(temp, 'files'), database: path.join(temp, 'jobs.json'), concurrency: 1 };
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const engines = [];
  t.after(async () => {
    for (const engine of engines) await engine.shutdown();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  });
  return {
    directory: configuration.directory,
    base: 'http://127.0.0.1:' + server.address().port,
    database: configuration.database,
    manager: (overrides = {}) => {
      const engine = new DownloadManager({ ...configuration, ...overrides });
      engines.push(engine);
      return engine;
    }
  };
}

function streamResponse(request, response, body, etag, allowRange = true) {
  const offset = allowRange && request.headers['if-range'] === etag
    ? Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0) : 0;
  response.writeHead(offset ? 206 : 200, {
    'Content-Length': body.length - offset,
    'Content-Disposition': "attachment; filename*=UTF-8''test%20file.bin",
    ...(offset ? { 'Content-Range': 'bytes ' + offset + '-' + (body.length - 1) + '/' + body.length } : {}),
    ETag: etag
  });
  let cursor = offset;
  const timer = setInterval(() => {
    const end = Math.min(cursor + 16384, body.length);
    response.write(body.subarray(cursor, end));
    cursor = end;
    if (cursor === body.length) response.end();
  }, 15);
  response.once('close', () => clearInterval(timer));
}

test('the Drive mailbox controls a browser download and verifies its completed file', async t => {
  const setup = await fixture(t, (_, response) => response.end());
  const manager = setup.manager({ fetcher() { assert.fail('Drive must not be fetched a second time.'); } });
  const digitsOnly = path.join(tmpdir(), 'thiccpackets-bridge-' + randomInt(1e11, 1e12));
  await fs.mkdir(digitsOnly);
  t.after(() => fs.rm(digitsOnly, { recursive: true, force: true }));
  const payload = Buffer.alloc(90000, 44);
  const file = path.join(digitsOnly, 'drive.zip');
  const request = { type: 'drive', url: 'https://drive.usercontent.google.com', id: 'a'.repeat(64),
    name: 'drive.zip', bytes: payload.length };
  await fs.writeFile(path.join(digitsOnly, 'request.json'), JSON.stringify({ deadline: Date.now() + 10000, request }));
  let presentation;
  await acceptBrowserRequest(digitsOnly, manager, (...args) => { presentation = args; });
  const [id, reveal] = presentation;
  assert.equal(reveal, true);
  assert.equal(manager.jobs[0].url, null);
  let sequence = 0;
  async function progress(state, values) {
    const staged = path.join(digitsOnly, 'next.json');
    await fs.writeFile(staged, JSON.stringify({ sequence: ++sequence,
      update: { type: 'progress', state, received: 40000, canResume: true, ...values } }));
    await fs.rename(staged, path.join(digitsOnly, 'status.json'));
  }
  await progress('in_progress');
  await until(() => manager.jobs[0].received === 40000);
  const pause = manager.action(id, 'pause');
  const command = await until(() => fs.readFile(path.join(digitsOnly, 'command.json'), 'utf8').then(JSON.parse, () => null));
  assert.equal(command.action, 'pause');
  await progress('in_progress', { paused: true, ack: command.serial });
  await pause;
  assert.equal(manager.jobs[0].status, 'paused');
  const resume = manager.action(id, 'resume');
  const resumed = await until(async () => {
    const next = await fs.readFile(path.join(digitsOnly, 'command.json'), 'utf8').then(JSON.parse, () => null);
    return next?.action === 'resume' ? next : null;
  });
  await progress('in_progress', { received: 50000, ack: resumed.serial });
  await resume;
  await fs.writeFile(file, payload);
  await progress('complete', { file, bytes: payload.length, received: payload.length, canResume: false });
  const completed = await until(() => manager.jobs[0].status === 'completed' && manager.jobs[0]);
  assert.equal(completed.output, file);
  assert.deepEqual(await fs.readFile(completed.output), payload);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(digitsOnly, 'reply.json'), 'utf8')), { ok: true });
  assert.doesNotMatch(await fs.readFile(setup.database, 'utf8'), /https:\/\/drive/);
});

test('resume survives relaunch, validates ranges and avoids overwriting files', async t => {
  const body = Buffer.from(Array.from({ length: 650000 }, (_, index) => index % 239));
  const requests = [];
  const setup = await fixture(t, (request, response) => {
    requests.push(request.headers);
    streamResponse(request, response, body, '"release-1"');
  });
  const first = setup.manager();
  const id = first.add(setup.base + '/get');
  await until(() => first.jobs[0].received >= 65536);
  await first.action(id, 'pause');
  await first.shutdown();
  await fs.writeFile(path.join(setup.directory, 'test file.bin'), 'existing file');
  const second = setup.manager();
  assert.equal(second.jobs[0].status, 'paused');
  const savedBytes = second.jobs[0].received;
  assert(savedBytes >= 32768 && savedBytes < body.length);
  await second.action(id, 'resume');
  await until(() => second.jobs[0].status === 'completed', JSON.stringify(second.jobs));
  assert.equal(requests[1].range, 'bytes=' + savedBytes + '-');
  assert.equal(requests[1]['if-range'], '"release-1"');
  assert.equal(second.jobs[0].name, 'test file (1).bin');
  assert.deepEqual(await fs.readFile(second.jobs[0].output), body);
  assert.equal(await fs.readFile(path.join(setup.directory, 'test file.bin'), 'utf8'), 'existing file');
});

test('a server that ignores a resume range preserves bytes until an explicit restart', async t => {
  const first = Buffer.alloc(360000, 65);
  const second = Buffer.alloc(330000, 66);
  let attempts = 0;
  const setup = await fixture(t, (request, response) => {
    const repeat = ++attempts > 1;
    streamResponse(request, response, repeat ? second : first, repeat ? '"v2"' : '"v1"', false);
  });
  const engine = setup.manager();
  const id = engine.add(setup.base + '/changed');
  const job = engine.jobs[0];
  await until(async () => (await fs.stat(job.part).catch(() => ({ size: 0 }))).size >= 32768);
  await engine.action(id, 'pause');
  await until(() => !engine.running.has(id));
  const saved = await fs.readFile(job.part);
  await engine.action(id, 'resume');
  await until(() => job.status === 'failed' && !engine.running.has(id));
  assert.equal(job.resumeBlocked, true);
  assert.match(job.error, /website declined/);
  assert.equal(engine.describeJob(job).resumeSupport, 'unsupported');
  assert.deepEqual(await fs.readFile(job.part), saved);
  await engine.action(id, 'restart');
  await until(() => job.status === 'completed');
  assert.deepEqual(await fs.readFile(job.output), second);
});

test('resume without server validators needs an expected checksum and never truncates partial bytes', async t => {
  const body = Buffer.alloc(410000, 151);
  const requests = [];
  const setup = await fixture(t, (request, response) => {
    requests.push(request.headers);
    const offset = Number(/^bytes=(\d+)-$/.exec(request.headers.range || '')?.[1] || 0);
    response.writeHead(offset ? 206 : 200, {
      'Content-Length': body.length - offset,
      ...(offset ? { 'Content-Range': 'bytes ' + offset + '-' + (body.length - 1) + '/' + body.length } : {})
    });
    let cursor = offset;
    const timer = setInterval(() => {
      const end = Math.min(cursor + 16384, body.length);
      response.write(body.subarray(cursor, end));
      cursor = end;
      if (cursor === body.length) response.end();
    }, 15);
    response.once('close', () => clearInterval(timer));
  });
  const engine = setup.manager();
  const id = engine.add(setup.base + '/video');
  const job = engine.jobs[0];
  await until(async () => (await fs.stat(job.part).catch(() => ({ size: 0 }))).size >= 32768);
  await engine.action(id, 'pause');
  await until(() => !engine.running.has(id));
  const saved = await fs.readFile(job.part);
  assert.equal(engine.describeJob(job).resumeSupport, 'unverifiable');
  await engine.action(id, 'resume');
  await until(() => job.status === 'failed' && !engine.running.has(id));
  assert.equal(job.resumeBlocked, true);
  assert.equal(requests.length, 1);
  assert.deepEqual(await fs.readFile(job.part), saved);
  const checksum = createHash('sha256').update(body).digest('hex');
  await engine.action(id, 'checksum', checksum);
  await engine.action(id, 'resume');
  await until(() => job.status === 'completed');
  assert.equal(requests[1].range, 'bytes=' + saved.length + '-');
  assert.equal(requests[1]['if-range'], undefined);
  assert.equal(job.verifiedSha256, checksum);
  assert.deepEqual(await fs.readFile(job.output), body);
});

test('the queue honours its concurrency cap and cancels a queued item without starting it', async t => {
  const requests = [];
  const body = Buffer.alloc(400000, 42);
  const setup = await fixture(t, (request, response) => {
    requests.push(request.url);
    streamResponse(request, response, body, '"current"');
  });
  const engine = setup.manager();
  const first = engine.add(setup.base + '/first');
  const cancelled = engine.add(setup.base + '/cancel');
  const last = engine.add(setup.base + '/last');
  assert.equal(engine.jobs.find(job => job.id === last).status, 'queued');
  await engine.action(cancelled, 'cancel');
  await until(() => [first, last].every(id => engine.jobs.find(job => job.id === id).status === 'completed'));
  assert.deepEqual(requests, ['/first', '/last']);
  assert.equal(engine.jobs.find(job => job.id === cancelled).status, 'cancelled');
});

test('rejects unusable schemes and sanitizes names consistently across platforms', () => {
  assert.throws(() => downloadURL('file:///private'));
  assert.throws(() => downloadURL('https://user:password@example.test/file.zip'));
  assert.equal(downloadURL('https://example.test/file.zip#fragment').href, 'https://example.test/file.zip');
  assert.equal(safeFilename('COM1.zip'), '_COM1.zip');
  assert.equal(safeFilename('../foo\\bar'), '_foo_bar');
});

test('automatic display switches from kilobits to megabits and keeps manual units', () => {
  assert.equal(formatRate(1500000), '1.5 MB/s');
  assert.equal(formatRate(125, 'auto-bits'), '1 Kbps');
  assert.equal(formatRate(125000, 'auto-bits'), '1 Mbps');
  assert.equal(formatRate(1024, 'KiB/s'), '1 KiB/s');
});

function rangedFile(request, response, body, { invalid = false, onRange = () => {} } = {}) {
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range ? Number(range[2]) : body.length - 1;
  const etag = '"stable-split"';
  response.writeHead(range ? 206 : 200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    'Content-Disposition': 'attachment; filename=archive.zip',
    ETag: etag,
    ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + (body.length + (invalid ? 1 : 0)) } : {})
  });
  if (range) onRange(start, end, response, request.headers['if-range']);
  let offset = start;
  const timer = setInterval(() => {
    const stop = Math.min(end + 1, offset + 65536);
    response.write(body.subarray(offset, stop));
    offset = stop;
    if (offset > end) response.end();
  }, 8);
  response.once('close', () => clearInterval(timer));
}

test('splits a download across connections and resumes saved ranges after restart', async t => {
  const body = Buffer.from(Array.from({ length: 5 * 1024 * 1024 + 137 }, (_, i) => (Math.floor(i / 16384) * 19 + i) % 239));
  const ranges = [];
  let active = 0;
  let peak = 0;
  const setup = await fixture(t, (request, response) => rangedFile(request, response, body, {
    onRange(start, end, reply, tag) {
      ranges.push({ start, end, tag });
      if (start === end) return;
      active++;
      peak = Math.max(active, peak);
      const settled = () => {
        active--;
        reply.off('finish', settled);
        reply.off('close', settled);
      };
      reply.once('finish', settled);
      reply.once('close', settled);
    }
  }));
  const engine = setup.manager();
  engine.configure({ ...engine.settings, connections: 3, sortFolders: true });
  const id = engine.add(setup.base + '/download?token=original');
  await until(() => engine.jobs[0].received >= 450000 && engine.jobs[0].segments);
  await engine.action(id, 'pause');
  await engine.shutdown();
  await until(() => active === 0, 'the paused connections did not close');
  const saved = engine.jobs[0].segments.map(part => ({ ...part }));
  const requestCount = ranges.length;
  const restarted = setup.manager();
  assert.equal(restarted.jobs[0].category, 'archives');
  assert.equal(restarted.jobs[0].status, 'paused');
  const check = await restarted.prepareReplacement(id, setup.base + '/download?token=refreshed');
  assert.equal(check.mode, 'resume');
  restarted.applyReplacement(id, check.token, check.mode);
  await restarted.action(id, 'resume');
  await until(() => restarted.jobs[0].status === 'completed');
  assert.equal(peak, 3);
  assert(ranges.slice(requestCount).some(step => saved.some(part => part.received > 0 && step.start === part.start + part.received)));
  assert(ranges.filter(range => range.end > range.start).every(range => range.tag === '"stable-split"'));
  assert.equal(restarted.jobs[0].output, path.join(setup.directory, 'Archives', 'archive.zip'));
  assert.deepEqual(await fs.readFile(restarted.jobs[0].output), body);
  assert.equal((await fs.readdir(setup.directory)).filter(name => name.endsWith('.part') || /\.part\.\d+$/.test(name)).length, 0);
});

test('falls back to a full transfer when the server misreports ranges', async t => {
  const body = Buffer.alloc(5 * 1024 * 1024, 173);
  let fullRequests = 0;
  let rangeRequests = 0;
  const setup = await fixture(t, (request, response) => {
    if (!request.headers.range) fullRequests++;
    rangedFile(request, response, body, { invalid: true, onRange: () => rangeRequests++ });
  });
  const engine = setup.manager();
  engine.add(setup.base + '/bad-range');
  await until(() => engine.jobs[0].status === 'completed');
  assert(rangeRequests > 0);
  assert.equal(fullRequests, 2);
  assert.equal(engine.jobs[0].segmentCount, 1);
  assert.deepEqual(await fs.readFile(engine.jobs[0].output), body);
});

test('enforces an aggregate speed limit across simultaneous downloads', async t => {
  const body = Buffer.alloc(64 * 1024, 128);
  const setup = await fixture(t, (request, response) => {
    response.writeHead(200, { 'Content-Length': body.length });
    response.end(body);
  });
  const engine = setup.manager();
  engine.configure({ ...engine.settings, maxActive: 2, speedKiB: 48 });
  const started = performance.now();
  engine.addBatch([setup.base + '/a', setup.base + '/b']);
  await until(() => engine.jobs.every(job => job.status === 'completed'));
  assert(performance.now() - started >= 2350);
});

test('the speed limiter keeps earned credit after a delayed timer wakeup', async () => {
  const limiter = new Bandwidth();
  limiter.set(8192);
  const controller = new AbortController();
  let completed = false;
  const transfer = limiter.take(128 * 1024, controller.signal).then(() => { completed = true; });
  try {
    limiter.last -= 70;
    limiter.drain();
    await new Promise(resolve => setImmediate(resolve));
    assert(completed, 'A delayed wakeup should release multiple accumulated quanta.');
  } finally {
    controller.abort();
    await transfer.catch(() => {});
  }
});

test('queue controls and retry delay preserve jobs and downloaded bytes', async t => {
  let attempts = 0;
  const body = Buffer.alloc(260000, 141);
  const setup = await fixture(t, (request, response) => {
    if (++attempts === 1) {
      response.writeHead(503).end();
      return;
    }
    streamResponse(request, response, body, '"retry-file"');
  });
  const engine = setup.manager();
  engine.queue(false);
  const id = engine.add(setup.base + '/retry', { later: true });
  assert.equal(engine.jobs[0].status, 'paused');
  assert.equal(attempts, 0);
  engine.queue(true);
  await until(() => engine.jobs[0].retryAt > Date.now());
  await until(() => engine.jobs[0].status === 'completed');
  assert.deepEqual(await fs.readFile(engine.jobs.find(job => job.id === id).output), body);
  assert.equal(attempts, 2);
});

test('an overnight queue window continues into the following day', () => {
  const monday = new Date(2026, 10, 30, 21, 59);
  const window = { enabled: true, start: '22:00', end: '06:00', days: [monday.getDay()] };
  assert.equal(scheduleOpen(window, monday), false);
  assert.equal(scheduleOpen(window, new Date(2026, 10, 30, 22, 0)), true);
  assert.equal(scheduleOpen(window, new Date(2026, 11, 1, 5, 59)), true);
  assert.equal(scheduleOpen(window, new Date(2026, 11, 1, 6, 0)), false);
  assert.equal(scheduleOpen(window, new Date(2026, 11, 1, 23, 0)), false);
});

test('named queues enforce independent limits and schedules', async t => {
  const order = [];
  const body = Buffer.alloc(460000, 84);
  const setup = await fixture(t, (request, response) => {
    order.push(request.url);
    streamResponse(request, response, body, '"named-queue"');
  });
  const engine = setup.manager();
  const schedule = engine.settings.schedule;
  engine.configure({
    ...engine.settings, maxActive: 3,
    queues: [
      { id: 'serial', label: 'Serial', maxActive: 1, schedule },
      { id: 'scheduled', label: 'Scheduled', maxActive: 1,
        schedule: { ...schedule, enabled: true, days: [(new Date().getDay() + 3) % 7] } }
    ]
  });
  const [a, b] = engine.addBatch([setup.base + '/serial-a', setup.base + '/serial-b'], { queue: 'serial' });
  const waiting = engine.add(setup.base + '/scheduled', { queue: 'scheduled' });
  const main = engine.add(setup.base + '/main');
  const get = id => engine.jobs.find(job => job.id === id);
  assert.equal(get(a).status, 'downloading');
  assert.equal(get(b).status, 'queued');
  assert.equal(get(waiting).status, 'queued');
  assert.equal(get(main).status, 'downloading');
  await until(() => [a, b, main].every(id => get(id).status === 'completed'));
  assert(!order.includes('/scheduled'));
  engine.queue(false);
  engine.configure({ ...engine.settings, queues: [engine.settings.queues[0]] });
  assert.equal(get(waiting).queueId, 'main');
  engine.queue(true);
  await until(() => get(waiting).status === 'completed');
});

test('speed units distinguish decimal bytes, binary bytes and network bits', () => {
  const at = (value, unit) => rateBytes(normalizeLimit({ value, unit, enabled: true }));
  assert.equal(at(1, 'MB/s'), 1_000_000);
  assert.equal(at(8, 'Mbps'), 1_000_000);
  assert.equal(at(8, 'Kbps'), 1000);
  assert.equal(at(1, 'KiB/s'), 1024);
  assert.equal(rateBytes(normalizeLimit({ value: 2.5, unit: 'MB/s', enabled: false })), 0);
  const meter = new SpeedMeter(0, 0);
  assert.equal(meter.measure(500000, 500), 1_000_000);
  assert.equal(meter.measure(500000, 1000), 500000);
  assert.equal(meter.measure(500000, 3100), 0);
});

test('an unverified replacement leaves the old partial file and link intact', async t => {
  let current = '"old-content"';
  const body = Buffer.alloc(580000, 44);
  const setup = await fixture(t, (request, response) => {
    streamResponse(request, response, body, current, false);
  });
  const engine = setup.manager();
  const original = setup.base + '/same-name.zip?token=old';
  const replacement = setup.base + '/same-name.zip?token=new';
  const id = engine.add(original);
  await until(() => engine.jobs[0].received > 65536);
  await engine.action(id, 'pause');
  const job = engine.jobs[0];
  await until(() => !engine.running.has(id));
  const saved = await fs.readFile(job.part);
  current = '"other-content"';
  await assert.rejects(engine.action(id, 'url', replacement), /Check the replacement/);
  const check = await engine.prepareReplacement(id, replacement);
  assert.equal(check.mode, 'new');
  assert.throws(() => engine.applyReplacement(id, check.token, 'resume'), /Confirm/);
  const copy = engine.applyReplacement(id, check.token, 'new');
  assert.notEqual(copy, id);
  assert.equal(engine.jobs.find(item => item.id === copy).status, 'paused');
  assert.equal(job.url, original);
  assert.deepEqual(await fs.readFile(job.part), saved);
});

test('a replacement that changes again retains the original range data', async t => {
  const body = Buffer.alloc(5 * 1024 * 1024, 41);
  let invalid = false;
  const setup = await fixture(t, (request, response) => rangedFile(request, response, body, { invalid }));
  const engine = setup.manager();
  const id = engine.add(setup.base + '/verify?old');
  await until(async () => {
    const job = engine.jobs[0];
    if (!job.segments) return false;
    try {
      return (await fs.stat(job.part + '.0')).size > 0;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }, 'the first segment was not written');
  await engine.action(id, 'pause');
  await until(() => !engine.running.has(id));
  const job = engine.jobs[0];
  const saved = await fs.readFile(job.part + '.0');
  const check = await engine.prepareReplacement(id, setup.base + '/verify?new');
  assert.equal(check.mode, 'resume');
  engine.applyReplacement(id, check.token, check.mode);
  invalid = true;
  await engine.action(id, 'resume');
  await until(() => job.status === 'failed');
  assert.match(job.error, /partial file was kept/);
  assert.deepEqual(await fs.readFile(job.part + '.0'), saved);
});

test('checksums are enforced before the final file is published', async t => {
  const body = Buffer.from('integrity fixture');
  const hash = createHash('sha256').update(body).digest('hex');
  const setup = await fixture(t, (request, response) => {
    response.writeHead(200, { 'Content-Length': body.length });
    response.end(body);
  });
  const engine = setup.manager();
  const wrong = engine.add(setup.base + '/wrong', { expectedSha256: '0'.repeat(64) });
  await until(() => engine.jobs.find(job => job.id === wrong).status === 'failed');
  const failed = engine.jobs.find(job => job.id === wrong);
  assert.equal(failed.verifiedSha256, hash);
  assert.equal(failed.output, null);
  await engine.action(wrong, 'checksum', hash);
  await engine.action(wrong, 'resume');
  await until(() => failed.status === 'completed');
  assert.equal(failed.verifiedSha256, hash);
  assert.deepEqual(await fs.readFile(failed.output), body);
  const final = failed.output;
  engine.clearCompleted();
  assert.equal(engine.jobs.length, 0);
  assert.deepEqual(await fs.readFile(final), body);
});

test('settings persist and protected link storage excludes plaintext sources', async t => {
  const setup = await fixture(t, (request, response) => response.end('fixture'));
  const protector = {
    encrypt: value => Buffer.from(value).toString('base64'),
    decrypt: value => Buffer.from(value, 'base64').toString()
  };
  const initial = setup.manager({ protector });
  const secret = setup.base + '/files?token=private-signed-marker';
  const id = initial.add(secret, { later: true });
  initial.configure({ speedLimit: { enabled: true, value: 1.25, unit: 'MB/s' }, appearance: 'light' });
  const occupied = path.join(setup.directory, 'ordinary-file');
  await fs.writeFile(occupied, 'file');
  assert.throws(() => initial.setDirectory(occupied), /unavailable/);
  await initial.shutdown();
  const database = await fs.readFile(setup.database, 'utf8');
  assert(!database.includes('private-signed-marker'));
  const restored = setup.manager({ protector });
  assert.equal(restored.jobs[0].id, id);
  assert.equal(restored.jobs[0].url, secret);
  assert.equal(rateBytes(restored.settings.speedLimit), 1_250_000);
  assert.equal(restored.settings.appearance, 'light');
});

test('the shared budget rotates among files before granting another request to a many-segment file', async () => {
  const limiter = new Bandwidth();
  limiter.setBytes(1);
  const order = [];
  const signal = new AbortController().signal;
  const work = ['multi', 'multi', 'multi', 'single'].map(group => limiter.take(1, signal, group).then(() => order.push(group)));
  limiter.last -= 10000;
  limiter.drain();
  await Promise.all(work);
  assert.deepEqual(order, ['multi', 'single', 'multi', 'multi']);
});

test('per-file limits can be disabled during a transfer', async t => {
  const payload = Buffer.alloc(512 * 1024, 10);
  const setup = await fixture(t, (request, response) => {
    response.writeHead(200, { 'Content-Length': payload.length });
    response.end(payload);
  });
  const engine = setup.manager();
  const id = engine.add(setup.base + '/live-rate.bin', { later: true });
  await engine.action(id, 'speed', { enabled: true, value: 64, unit: 'KiB/s' });
  await engine.action(id, 'resume');
  const job = engine.jobs[0];
  await until(() => job.received > 0);
  assert(job.received < payload.length / 2);
  await engine.action(id, 'speed', { enabled: false, value: 64, unit: 'KiB/s' });
  await until(() => job.status === 'completed');
  assert.deepEqual(await fs.readFile(job.output), payload);
});

test('an idle connection times out and produces a diagnosable failure', async t => {
  const setup = await fixture(t, (request, response) => {
    response.writeHead(200, { 'Content-Length': 100 });
    response.flushHeaders();
  });
  const engine = setup.manager();
  engine.configure({ retries: 0, idleTimeout: 1000 });
  engine.add(setup.base + '/idle');
  await until(() => engine.jobs[0].status === 'failed');
  assert.match(engine.jobs[0].error, /waiting for more data/);
});
