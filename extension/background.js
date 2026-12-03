'use strict';

if (typeof importScripts === 'function') importScripts('capture-settings.js');
const browserAPI = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;

const HOST = 'app.thiccpackets.desktop';
const defaults = globalThis.thiccPacketsCaptureDefaults;
const checking = new Set();
const changedDuringCheck = new Set();
const attempted = new Set();

function isDrive(url) {
  return url.protocol === 'https:' &&
    ['drive.google.com', 'drive.usercontent.google.com'].includes(url.host);
}

browserAPI.runtime.onInstalled.addListener(() => {
  browserAPI.contextMenus.removeAll().then(() => browserAPI.contextMenus.create({
    id: 'send-link', title: 'Send to ThiccPackets', contexts: ['link', 'image', 'audio', 'video']
  }));
});

function directLink(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Enter a valid download URL.'); }
  if (url.href.length > 8000 || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP or HTTPS link without embedded credentials.');
  }
  if (excluded(url.hostname, ['googlevideo.com', 'youtu.be']) ||
      (excluded(url.hostname, ['youtube.com']) && /^\/(?:watch|shorts|live|embed)(?:\/|$)/.test(url.pathname))) {
    throw new Error('Use YouTube’s download options for this video.');
  }
  url.hash = '';
  return url;
}

async function sendNative(message) {
  let reply;
  try {
    reply = await browserAPI.runtime.sendNativeMessage(HOST, message);
  } catch {
    throw new Error('Open ThiccPackets and go to Settings → Browser integration to connect this browser.');
  }
  if (!reply?.ok) throw new Error(reply?.error || 'The desktop app did not accept the request.');
  return reply;
}

async function queueLinks(input, later) {
  if (!Array.isArray(input) || !input.length || input.length > 200) throw new Error('Select 1 to 200 download links.');
  const urls = [...new Set(input.map(url => directLink(url).href))];
  const encoder = new TextEncoder();
  let size = 0;
  let count = 0;
  let chunk = [];
  async function flush() {
    const reply = await sendNative({ type: 'queue', urls: chunk, later });
    count += reply.count || chunk.length;
    chunk = [];
    size = 0;
  }
  try {
    for (const url of urls) {
      const bytes = encoder.encode(JSON.stringify(url)).length + 1;
      if (size + bytes > 105 * 1024) await flush();
      chunk.push(url);
      size += bytes;
    }
    if (chunk.length) await flush();
  } catch (error) {
    if (count) throw new Error(count + ' links sent before an error. ' + error.message);
    throw error;
  }
  return count;
}

async function reportLink(urls, later = false) {
  let result;
  try {
    const count = await queueLinks(urls, later);
    result = { ok: true, message: count === 1 ? 'Sent to ThiccPackets.' : count + ' links sent to ThiccPackets.' };
  } catch (error) {
    result = { ok: false, message: error.message };
  }
  await browserAPI.storage.session.set({ latest: result });
  await browserAPI.action.setBadgeBackgroundColor({ color: result.ok ? '#587127' : '#9b4242' });
  await browserAPI.action.setBadgeText({ text: result.ok ? '✓' : '!' });
  return result;
}

browserAPI.contextMenus.onClicked.addListener(info => {
  const link = info.mediaType ? info.srcUrl || info.linkUrl : info.linkUrl || info.srcUrl;
  if (info.menuItemId === 'send-link' && link) reportLink([link]).catch(console.error);
});

browserAPI.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== browserAPI.runtime.id) return;
  if (message?.type === 'send') {
    reportLink(message.urls || [message.url], message.later === true)
      .then(respond, () => respond({ ok: false, message: 'The browser could not send these links.' }));
  } else if (message?.type === 'ping') {
    sendNative({ type: 'ping' }).then(() => respond({ ok: true, message: 'Desktop connection is ready.' }),
      error => respond({ ok: false, message: error.message }));
  } else {
    return;
  }
  return true;
});

function tokens(input) {
  return String(input).toLowerCase().split(/[\s,;]+/).map(value => value.replace(/^(?:\*\.)|^\./, '')).filter(Boolean);
}

function excluded(host, domains) {
  return domains.some(domain => host === domain || host.endsWith('.' + domain));
}

function captureCandidate(item, settings) {
  if (!item || item.state !== 'in_progress' || item.incognito || item.byExtensionId ||
      item.danger !== 'safe' || !Number.isSafeInteger(item.totalBytes) || item.totalBytes < 64 * 1024) return null;
  try {
    const url = directLink(item.finalUrl || item.url);
    const initial = directLink(item.url);
    const sites = tokens(settings.excluded);
    if (excluded(url.hostname, sites) || excluded(initial.hostname, sites)) return null;
    const name = item.filename?.split(/[\\/]/).at(-1) || url.pathname.split('/').at(-1);
    const matching = tokens(settings.types).some(extension => name.toLowerCase().endsWith('.' + extension));
    if (!matching) return null;
    const type = isDrive(url) && browserAPI.runtime.connectNative ? 'drive' : 'capture';
    if (type !== 'drive' && item.paused) return null;
    return { type, url: url.href, name, bytes: item.totalBytes, mime: item.mime || '' };
  } catch {
    return null;
  }
}

