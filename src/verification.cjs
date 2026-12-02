'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');

function sha256Value(input) {
  const value = String(input ?? '').trim().toLowerCase();
  if (!value) return null;
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Enter a 64-digit SHA-256 checksum.');
  return value;
}

function responseHash(response) {
  const headers = response.headers;
  const source = headers.get('repr-digest') ||
    (response.status === 200 ? headers.get('digest') || headers.get('content-digest') : '');
  const match = /(?:^|,\s*)sha-256\s*=\s*:?([a-z0-9+/]{43}=):?(?=\s*(?:,|$))/i.exec(source || '');
  if (match) return Buffer.from(match[1], 'base64').toString('hex');
  const custom = headers.get('x-checksum-sha256');
  return /^[0-9a-f]{64}$/i.test(custom || '') ? custom.toLowerCase() : null;
}

async function fileHash(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

function describeResource(response, name, total, resumable = false) {
  const etag = response.headers.get('etag');
  const encoding = response.headers.get('content-encoding');
  const ranges = (response.headers.get('accept-ranges') || '').toLowerCase().split(',').map(value => value.trim());
  return {
    name, total, resumable, identity: !encoding || encoding.toLowerCase() === 'identity',
    rangeSupport: resumable ? 'verified' : ranges.includes('bytes') ? 'advertised'
      : ranges.includes('none') ? 'unsupported' : 'unknown',
    mime: response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || null,
    disposition: response.headers.get('content-disposition')?.slice(0, 1024) || null,
    etag: /^"[^"]*"$/.test(etag ?? '') ? etag : null,
    lastModified: response.headers.get('last-modified') || null,
    sha256: !encoding || encoding.toLowerCase() === 'identity' ? responseHash(response) : null
  };
}

function compatibleResource(original, candidate, originalURL, finalURL) {
  if (original.total === null || original.total !== candidate.total || !candidate.identity || !candidate.resumable) return false;
  if (original.sha256 && candidate.sha256 && original.sha256 !== candidate.sha256) return false;
  if (original.mime && candidate.mime && original.mime !== candidate.mime) return false;
  if (!candidate.etag) return false;
  if (original.sha256 && original.sha256 === candidate.sha256) return true;
  if (!originalURL || !finalURL) return false;
  const before = new URL(originalURL);
  const after = new URL(finalURL);
  return Boolean(original.etag && original.etag === candidate.etag &&
    before.origin === after.origin && before.pathname === after.pathname);
}

function retryableError(message) {
  const error = new Error(message);
  error.retryable = true;
  return error;
}

async function openResponse(fetcher, url, init, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(retryableError('The server timed out sending response headers.')), timeout);
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
  try {
    return await fetcher(url, { ...init, signal });
  } finally {
    clearTimeout(timer);
  }
}

async function* responseChunks(body, timeout) {
  if (!body) return;
  const reader = body.getReader();
  try {
    for (;;) {
      let timer;
      const idle = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(retryableError('The download timed out waiting for more data.')), timeout);
      });
      let result;
      try {
        result = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (result.done) return;
      yield result.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

module.exports = { sha256Value, fileHash, describeResource, compatibleResource, openResponse, responseChunks };
