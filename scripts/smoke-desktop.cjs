'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomInt } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');

async function poll(check, label) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const found = await check();
    if (found) return found;
    await wait(200);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function target(profile) {
  return poll(async () => {
    try {
      const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      return pages.find(page => page.type === 'page' && page.url.endsWith('/index.html'));
    } catch { return null; }
  }, 'the desktop window');
}

async function smoke() {
  const executable = path.resolve(process.argv[2]);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thiccpackets-smoke-'));
  const profile = path.join(root, 'profile');
  await fs.mkdir(profile);
  const payload = Buffer.from('ThiccPackets desktop smoke test\n');
  const capturePayload = Buffer.alloc(96 * 1024, 71);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const server = http.createServer((request, response) => {
    if (request.url === '/browser.bin') {
      if (request.headers.range === 'bytes=0-0') {
        response.writeHead(206, { 'Content-Length': 1, 'Content-Type': 'application/octet-stream',
          'Content-Range': 'bytes 0-0/' + capturePayload.length });
        response.end(capturePayload.subarray(0, 1));
        return;
      }
      response.writeHead(200, { 'Content-Length': capturePayload.length, 'Content-Type': 'application/octet-stream' });
      response.flushHeaders();
      setTimeout(() => response.end(capturePayload), 750);
      return;
    }
    response.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
    setTimeout(() => response.end(payload), 750);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-gpu'], { stdio: 'ignore' });
  const exited = once(child, 'exit');
  let ws;
  let mailbox;
  let driveMailbox;
  try {
    ws = new WebSocket((await target(profile)).webSocketDebuggerUrl);
    await once(ws, 'open');
    let sequence = 0;
    function request(method, params) {
      const messageId = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          ws.removeEventListener('message', onMessage);
          reject(new Error(method + ' timed out'));
        }, 12000).unref();
        function onMessage(event) {
          const reply = JSON.parse(event.data);
          if (reply.id !== messageId) return;
          clearTimeout(timer);
          ws.removeEventListener('message', onMessage);
          if (reply.error || reply.result?.exceptionDetails) reject(new Error(method + ' failed'));
          else resolve(reply.result);
        }
        ws.addEventListener('message', onMessage);
        ws.send(JSON.stringify({ id: messageId, method, params }));
      });
    }
    const evaluate = async expression => (await request('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true
    })).result.value;
    await poll(() => evaluate('Boolean(window.thiccpackets && document.querySelector("#speed"))'), 'the desktop preload API');
    const standard = await evaluate('window.thiccpackets.defaultDirectory()');
    const initial = await evaluate('window.thiccpackets.list()');
    assert.equal(initial.directory, standard);
    assert.equal(initial.settings.speedUnit, 'MB/s');
    assert(path.isAbsolute(standard));
    assert(await evaluate('document.querySelector("#add").click(); document.querySelector("#add-dialog").open && ' +
      'typeof window.thiccpackets.chooseDrive === "function" && document.querySelector("#add-drive").textContent.includes("Google Drive")'));
    await evaluate('document.querySelector("#add-dialog .close").click()');
    if (process.platform === 'darwin') assert.equal(standard, path.join(os.homedir(), 'Downloads'));
    const directory = path.join(root, 'files');
    await evaluate('window.thiccpackets.configure({notifications:false},' + JSON.stringify(directory) + ')');
    const url = 'http://127.0.0.1:' + server.address().port + '/test.bin?token=private-smoke-marker';
    const id = await evaluate('window.thiccpackets.add(' + JSON.stringify(url) + ',' + JSON.stringify({ expectedSha256: sha256 }) + ')');
    await poll(() => evaluate('document.querySelector("#details-dialog").open && document.querySelector("#detail-progress") !== null'),
      'the download progress window');
    await evaluate('document.querySelector("#details-dialog .close").click()');
    const complete = await poll(async () => {
      const state = await evaluate('window.thiccpackets.list()');
      const job = state.jobs.find(job => job.id === id);
      if (job?.status === 'failed') throw new Error('Desktop transfer failed.');
      return job?.status === 'completed' ? job : null;
    }, 'a completed and verified download');
    assert.equal(complete.verifiedSha256, sha256);
    assert.deepEqual(await fs.readFile(complete.output), payload);
    await poll(() => evaluate('document.querySelector("#finished-dialog").open && document.querySelector("#finished-files").textContent.includes("test.bin")'),
      'the saved-file dialog');
    await evaluate('document.querySelector("#finished-dialog .close").click()');
    mailbox = path.join(os.tmpdir(), 'thiccpackets-bridge-' + randomInt(100000000, 999999999));
    await fs.mkdir(mailbox);
    await fs.writeFile(path.join(mailbox, 'request.json'), JSON.stringify({
      deadline: Date.now() + 12500,
      request: { type: 'capture', url: 'http://127.0.0.1:' + server.address().port + '/browser.bin',
        name: 'browser.bin', mime: 'application/octet-stream', bytes: capturePayload.length }
    }), { flag: 'wx', mode: 0o600 });
    const relay = spawn(executable, ['--user-data-dir=' + profile,
      '--thiccpackets-request=' + Buffer.from(mailbox).toString('base64url')], { stdio: 'ignore' });
    const relayExited = once(relay, 'exit');
    await poll(() => evaluate('document.querySelector("#details-dialog").open && document.querySelector("#detail-name").textContent === "browser.bin"'),
      'the browser capture progress window');
    await poll(() => evaluate('document.querySelector("#detail-resume-support").textContent.includes("Resume unavailable")'),
      'the website resume availability message');
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(mailbox, 'reply.json'), 'utf8')), { ok: true, count: 1 });
    await evaluate('document.querySelector("#details-dialog .close").click()');
    await poll(() => evaluate('document.querySelector("#finished-dialog").open && document.querySelector("#finished-files").textContent.includes("browser.bin")'),
      'the browser capture completion window');
    await evaluate('document.querySelector("#finished-dialog .close").click()');
    assert.deepEqual(await fs.readFile(path.join(directory, 'browser.bin')), capturePayload);
    await relayExited;
    driveMailbox = path.join(os.tmpdir(), 'thiccpackets-bridge-' + randomInt(1e11, 1e12));
    await fs.mkdir(driveMailbox);
    await fs.writeFile(path.join(driveMailbox, 'request.json'), JSON.stringify({
      deadline: Date.now() + 12500,
      request: { type: 'drive', id: 'd'.repeat(64), url: 'https://drive.usercontent.google.com',
        name: 'drive-smoke.zip', bytes: capturePayload.length }
    }), { flag: 'wx', mode: 0o600 });
    const driveRelay = spawn(executable, ['--user-data-dir=' + profile,
      '--thiccpackets-request=' + Buffer.from(driveMailbox).toString('base64url')], { stdio: 'ignore' });
    const driveRelayExited = once(driveRelay, 'exit');
    await poll(() => evaluate('document.querySelector("#details-dialog").open && !document.querySelector("#detail-browser").hidden'),
      'the Drive progress window');
    const driveFile = path.join(root, 'drive-smoke.zip');
    await fs.writeFile(driveFile, capturePayload);
    await fs.writeFile(path.join(driveMailbox, 'next.json'), JSON.stringify({
      sequence: 1, update: { type: 'progress', state: 'complete', canResume: false,
        received: capturePayload.length, bytes: capturePayload.length, file: driveFile }
    }));
    await fs.rename(path.join(driveMailbox, 'next.json'), path.join(driveMailbox, 'status.json'));
    await evaluate('document.querySelector("#details-dialog .close").click()');
    await poll(() => evaluate('document.querySelector("#finished-dialog").open && document.querySelector("#finished-files").textContent.includes("drive-smoke.zip")'),
      'the Drive completion window');
    await evaluate('document.querySelector("#finished-dialog .close").click()');
    const driveJob = await evaluate('window.thiccpackets.list().then(state => state.jobs.find(job => job.browser))');
    assert.equal(driveJob.status, 'completed');
    assert.equal(driveJob.output, driveFile);
    await driveRelayExited;
    assert(await evaluate(`document.querySelector("#settings").click();
      [...document.querySelectorAll(".settings-tabs button")].every(tab => {
        tab.click();
        return !document.querySelector('[data-pane="' + tab.dataset.section + '"]').hidden;
      })`));
    await evaluate('document.querySelector("#settings-dialog .close").click()');
    const database = await fs.readFile(path.join(profile, 'transfers.json'), 'utf8');
    assert(!database.includes('private-smoke-marker'));
    console.log('Packaged desktop, default Downloads, IPC, SHA-256, and protected persistence passed on ' + process.platform + '/' + process.arch + '.');
    if (process.argv[3]) {
      const capture = await request('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(process.argv[3], Buffer.from(capture.data, 'base64'));
    }
    ws.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' }));
  } finally {
    ws?.close();
    await Promise.race([exited, wait(5000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.race([exited, wait(5000)]);
    server.closeAllConnections();
    server.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    if (mailbox) await fs.rm(mailbox, { recursive: true, force: true });
    if (driveMailbox) await fs.rm(driveMailbox, { recursive: true, force: true });
  }
}

smoke().catch(error => { console.error(error.message); process.exitCode = 1; });