async function followDriveDownload(item, message, onReady) {
  const identity = [item.id, item.startTime, message.url, message.bytes].join('\n');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  message.id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const port = browserAPI.runtime.connectNative(HOST);
  let pending;
  let disconnected = false;
  port.onMessage.addListener(reply => pending?.resolve(reply));
  port.onDisconnect.addListener(() => {
    disconnected = true;
    pending?.reject(new Error(browserAPI.runtime.lastError?.message || 'Desktop connection closed.'));
  });
  async function exchange(payload) {
    if (disconnected) throw new Error('Desktop connection closed.');
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject };
        timer = setTimeout(() => reject(new Error('Desktop connection timed out.')), 14000);
        port.postMessage(payload);
      });
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }
  try {
    if (!(await exchange({ ...message, url: new URL(message.url).origin }))?.ok) return;
    onReady();
    let ack = '';
    let failed = false;
    for (;;) {
      const [current] = await browserAPI.downloads.search({ id: item.id });
      if (!current || current.incognito) return;
      if (!['safe', 'deepScannedSafe'].includes(current.danger)) {
        if (current.state !== 'in_progress') return;
        await new Promise(resolve => setTimeout(resolve, 700));
        continue;
      }
      const state = current.error === 'USER_CANCELED' ? 'cancelled' : current.state;
      const reply = await exchange({ type: 'progress', state,
        file: current.filename || '',
        bytes: current.state === 'complete' ? current.fileSize : 0,
        received: current.bytesReceived, canResume: current.canResume,
        paused: current.paused, ack, failed });
      if (state === 'complete' || state === 'cancelled' || state === 'interrupted' && !current.canResume) {
        // Keep the port alive for the desktop to read the final snapshot.
        await new Promise(resolve => setTimeout(resolve, 5500));
        return;
      }
      let handled = false;
      if (reply?.serial && ['pause', 'resume', 'cancel'].includes(reply.action)) {
        handled = true;
        ack = reply.serial;
        failed = false;
        try { await browserAPI.downloads[reply.action](item.id); }
        catch { failed = true; }
      }
      await new Promise(resolve => setTimeout(resolve, handled ? 50 : 700));
    }
  } finally {
    if (!disconnected) port.disconnect();
  }
}

async function automaticCapture(id) {
  if (!browserAPI.downloads || attempted.has(id)) return;
  if (checking.has(id)) {
    changedDuringCheck.add(id);
    return;
  }
  checking.add(id);
  let paused = false;
  try {
    const { settings } = await browserAPI.storage.local.get('settings');
    if (!settings?.capture) return;
    const [item] = await browserAPI.downloads.search({ id });
    const message = captureCandidate(item, { ...defaults, ...settings });
    if (!message) return;
    attempted.add(id);
    if (attempted.size > 800) attempted.delete(attempted.values().next().value);
    if (message.type === 'drive') {
      let connected = false;
      followDriveDownload(item, message, () => { connected = true; })
        .catch(() => {}).finally(() => { if (!connected) attempted.delete(id); });
      return;
    }
    await browserAPI.downloads.pause(id);
    paused = true;
    await sendNative(message);
    const [current] = await browserAPI.downloads.search({ id });
    if (current?.state === 'in_progress' && current.paused && current.danger === 'safe') {
      await browserAPI.downloads.cancel(id);
      paused = false;
    }
  } catch {
    // Chrome's transfer continues when permission, validation, or the handoff fails.
  } finally {
    if (paused) await browserAPI.downloads.resume(id).catch(() => {});
    checking.delete(id);
    if (changedDuringCheck.delete(id) && !attempted.has(id)) await automaticCapture(id);
  }
}

function onCreated(item) { automaticCapture(item.id).catch(console.error); }
function onChanged(change) {
  if (change.totalBytes || change.filename || change.danger || change.finalUrl) automaticCapture(change.id).catch(console.error);
}
function listenForDownloads() {
  if (!browserAPI.downloads) return;
  if (!browserAPI.downloads.onCreated.hasListener(onCreated)) browserAPI.downloads.onCreated.addListener(onCreated);
  if (!browserAPI.downloads.onChanged.hasListener(onChanged)) browserAPI.downloads.onChanged.addListener(onChanged);
}

listenForDownloads();
if (browserAPI.downloads && browserAPI.runtime.connectNative) {
  browserAPI.downloads.search({ state: 'in_progress' }).then(items => {
    for (const item of items) {
      try {
        if (isDrive(directLink(item.finalUrl || item.url))) onCreated(item);
      } catch {}
    }
  }).catch(() => {});
}
browserAPI.permissions.onAdded.addListener(added => {
  if (added.permissions?.includes('downloads')) listenForDownloads();
});
