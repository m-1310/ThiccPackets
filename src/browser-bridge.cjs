'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { downloadURL } = require('./downloads.cjs');

const flag = '--thiccpackets-request=';
const sizeLimit = 128 * 1024;

function requestPath(argv) {
  const value = argv.find(argument => argument.startsWith(flag))?.slice(flag.length);
  if (!value || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  return Buffer.from(value, 'base64url').toString('utf8');
}

async function validateFolder(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) return null;
  const name = path.basename(input);
  if (!/^thiccpackets-bridge-\d+$/.test(name)) return null;
  const temp = await fs.realpath(os.tmpdir());
  const folder = await fs.realpath(input);
  if (path.relative(temp, folder) !== name || !(await fs.lstat(input)).isDirectory()) return null;
  return folder;
}

async function inspectDownload(manager, input, timeout) {
  const url = downloadURL(input.url);
  const method = { redirect: 'follow', signal: AbortSignal.timeout(timeout) };
  const headers = { 'Accept-Encoding': 'identity', Range: 'bytes=0-0' };
  const response = await manager.fetcher(url.href, { ...method, headers });
  try {
    if (![200, 206].includes(response.status)) throw new Error('Chrome kept the download because the link could not be replayed.');
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
    const original = String(input.mime || '').split(';')[0].trim().toLowerCase();
    const attachment = /^\s*attachment\b/i.test(response.headers.get('content-disposition') || '');
    if (['text/html', 'application/xhtml+xml', 'application/json'].includes(mime) ||
        (!attachment && (!mime || (original && original !== mime && mime !== 'application/octet-stream')))) {
      throw new Error('Chrome kept the download because the server returned a different file type.');
    }
    const range = /^bytes 0-0\/(\d+)$/i.exec(response.headers.get('content-range') || '');
    const length = Number(response.status === 206 ? range?.[1] : response.headers.get('content-length'));
    if (!Number.isSafeInteger(length) || length !== input.bytes) {
      throw new Error('Chrome kept the download because the file size could not be confirmed.');
    }
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

class DriveSession {
  constructor(folder, manager, request) {
    this.folder = folder;
    this.manager = manager;
    this.key = request.id;
    this.total = request.bytes;
    this.sequence = 0;
    this.seen = performance.now();
  }

  start(id) {
    this.id = id;
    this.poll();
  }

  async poll() {
    if (this.closed) return;
    try {
      const file = path.join(this.folder, 'status.json');
      const info = await fs.lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 16384) throw new Error('Invalid browser status.');
      const { sequence, update } = JSON.parse(await fs.readFile(file, 'utf8'));
      if (this.closed) return;
      if (Number.isSafeInteger(sequence) && sequence > this.sequence && update?.type === 'progress') {
        this.sequence = sequence;
        this.seen = performance.now();
        if (this.pending && this.pending.serial === update.ack) {
          const { resolve, reject } = this.pending;
          this.pending = null;
          if (update.failed) reject(new Error('Chrome could not apply this action.'));
          else resolve();
        }
        if (this.manager.updateBrowserDownload(this.id, update)) {
          await fs.writeFile(path.join(this.folder, 'done'), '', { flag: 'wx', mode: 0o600 }).catch(() => {});
          this.close();
          return;
        }
      }
    } catch (error) {
      if (!['ENOENT', 'EBUSY'].includes(error.code)) {
        this.close();
        return;
      }
    }
    if (this.pending?.deadline < performance.now()) {
      this.pending.reject(new Error('Chrome did not confirm the action. Check its Downloads page.'));
      this.pending = null;
    }
    if (performance.now() - this.seen > 6000) this.close();
    if (!this.closed) this.timer = setTimeout(() => this.poll(), 500).unref();
  }

  async command(action) {
    if (this.closed || this.pending) throw new Error('Wait for Chrome to finish the current action.');
    const serial = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending = { serial, resolve, reject, deadline: performance.now() + 5000 };
      const staged = path.join(this.folder, serial + '.tmp');
      fs.writeFile(staged, JSON.stringify({ ok: true, action, serial }), { flag: 'wx', mode: 0o600 })
        .then(() => fs.rename(staged, path.join(this.folder, 'command.json')))
        .catch(() => {
          fs.rm(staged, { force: true }).catch(() => {});
          if (this.pending?.serial === serial) this.pending = null;
          reject(new Error('Chrome is no longer connected to this transfer.'));
        });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.pending?.reject(new Error('Chrome closed this transfer.'));
    if (this.id) this.manager.detachBrowserDownload(this.id, this);
    return fs.writeFile(path.join(this.folder, 'closed'), '', { flag: 'wx', mode: 0o600 }).catch(() => {});
  }
}

async function acceptBrowserRequest(input, manager, reveal) {
  let folder;
  try { folder = await validateFolder(input); } catch { return; }
  if (!folder) return;
  let reply;
  let presentation;
  let session;
  try {
    const source = path.join(folder, 'request.json');
    const info = await fs.lstat(source);
    if (!info.isFile() || info.size > sizeLimit || info.nlink !== 1) return;
    const { deadline, request } = JSON.parse(await fs.readFile(source, 'utf8'));
    const remaining = deadline - Date.now();
    if (!Number.isSafeInteger(deadline) || remaining <= 0 || remaining > 15000) return;
    if (request.type === 'ping') {
      reply = { ok: true };
    } else if (request.type === 'drive') {
      const url = downloadURL(request.url);
      if (url.protocol !== 'https:' || !['drive.google.com', 'drive.usercontent.google.com'].includes(url.host) ||
          !/^[\da-f]{64}$/.test(request.id) || typeof request.name !== 'string' || !request.name || request.name.length > 500 ||
          !Number.isSafeInteger(request.bytes) || request.bytes < 64 * 1024) throw new Error('Invalid Google Drive download.');
      session = new DriveSession(folder, manager, request);
      const id = manager.attachBrowserDownload(request, session);
      if (!id) throw new Error('ThiccPackets already tracks this Chrome download.');
      session.id = id;
      reply = { ok: true };
      presentation = [id, true];
    } else if (request.type === 'capture') {
      if (!Number.isSafeInteger(request.bytes) || request.bytes < 64 * 1024) throw new Error('The browser kept this download.');
      await inspectDownload(manager, request, Math.min(5500, remaining - 50));
      if (Date.now() >= deadline) return;
      const id = manager.add(request.url, { hint: request.name, later: false });
      if (!id) throw new Error('The download already exists in ThiccPackets.');
      reply = { ok: true, count: 1 };
      presentation = [id, true];
    } else if (request.type === 'queue') {
      const ids = manager.addBatch(request.urls, { later: request.later === true });
      if (!ids.length) throw new Error('All submitted links already exist in ThiccPackets.');
      reply = { ok: true, count: ids.length };
      presentation = [request.later ? null : ids[0]];
    } else {
      throw new Error('This Chrome request is unsupported.');
    }
  } catch (error) {
    reply = { ok: false, error: error.message };
  }
  const staged = path.join(folder, 'reply.tmp');
  try {
    await fs.writeFile(staged, JSON.stringify(reply), { mode: 0o600, flag: 'wx' });
    await fs.rename(staged, path.join(folder, 'reply.json'));
    if (reply.ok && session) session.start(session.id);
    if (presentation) reveal(...presentation);
  } catch { session?.close(); }
}

module.exports = { requestPath, acceptBrowserRequest };
