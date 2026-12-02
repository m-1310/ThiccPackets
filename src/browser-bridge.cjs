'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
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

async function acceptBrowserRequest(input, manager, reveal) {
  let folder;
  try { folder = await validateFolder(input); } catch { return; }
  if (!folder) return;
  let reply;
  let presentation;
  try {
    const source = path.join(folder, 'request.json');
    const info = await fs.lstat(source);
    if (!info.isFile() || info.size > sizeLimit || info.nlink !== 1) return;
    const { deadline, request } = JSON.parse(await fs.readFile(source, 'utf8'));
    const remaining = deadline - Date.now();
    if (!Number.isSafeInteger(deadline) || remaining <= 0 || remaining > 15000) return;
    if (request.type === 'ping') {
      reply = { ok: true };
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
    if (presentation) reveal(...presentation);
  } catch {}
}

module.exports = { requestPath, acceptBrowserRequest };
