'use strict';

if (typeof importScripts === 'function') importScripts('capture-settings.js');
const browserAPI = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;

const HOST = 'app.thiccpackets.desktop';
const defaults = globalThis.thiccPacketsCaptureDefaults;
const checking = new Set();
const changedDuringCheck = new Set();
const attempted = new Set();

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
  if (!item || item.state !== 'in_progress' || item.paused || item.incognito || item.byExtensionId ||
      item.danger !== 'safe' || !Number.isSafeInteger(item.totalBytes) || item.totalBytes < 64 * 1024) return null;
  try {
    const url = directLink(item.finalUrl || item.url);
    const initial = directLink(item.url);
    const sites = tokens(settings.excluded);
    if (excluded(url.hostname, sites) || excluded(initial.hostname, sites)) return null;
    const name = item.filename?.split(/[\\/]/).at(-1) || url.pathname.split('/').at(-1);
    const matching = tokens(settings.types).some(extension => name.toLowerCase().endsWith('.' + extension));
    if (!matching) return null;
    return { type: 'capture', url: url.href, name, bytes: item.totalBytes, mime: item.mime || '' };
  } catch {
    return null;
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
browserAPI.permissions.onAdded.addListener(added => {
  if (added.permissions?.includes('downloads')) listenForDownloads();
});
