'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync, writeFileSync, renameSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');

const scope = 'https://www.googleapis.com/auth/drive.file';
const authEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const driveEndpoint = 'https://www.googleapis.com/drive/v3/files/';
const minSplitSize = 4 * 1024 ** 2;
const validID = /^[A-Za-z0-9_-]{1,160}$/;

function driveFileURL(id) {
  if (typeof id !== 'string' || !validID.test(id)) throw new Error('Google Drive returned an invalid file ID.');
  return driveEndpoint + id + '?alt=media&supportsAllDrives=true';
}

function clientConfiguration(input) {
  const { client_id: id, client_secret: secret } = input?.installed || {};
  if (typeof id !== 'string' || id.length > 200 || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(id) ||
      (secret !== undefined && (typeof secret !== 'string' || !/^[\w-]{1,250}$/.test(secret)))) {
    throw new Error('Choose the JSON for a Google OAuth Desktop App client.');
  }
  return { id, secret };
}

function sameDriveFile(file, current) {
  return file.id === current.id && file.size === current.size &&
    (file.revision ? file.revision === current.revision : file.version === current.version) &&
    file.sha256 === current.sha256;
}

function pickerPage(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer' });
  res.end('<!doctype html><title>ThiccPackets</title><h1>ThiccPackets</h1><p>' + message + '</p>');
}

async function pickFiles(client, openBrowser, signal) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const expiry = AbortSignal.timeout(300000);
  const alive = signal ? AbortSignal.any([expiry, signal]) : expiry;
  const server = createServer();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: alive });
    const host = '127.0.0.1:' + server.address().port;
    const redirect = 'http://' + host + '/drive/callback';
    const result = new Promise((resolve, reject) => {
      alive.addEventListener('abort', () => reject(new Error('Google Drive authorization timed out or closed.')), { once: true });
      server.on('request', (req, res) => {
        const callback = new URL('http://' + host + (req.url?.startsWith('/') ? req.url : '/'));
        if (req.method !== 'GET' || req.headers.host !== host || callback.pathname !== '/drive/callback' ||
            callback.searchParams.get('state') !== state) {
          pickerPage(res, 404, 'This request does not match the active Google Drive connection.');
          return;
        }
        if (callback.searchParams.has('error')) {
          res.once('finish', () => resolve(null));
          pickerPage(res, 200, 'Google Drive selection was canceled. Return to ThiccPackets.');
          return;
        }
        const code = callback.searchParams.get('code');
        const ids = [...new Set((callback.searchParams.get('picked_file_ids') || '').split(',').filter(Boolean))];
        if (!code || code.length > 2048 || !ids.length || ids.length > 100 || !ids.every(id => validID.test(id))) {
          res.once('finish', () => reject(new Error('Google Drive did not return a valid file selection.')));
          pickerPage(res, 400, 'Google did not return a valid file selection. Return to ThiccPackets.');
          return;
        }
        res.once('finish', () => resolve({ code, ids, redirect, verifier }));
        pickerPage(res, 200, 'File selection received. Return to ThiccPackets.');
      });
    });
    const url = new URL(authEndpoint);
    url.search = new URLSearchParams({ client_id: client.id, redirect_uri: redirect, scope,
      response_type: 'code', access_type: 'offline', prompt: 'consent', trigger_onepick: 'true',
      allow_multiple: 'true', code_challenge_method: 'S256', code_challenge: challenge, state });
    const [selection] = await Promise.all([result, openBrowser(url.href)]);
    return selection;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

class DriveClient {
  constructor({ vault, protector, openBrowser, fetcher = fetch }) {
    this.vault = vault;
    this.protector = protector;
    this.openBrowser = openBrowser;
    this.fetcher = fetcher;
    this.active = new Map();
    this.grants = {};
    try {
      const saved = JSON.parse(protector.decrypt(readFileSync(vault, 'utf8')));
      this.client = saved.client;
      this.grants = saved.grants;
    } catch {}
    this.shutdown = new AbortController();
  }

  configure(input) {
    const client = clientConfiguration(input);
    this.save(client);
    this.client = client;
  }

  save(client = this.client) {
    const encrypted = this.protector.encrypt(JSON.stringify({ client, grants: this.grants }));
    if (!encrypted) throw new Error('Enable your operating system’s protected storage to connect Google Drive.');
    const temp = this.vault + '.tmp';
    writeFileSync(temp, encrypted, { mode: 0o600 });
    renameSync(temp, this.vault);
  }

