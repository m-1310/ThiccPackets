'use strict';

const browserAPI = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;

const $ = selector => document.querySelector(selector);
const form = $('#send-form');
const field = $('#url');
const status = $('#status');
const settings = { capture: false, types: 'zip 7z rar gz xz iso pdf csv mp4 mkv webm mov m4v mp3 m4a flac wav dmg', excluded: '' };
let listing = [];
const choices = new Set();

function show(result) {
  if (!result) return;
  status.textContent = result.message;
  status.dataset.error = String(!result.ok);
}

async function send(urls, button) {
  button.disabled = true;
  try {
    const result = await browserAPI.runtime.sendMessage({ type: 'send', urls, later: $('#send-later').checked });
    show(result);
    return result?.ok;
  } catch {
    show({ ok: false, message: 'Could not send these links. Try reloading the extension.' });
    return false;
  } finally {
    button.disabled = false;
  }
}

browserAPI.storage.session.get('latest').then(({ latest }) => show(latest));
browserAPI.storage.local.get('settings').then(({ settings: saved }) => {
  Object.assign(settings, saved);
  $('#capture').checked = settings.capture;
  $('#types').value = settings.types;
  $('#excluded').value = settings.excluded;
});
browserAPI.action.setBadgeText({ text: '' });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (await send([field.value.trim()], form.querySelector('button'))) field.value = '';
});

function matchingRows() {
  const text = $('#result-filter').value.trim().toLowerCase();
  return listing.filter(item => (item.href + ' ' + item.name).toLowerCase().includes(text));
}

function updateSelection() {
  $('#send-selection').disabled = choices.size === 0;
  $('#send-selection').textContent = choices.size ? 'Send ' + choices.size + ' selected' : 'Send selected';
}

function renderResults() {
  const rows = matchingRows();
  $('#result-count').textContent = rows.length + (rows.length === 1 ? ' link' : ' links');
  $('#result-items').replaceChildren(...rows.map(item => {
    const label = document.createElement('label');
    label.className = 'result-row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = choices.has(item.href);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) choices.add(item.href);
      else choices.delete(item.href);
      updateSelection();
    });
    const name = document.createElement('span');
    name.textContent = (item.media ? 'Media · ' : '') + (item.name || item.href);
    name.title = item.href;
    label.append(checkbox, name);
    return label;
  }));
  updateSelection();
}

function showResults(results) {
  listing = Array.from(new Map(results.map(item => [item.href, item])).values()).slice(0, 200);
  choices.clear();
  $('#result-filter').value = '';
  $('#results').hidden = false;
  renderResults();
}

function collectLinks() {
  const results = [];
  const found = new Set();
  const nodes = document.querySelectorAll('video, audio, video source[src], audio source[src], a[href]');
  for (const node of nodes) {
    const raw = node.href || node.currentSrc || node.src;
    if (!raw) continue;
    try {
      const url = new URL(raw, location.href);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 8000) continue;
      if (/(^|\.)googlevideo\.com$/i.test(url.hostname) || /\.(?:m3u8|mpd)(?:$|\/)/i.test(url.pathname)) continue;
      url.hash = '';
      if (found.has(url.href)) continue;
      const leaf = url.pathname.split('/').filter(Boolean).at(-1);
      const media = node.nodeName !== 'A' || /\.(?:mp[34]|m4[av]|webm|mov|mkv|wav|flac|ogg|opus)$/i.test(leaf);
      const label = node.textContent.trim();
      if (!media && !node.hasAttribute('download') && !/\bdownload\b/i.test(label) &&
          (!/\.[a-z\d]{1,9}$/i.test(leaf) || /\.(?:html?|php|aspx?|jsp)$/i.test(leaf))) continue;
      found.add(url.href);
      results.push({
        href: url.href,
        name: (node.getAttribute('download') || label || leaf || url.hostname).slice(0, 160),
        media
      });
      if (results.length >= 200) break;
    } catch {}
  }
  return results;
}

$('#find-links').addEventListener('click', async () => {
  try {
    const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('Open a webpage first.');
    $('#youtube-help').hidden = true;
    const site = tab.url && new URL(tab.url);
    if (site && /^(?:.+\.)?(?:youtube\.com|youtu\.be)$/i.test(site.hostname)) {
      showResults([]);
      $('#youtube-help').hidden = false;
      return show({ ok: true, message: 'Use YouTube’s download options for this video.' });
    }
    const [scan] = await browserAPI.scripting.executeScript({ target: { tabId: tab.id }, func: collectLinks });
    showResults(scan.result || []);
    show({ ok: true, message: listing.length ? 'Select direct files or media to send.' : 'No direct files or media found on this page.' });
  } catch {
    show({ ok: false, message: 'Open this popup from a webpage to find links.' });
  }
});

function allowDownloads() {
  return browserAPI.permissions.request({ permissions: ['downloads'] });
}

$('#recent-files').addEventListener('click', async () => {
  try {
    if (!await allowDownloads()) throw new Error('Browser downloads access was not granted.');
    const downloads = await browserAPI.downloads.search({ limit: 30, orderBy: ['-startTime'] });
    showResults(downloads.filter(item => !item.incognito && item.danger === 'safe' && /^https?:\/\//i.test(item.finalUrl || item.url))
      .map(item => ({ href: item.finalUrl || item.url, name: item.filename?.split(/[\\/]/).at(-1) || '' })));
    show({ ok: true, message: 'Select links to send a copy to ThiccPackets.' });
  } catch (error) { show({ ok: false, message: error.message }); }
});

$('#select-all').addEventListener('click', () => {
  const rows = matchingRows();
  const select = rows.some(item => !choices.has(item.href));
  rows.forEach(item => select ? choices.add(item.href) : choices.delete(item.href));
  renderResults();
});
$('#result-filter').addEventListener('input', renderResults);
$('#send-selection').addEventListener('click', async event => {
  if (await send([...choices], event.currentTarget)) {
    choices.clear();
    renderResults();
  }
});

$('#settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const capture = $('#capture').checked;
  const types = $('#types').value.trim();
  const excluded = $('#excluded').value.trim();
  try {
    if (capture && !types) throw new Error('Add at least one file extension to capture.');
    if (types.length > 1200 || excluded.length > 2400) throw new Error('The browser settings are too long.');
    if (capture && !await allowDownloads()) throw new Error('Browser downloads access was not granted.');
    await browserAPI.storage.local.set({ settings: { capture, types, excluded } });
    show({ ok: true, message: 'Browser settings saved.' });
  } catch (error) { show({ ok: false, message: error.message }); }
});

$('#test-connection').addEventListener('click', async () => {
  try { show(await browserAPI.runtime.sendMessage({ type: 'ping' })); }
  catch { show({ ok: false, message: 'Could not reach the desktop app.' }); }
});
