'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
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
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
    response.end(payload);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-gpu'], { stdio: 'ignore' });
  const exited = once(child, 'exit');
  let ws;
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
    assert.equal(initial.settings.speedUnit, 'auto-bits');
    assert(path.isAbsolute(standard));
    if (process.platform === 'darwin') assert.equal(standard, path.join(os.homedir(), 'Downloads'));
    const directory = path.join(root, 'files');
    await evaluate('window.thiccpackets.configure({notifications:false},' + JSON.stringify(directory) + ')');
    const url = 'http://127.0.0.1:' + server.address().port + '/test.bin?token=private-smoke-marker';
    const id = await evaluate('window.thiccpackets.add(' + JSON.stringify(url) + ',' + JSON.stringify({ expectedSha256: sha256 }) + ')');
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
  }
}

smoke().catch(error => { console.error(error.message); process.exitCode = 1; });