  async exchange(client, fields) {
    const body = new URLSearchParams({ client_id: client.id, ...fields });
    if (client.secret) body.set('client_secret', client.secret);
    const response = await this.fetcher(tokenEndpoint, { method: 'POST', body, redirect: 'error',
      signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(15000)]) });
    const token = await response.json().catch(() => null);
    if (!response.ok || typeof token?.access_token !== 'string' || !token.access_token ||
        typeof token.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer' ||
        !Number.isFinite(Number(token.expires_in)) || Number(token.expires_in) <= 0 ||
        (token.scope && token.scope !== scope)) throw new Error('Google Drive authorization expired or was declined. Choose the file again.');
    return token;
  }

  useToken(entry, token) {
    entry.token = token.access_token;
    entry.expires = Date.now() + Math.max(1, Number(token.expires_in) - 30) * 1000;
  }

  async choose() {
    if (!this.client) throw new Error('Import a Google OAuth Desktop App client to connect Drive.');
    if (this.choosing) throw new Error('Finish the open Google Drive selection first.');
    this.choosing = true;
    try {
      const client = this.client;
      const selection = await pickFiles(client, this.openBrowser, this.shutdown.signal);
      if (!selection) return { files: [], skipped: 0 };
      const { code, ids, redirect, verifier } = selection;
      const token = await this.exchange(client, { code, redirect_uri: redirect, code_verifier: verifier, grant_type: 'authorization_code' });
      const grant = randomUUID();
      const entry = { client };
      this.useToken(entry, token);
      this.active.set(grant, entry);
      const files = [];
      let skipped = 0;
      try {
        for (const id of ids) {
          const file = await this.metadata(id, grant, this.shutdown.signal);
          if (file) files.push(file);
          else skipped++;
        }
        if (files.length && typeof token.refresh_token === 'string') {
          this.grants[grant] = { client, refresh: token.refresh_token };
          try { this.save(); } catch (error) { delete this.grants[grant]; throw error; }
        }
        return { files, skipped };
      } finally {
        if (!files.length) this.active.delete(grant);
      }
    } finally {
      this.choosing = false;
    }
  }

  async token(grant, expired) {
    let entry = this.active.get(grant);
    if (entry?.token && entry.token !== expired && entry.expires > Date.now()) return entry.token;
    const saved = this.grants[grant];
    if (!saved) throw new Error('Google Drive access is unavailable. Choose the same file again to reconnect.');
    if (!entry) {
      entry = {};
      this.active.set(grant, entry);
    }
    entry.pending ??= this.exchange(saved.client, { refresh_token: saved.refresh, grant_type: 'refresh_token' })
      .then(token => {
        this.useToken(entry, token);
        return entry.token;
      }).finally(() => { entry.pending = null; });
    return entry.pending;
  }

  async request(url, grant, init) {
    let token = await this.token(grant);
    for (let attempt = 0; ; attempt++) {
      const headers = new Headers(init.headers);
      headers.set('Authorization', 'Bearer ' + token);
      let response = await this.fetcher(url, { ...init, headers, redirect: 'manual' });
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel().catch(() => {});
        token = await this.token(grant, token);
        continue;
      }
      for (let hop = 0; hop < 3 && [301, 302, 303, 307, 308].includes(response.status); hop++) {
        const target = new URL(response.headers.get('location') || '/', response.url || url);
        await response.body?.cancel().catch(() => {});
        if (target.protocol !== 'https:' || target.port || target.username || target.password ||
            !target.hostname.endsWith('.googleusercontent.com')) throw new Error('Google Drive returned an unexpected download redirect.');
        headers.delete('Authorization');
        response = await this.fetcher(target.href, { ...init, headers, redirect: 'manual' });
      }
      return response;
    }
  }

  async metadata(id, grant, signal) {
    const url = new URL(driveFileURL(id));
    url.searchParams.delete('alt');
    url.searchParams.set('fields', 'id,name,size,mimeType,version,headRevisionId,sha256Checksum,capabilities(canDownload)');
    const response = await this.request(url.href, grant, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = new Error('Google Drive could not read the selected file (HTTP ' + response.status + ').');
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    const details = await response.json();
    const { name, mimeType, version, headRevisionId: revision } = details;
    const size = Number(details.size);
    if (details.id !== id || details.capabilities?.canDownload !== true ||
        typeof name !== 'string' || !name || typeof mimeType !== 'string' || mimeType.startsWith('application/vnd.google-apps.') ||
        typeof details.size !== 'string' || !Number.isSafeInteger(size) || size < 0 ||
        typeof version !== 'string' || !/^\d+$/.test(version)) return null;
    const sha256 = /^[\da-f]{64}$/i.test(details.sha256Checksum || '') ? details.sha256Checksum.toLowerCase() : null;
    return { id, grant, name, size, mimeType, version, revision: typeof revision === 'string' ? revision : null, sha256 };
  }

  async verify(file, signal, probe) {
    const fresh = await this.metadata(file.id, file.grant, signal);
    if (!fresh || !sameDriveFile(file, fresh)) throw new Error('The Drive file changed or can no longer be downloaded. Saved bytes were kept.');
    if (!probe || file.size < minSplitSize) return null;
    const response = await this.request(driveFileURL(file.id), file.grant, {
      headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
    });
    try {
      return response.status === 206 && response.headers.get('content-range') === 'bytes 0-0/' + file.size &&
        (!response.headers.has('content-encoding') || response.headers.get('content-encoding') === 'identity');
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  async download(file, init, rangeSupported) {
    const url = driveFileURL(file.id);
    const response = await this.request(url, file.grant, init);
    const headers = new Headers(response.headers);
    if (response.status === 200 || response.status === 206) {
      const mime = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      const size = headers.get('content-length');
      const encoding = headers.get('content-encoding')?.toLowerCase();
      if ((encoding && encoding !== 'identity') ||
          (mime && mime !== file.mimeType.toLowerCase() && mime !== 'application/octet-stream') ||
          (response.status === 200 && size !== null && Number(size) !== file.size)) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Google Drive sent different file metadata. Saved bytes were kept.');
      }
      if (rangeSupported !== null && rangeSupported !== undefined) headers.set('Accept-Ranges', rangeSupported ? 'bytes' : 'none');
      if (response.status === 200) headers.set('Content-Length', String(file.size));
      if (file.sha256) headers.set('X-Checksum-Sha256', file.sha256);
    }
    return { status: response.status, headers, body: response.body, url };
  }
}

module.exports = { DriveClient, driveFileURL, sameDriveFile, clientConfiguration };
