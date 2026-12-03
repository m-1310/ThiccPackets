'use strict';

const icons = {
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9H3z"/>',
  file: '<path d="M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9zm0 0v6h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
  resume: '<path d="m8 5 12 7-12 7z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m10 3-.5 2.4-2 .9-2-.9-2 3.4 1.8 1.5v2.4l-1.8 1.5 2 3.4 2.1-.8 1.9.8.5 2.4h4l.5-2.4 2-.8 2.1.8 2-3.4-1.9-1.5v-2.4l1.9-1.5-2-3.4-2.1.9-2-.9L14 3z"/>'
};

const api = window.thiccpackets;
const $ = selector => document.querySelector(selector);
const tbody = $('#jobs');
const addDialog = $('#add-dialog');
const addForm = $('#add-form');
const urlField = $('#download-url');
const batchField = $('#batch-urls');
const settingsDialog = $('#settings-dialog');
const detailsDialog = $('#details-dialog');
const finishedDialog = $('#finished-dialog');
const finishedFiles = $('#finished-files');
const visibleRows = new Map();
const labels = { queued: 'Queued', paused: 'Paused', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
const titles = { all: 'Downloads', active: 'Queue', completed: 'Completed', history: 'History' };
const emptyText = {
  all: ['No downloads yet', 'Add a download link or send one from Chrome.'],
  active: ['No active downloads', 'Queued and paused downloads appear here.'],
  completed: ['No completed downloads', 'Finished downloads appear here.'],
  history: ['History is empty', 'Completed and cancelled transfers appear here.']
};
let state = { jobs: [], directory: '', queues: [] };
let view = 'all';
let noticeTimer;
let detailsId;
let pendingTransfer;
let categorySignature;
let queueSignature;
let queueDrafts;
let editingQueue;
let replacement;
const phases = { assembling: 'Joining segments', verifying: 'Verifying SHA-256' };
const resumeLabels = {
  unsupported: 'Resume unavailable from this website.',
  unverifiable: 'Resume unavailable. This website supplied no file validator or expected checksum.',
  blocked: 'Resume unavailable for the saved bytes.',
  verified: 'Resume supported by this website.',
  advertised: 'This website advertises resume support.',
  unknown: 'Website resume support has not been verified.'
};
const darkMode = matchMedia('(prefers-color-scheme: dark)');

function drawIcon(element, name) {
  element.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + icons[name] + '</svg>';
}

document.querySelectorAll('[data-icon]').forEach(element => drawIcon(element, element.dataset.icon));

function bytes(number) {
  if (!number) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.floor(Math.log(number) / Math.log(1024));
  const exponent = Math.max(0, Math.min(unit, units.length - 1));
  return (number / 1024 ** exponent).toLocaleString(undefined, { maximumFractionDigits: exponent ? 1 : 0 }) + ' ' + units[exponent];
}

function timeRemaining(seconds) {
  const value = Math.ceil(seconds);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value >= 3600) return Math.floor(value / 3600) + 'h ' + Math.floor(value % 3600 / 60) + 'm';
  if (value >= 60) return Math.floor(value / 60) + 'm ' + value % 60 + 's';
  return value + 's';
}

function categoryLabel(id) {
  return state.settings?.categories.find(category => category.id === id)?.label || 'Other';
}

function options(select, first, categories) {
  const selected = select.value;
  select.replaceChildren(...[first, ...categories].filter(Boolean).map(({ id, label }) => new Option(label, id)));
  if (Array.from(select.options).some(option => option.value === selected)) select.value = selected;
}

function create(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function actionButton(job, action, label, icon, subtle = false) {
  const button = create('button', 'icon-button' + (subtle ? ' subtle' : ''));
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label + ' ' + job.name);
  button.dataset.job = job.id;
  button.dataset.action = action;
  drawIcon(button, icon);
  return button;
}

function updateRow(row, job) {
  row.dataset.state = job.status;
  const { name, host, progress, progressText, status, actions, transferred } = row.controls;
  if (name.textContent !== job.name) name.textContent = job.name;
  name.title = job.output || job.directory || job.name;
  const queue = state.queues?.find(item => item.id === job.queueId);
  host.textContent = job.host + ' · ' + categoryLabel(job.category) +
    (job.browser ? ' · Chrome transfer' : queue && queue.id !== 'main' ? ' · ' + queue.label : '');
  const percent = job.status === 'completed' ? 100 : job.total ? Math.min(99, Math.floor(job.received * 100 / job.total)) : 0;
  progress.value = percent;
  progress.setAttribute('aria-label', job.name + ' progress');
  progressText.textContent = job.total !== null ? percent + '%' : bytes(job.received);
  progress.title = job.total === null ? bytes(job.received) : bytes(job.received) + ' of ' + bytes(job.total);
  transferred.textContent = job.total === null ? '' : progress.title;
  const statusText = job.status === 'downloading' ? (phases[job.phase] || (job.retryAt ? 'Retrying' : job.speed ? rates.formatRate(job.speed, state.settings?.speedUnit) : 'Downloading'))
    : job.status === 'failed' && job.resumeBlocked ? 'Resume blocked' : labels[job.status];
  status.firstChild.textContent = statusText;
  status.lastChild.textContent = job.status === 'downloading' && !job.phase && job.speed && job.total
    ? timeRemaining((job.total - job.received) / job.speed) + ' left'
    : job.retryAt ? 'In ' + timeRemaining(Math.max(0, job.retryAt - Date.now()) / 1000)
      : job.status === 'queued' && (state.queuePaused || queue?.paused) ? 'Queue paused'
        : job.status === 'queued' && queue?.open === false ? 'Outside schedule' : '';
  status.title = [job.error || statusText, resumeLabels[job.resumeSupport]].filter(Boolean).join(' ');
  if (['unsupported', 'unverifiable'].includes(job.resumeSupport)) {
    status.lastChild.textContent = [status.lastChild.textContent, 'Resume unavailable'].filter(Boolean).join(' · ');
  }
  const signature = [job.status, job.phase, job.name, job.browserConnected, job.browserCanResume].join(':');
  if (actions.dataset.signature === signature) return;
  const focusedAction = actions.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  actions.dataset.signature = signature;
  const buttons = [];
  if (['downloading', 'queued'].includes(job.status) && job.phase !== 'verifying' && (!job.browser || job.browserConnected)) {
    buttons.push(actionButton(job, 'pause', 'Pause', 'pause'));
  }
  if (['paused', 'failed'].includes(job.status) && (!job.browser || (job.browserConnected && job.browserCanResume))) {
    buttons.push(actionButton(job, 'resume', job.status === 'failed' ? 'Retry' : 'Resume', 'resume'));
  }
  if (job.status === 'completed') buttons.push(actionButton(job, 'reveal', 'Show in folder', 'folder'));
  buttons.push(actionButton(job, 'details', 'Download details', 'more', true));
  actions.replaceChildren(...buttons);
  if (focusedAction) (buttons.find(button => button.dataset.action === focusedAction) || buttons[0]).focus();
}

function newRow(job) {
  const row = create('tr');
  row.dataset.id = job.id;
  const file = create('div', 'file');
  const icon = create('span', 'file-icon');
  drawIcon(icon, 'file');
  const details = create('div', 'file-details');
  const name = create('span', 'filename');
  const host = create('span', 'hostname');
  details.append(name, host);
  file.append(icon, details);
  const progressWrap = create('div', 'progress-wrap');
  const progressText = create('span', 'progress-text');
  const progress = create('progress');
  const transferred = create('small', 'transferred');
  progress.max = 100;
  progressWrap.append(progressText, progress, transferred);
  const status = create('div', 'status');
  status.append(create('span'), create('small'));
  const actions = create('div', 'actions');
  for (const item of [file, progressWrap, status, actions]) row.insertCell().append(item);
  row.controls = { name, host, progress, progressText, status, actions, transferred };
  return row;
}

function render(next = state) {
  state = next;
  applyTheme();
  const categories = state.settings?.categories || [];
  const signature = JSON.stringify(categories.map(({ id, label }) => [id, label]));
  if (signature !== categorySignature) {
    categorySignature = signature;
    options($('#filter-category'), { id: '', label: 'All categories' }, categories);
    options($('#add-category'), { id: '', label: 'Automatic' }, categories);
  }
  const queues = state.queues || [];
  const queueList = JSON.stringify(queues.map(({ id, label }) => [id, label]));
  if (queueList !== queueSignature) {
    queueSignature = queueList;
    $('#filter-queue').hidden = queues.length <= 1;
    $('#add-queue-field').hidden = queues.length <= 1;
    options($('#filter-queue'), { id: '', label: 'All queues' }, queues);
    options($('#add-queue'), null, queues);
  }
  const query = $('#search').value.trim().toLowerCase();
  const filter = $('#filter-category').value;
  const queueFilter = $('#filter-queue').value;
  const selectedQueue = queues.find(queue => queue.id === queueFilter);
  const visible = state.jobs.filter(job => (!queueFilter || job.queueId === queueFilter) &&
    (!filter || job.category === filter ||
    (filter === 'other' && !categories.some(category => category.id === job.category))) &&
    (!query || [job.name, job.host, categoryLabel(job.category)].some(text => text.toLowerCase().includes(query))) &&
    (view === 'all' || (view === 'completed' ? job.status === 'completed' :
      view === 'history' ? ['completed', 'cancelled'].includes(job.status) : !['completed', 'cancelled'].includes(job.status))));
  const active = state.jobs.filter(job => job.status === 'downloading');
  const queued = state.jobs.filter(job => job.status === 'queued').length;
  $('#heading').textContent = titles[view];
  $('#count').textContent = visible.length + (visible.length === 1 ? ' download' : ' downloads');
  $('#active-count').textContent = active.length + ' active' + (queued ? ' · ' + queued + ' queued' : '') +
    (state.queuePaused || selectedQueue?.paused ? ' · Queue paused' :
      (selectedQueue ? !selectedQueue.open : queues.length && queues.every(queue => !queue.open)) ? ' · Outside schedule' : '');
  $('#speed').textContent = rates.formatRate(active.reduce((sum, job) => sum + job.speed, 0), state.settings?.speedUnit);
  $('#clear-history').hidden = !['completed', 'history'].includes(view) || !state.jobs.some(job => job.status === 'completed');
  $('#choose-directory').textContent = state.directory;
  const queue = $('#queue-control');
  const paused = state.queuePaused || selectedQueue?.paused;
  const queueLabel = (paused ? 'Start' : 'Pause') + (queues.length > 1 && (!selectedQueue || state.queuePaused) ? ' all' : ' queue');
  if (queue.lastElementChild.textContent !== queueLabel) {
    queue.lastElementChild.textContent = queueLabel;
    drawIcon(queue.firstElementChild, paused ? 'resume' : 'pause');
  }
  queue.disabled = !state.settings;
  $('#empty').hidden = visible.length > 0;
  $('#empty-title').textContent = query || filter || queueFilter ? 'No matching downloads' : emptyText[view][0];
  $('#empty-detail').textContent = query || filter || queueFilter ? 'Change the search or filters.' : emptyText[view][1];
  const rows = new Map(visibleRows);
  visibleRows.clear();
  visible.forEach((job, index) => {
    const row = rows.get(job.id) || newRow(job);
    rows.delete(job.id);
    visibleRows.set(job.id, row);
    updateRow(row, job);
    if (tbody.children[index] !== row) tbody.insertBefore(row, tbody.children[index] || null);
  });
  for (const row of rows.values()) row.remove();
  if (detailsDialog.open) refreshDetails();
  presentTransfer();
}

function renderProgress(updates) {
  const active = new Map(updates.map(job => [job.id, job]));
  let speed = 0;
  state.jobs = state.jobs.map(job => {
    job = active.get(job.id) || job;
    if (job.status === 'downloading') speed += job.speed;
    return job;
  });
  for (const job of updates) {
    const row = visibleRows.get(job.id);
    if (row) updateRow(row, job);
  }
  $('#speed').textContent = rates.formatRate(speed, state.settings?.speedUnit);
  if (detailsDialog.open && active.has(detailsId)) refreshDetails();
}

function applyTheme() {
  const appearance = state.settings?.appearance || 'dark';
  const theme = appearance === 'system' ? (darkMode.matches ? 'dark' : 'light') : appearance;
  if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
}
darkMode.addEventListener('change', applyTheme);

function errorText(error) {
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function toast(message, error = false) {
  const notice = $('#notice');
  notice.textContent = message;
  notice.classList.toggle('success', !error);
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 7000);
}

function notify(error) { toast(errorText(error), true); }
$('#clear-history').addEventListener('click', () => api.clearCompleted().catch(notify));

document.querySelector('nav').addEventListener('click', event => {
  const button = event.target.closest('button[data-view]');
  if (!button) return;
  document.querySelector('nav [aria-current]')?.removeAttribute('aria-current');
  button.setAttribute('aria-current', 'page');
  view = button.dataset.view;
  render();
});

function clearAddError() {
  $('#add-error').hidden = true;
  urlField.removeAttribute('aria-invalid');
  batchField.removeAttribute('aria-invalid');
}

function openAdd() {
  if (document.querySelector('dialog[open]')) return;
  clearAddError();
  const pauseDefault = state.settings?.startPaused;
  const primary = $('#add-form .primary');
  const secondary = $('#add-form button[type="submit"].secondary');
  primary.textContent = pauseDefault ? 'Add paused' : 'Start download';
  primary.value = pauseDefault ? 'later' : 'now';
  secondary.textContent = pauseDefault ? 'Start now' : 'Add paused';
  secondary.value = pauseDefault ? 'now' : 'later';
  $('#add-queue').value = $('#filter-queue').value || 'main';
  addDialog.showModal();
  (batchField.hidden ? urlField : batchField).focus();
}

$('#add').addEventListener('click', openAdd);
urlField.addEventListener('input', clearAddError);
batchField.addEventListener('input', clearAddError);
$('#batch-toggle').addEventListener('click', () => toggleBatch(batchField.hidden));
$('#add-drive').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  clearAddError();
  try {
    const result = await api.chooseDrive({ category: $('#add-category').value, queue: $('#add-queue').value || 'main' });
    if (!result) return;
    if (result.count) {
      addForm.reset();
      addDialog.close();
      toggleBatch(false);
      if (view === 'completed') document.querySelector('[data-view="all"]').click();
    }
    if (result.skipped) toast('Drive skipped ' + result.skipped + ' unavailable file(s) or Google document(s).');
  } catch (error) {
    $('#add-error').textContent = errorText(error);
    $('#add-error').hidden = false;
  } finally {
    button.disabled = false;
  }
});
$('#configure-drive').addEventListener('click', async event => {
  const button = event.currentTarget;
  const result = $('#drive-result');
  button.disabled = true;
  try {
    if (await api.configureDrive()) {
      result.textContent = 'Google Drive client imported. Select files from Add download.';
      result.hidden = false;
    }
  } catch (error) {
    result.textContent = errorText(error);
    result.hidden = false;
  } finally {
    button.disabled = false;
  }
});
$('#search').addEventListener('input', () => render());
$('#filter-category').addEventListener('change', () => render());
$('#filter-queue').addEventListener('change', () => render());
$('#queue-control').addEventListener('click', () => {
  const id = state.queuePaused ? '' : $('#filter-queue').value;
  const paused = state.queuePaused || state.queues.find(queue => queue.id === id)?.paused;
  api.queue(Boolean(paused), id).catch(notify);
});
for (const button of document.querySelectorAll('dialog .close')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    openAdd();
  }
});

tbody.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'details') {
    openDetails(button.dataset.job);
    return;
  }
  api.action(button.dataset.job, button.dataset.action).catch(notify);
});

$('#choose-directory').addEventListener('click', () => api.directory().catch(notify));

function toggleBatch(enabled) {
  batchField.hidden = !enabled;
  urlField.hidden = enabled;
  urlField.disabled = enabled;
  $('label[for="download-url"]').hidden = enabled;
  $('#batch-hint').hidden = !enabled;
  $('#add-hash-field').hidden = enabled;
  $('#batch-toggle').textContent = enabled ? 'Use one link' : 'Paste multiple links';
  clearAddError();
  if (addDialog.open) (enabled ? batchField : urlField).focus();
}

function expandLinks(text) {
  const links = [];
  for (const line of text.split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
    const range = /\[(\d{1,8})-(\d{1,8})\]/.exec(line);
    if (!range) {
      links.push(line);
    } else {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start > end || end - start >= 200) throw new Error('Choose an ascending range of up to 200 links.');
      for (let number = start; number <= end; number++) {
        links.push(line.replace(range[0], String(number).padStart(range[1].length, '0')));
      }
    }
    if (links.length > 200) throw new Error('Add up to 200 links at a time.');
  }
  return links;
}

addForm.addEventListener('submit', async event => {
  event.preventDefault();
  const buttons = Array.from(addForm.querySelectorAll('button[type="submit"]'));
  buttons.forEach(button => { button.disabled = true; });
  const input = batchField.hidden ? urlField : batchField;
  try {
    const options = {
      category: $('#add-category').value, queue: $('#add-queue').value || 'main',
      later: event.submitter ? event.submitter.value === 'later' : state.settings?.startPaused,
      expectedSha256: batchField.hidden ? $('#add-hash').value : ''
    };
    const enqueue = () => batchField.hidden ? api.add(urlField.value.trim(), options) : api.batch(expandLinks(batchField.value), options);
    try {
      const result = await enqueue();
      if (!result || Array.isArray(result) && !result.length) toast('Duplicate downloads skipped.');
    } catch (error) {
      if (!errorText(error).includes('already in the queue') ||
          !window.confirm('An existing transfer uses this URL. Add another copy?')) throw error;
      options.duplicate = 'allow';
      await enqueue();
    }
    addForm.reset();
    addDialog.close();
    toggleBatch(false);
    if (view === 'completed') document.querySelector('[data-view="all"]').click();
  } catch (error) {
    $('#add-error').textContent = errorText(error);
    $('#add-error').hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
});

const numericSettings = { '#max-active': 'maxActive', '#connections': 'connections', '#speed-refresh': 'speedRefresh', '#retries': 'retries' };
const timeSettings = { '#retry-delay': 'retryDelay', '#connect-timeout': 'connectTimeout', '#idle-timeout': 'idleTimeout' };
const toggleSettings = { '#notifications': 'notifications', '#confirm-cancel': 'confirmCancel', '#start-login': 'startOnLogin',
  '#use-tray': 'tray', '#start-paused': 'startPaused', '#resume-interrupted': 'resumeInterrupted',
  '#verify-integrity': 'verifyIntegrity', '#auto-open': 'autoOpen',
  '#transfer-dialog': 'transferDialog', '#completion-dialog': 'completionDialog' };
const unitOptions = rates.units.map(unit => ({ id: unit, label: unit }));
for (const selector of ['#limit-unit', '#detail-limit-unit']) options($(selector), null, unitOptions);
options($('#display-unit'), { id: 'auto-bits', label: 'Automatic (Kbps / Mbps)' }, unitOptions);
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function settingSection(section) {
  for (const tab of settingsDialog.querySelectorAll('[data-section]')) tab.setAttribute('aria-pressed', String(tab.dataset.section === section));
  for (const pane of settingsDialog.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== section;
  $('#settings-section-title').textContent = settingsDialog.querySelector('[aria-pressed="true"][data-section]').textContent;
  $('.settings-content').scrollTop = 0;
}

function categoryRule({ id, label = '', extensions = '', folder = '' }) {
  const row = create('div', 'category-rule');
  row.dataset.id = id;
  const name = create('input');
  name.value = label;
  name.placeholder = 'Name';
  name.maxLength = 40;
  name.setAttribute('aria-label', 'Category name');
  const formats = create('input');
  formats.value = extensions;
  formats.placeholder = 'Extensions';
  formats.setAttribute('aria-label', 'Category file extensions');
  formats.disabled = id === 'other';
  const browse = create('button', 'secondary', folder ? 'Change folder' : 'Pick folder');
  browse.type = 'button';
  browse.title = folder;
  browse.dataset.folder = folder;
  browse.addEventListener('click', async () => {
    try {
      const directory = await api.directory(true, browse.dataset.folder);
      if (!directory) return;
      browse.title = browse.dataset.folder = directory;
      browse.textContent = 'Change folder';
    } catch (error) { showSettingsError(error); }
  });
  browse.addEventListener('contextmenu', event => {
    event.preventDefault();
    browse.title = browse.dataset.folder = '';
    browse.textContent = 'Pick folder';
  });
  browse.setAttribute('aria-label', 'Pick category folder. Right-click to use the default folder.');
  const remove = create('button', 'icon-button');
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Remove category');
  remove.disabled = id === 'other';
  drawIcon(remove, 'close');
  remove.addEventListener('click', () => row.remove());
  row.append(name, formats, browse, remove);
  return row;
}

function showSettingsError(error) {
  const element = $('#settings-error');
  element.textContent = errorText(error);
  element.hidden = false;
}

function writeQueueDraft() {
  const current = queueDrafts.find(queue => queue.id === editingQueue);
  if (!current) return;
  if (current.id !== 'main') {
    current.label = $('#queue-name').value;
    current.maxActive = Number($('#queue-limit').value);
  }
  current.schedule = {
    enabled: $('#enable-schedule').checked, start: $('#schedule-start').value, end: $('#schedule-end').value,
    days: Array.from(document.querySelectorAll('#schedule-days input:checked'), box => Number(box.value))
  };
}

function readQueueDraft(id) {
  const current = queueDrafts.find(queue => queue.id === id);
  editingQueue = id;
  const named = id !== 'main';
  $('#named-queue').hidden = !named;
  $('#remove-queue').hidden = !named;
  $('#queue-name').value = current.label;
  $('#queue-limit').value = current.maxActive;
  options($('#schedule-queue'), null, queueDrafts.map(queue => ({ ...queue, label: queue.label || 'Unnamed queue' })));
  $('#schedule-queue').value = id;
  $('#enable-schedule').checked = current.schedule.enabled;
  $('#schedule-start').value = current.schedule.start;
  $('#schedule-end').value = current.schedule.end;
  $('#schedule-days').replaceChildren(...days.map((day, index) => {
    const label = create('label', 'checked');
    const box = create('input');
    box.type = 'checkbox';
    box.value = index;
    box.checked = current.schedule.days.includes(index);
    label.append(box, day);
    return label;
  }));
}

function openSettings(section = 'general') {
  const settings = state.settings;
  if (!settings) return;
  for (const [selector, name] of Object.entries(numericSettings)) $(selector).value = settings[name];
  for (const [selector, name] of Object.entries(timeSettings)) $(selector).value = settings[name] / 1000;
  for (const [selector, name] of Object.entries(toggleSettings)) $(selector).checked = settings[name];
  $('#appearance').value = settings.appearance;
  $('#duplicates').value = settings.duplicate;
  $('#speed-enabled').checked = settings.speedLimit.enabled;
  $('#speed-limit').value = settings.speedLimit.value;
  $('#limit-unit').value = settings.speedLimit.unit;
  $('#display-unit').value = settings.speedUnit;
  $('#host-limits').value = settings.hostLimits;
  $('#default-folder').value = state.directory;
  $('#sort-folders').checked = settings.sortFolders;
  $('#category-settings').replaceChildren(...settings.categories.map(categoryRule));
  queueDrafts = [{ id: 'main', label: 'Main queue', maxActive: 0, schedule: settings.schedule },
    ...settings.queues.map(queue => ({ ...queue }))];
  readQueueDraft('main');
  $('#settings-error').hidden = true;
  settingSection(section);
  settingsDialog.showModal();
}
$('#settings').addEventListener('click', () => openSettings());
$('#restore-folder').addEventListener('click', async () => {
  try { $('#default-folder').value = await api.defaultDirectory(); } catch (error) { showSettingsError(error); }
});

settingsDialog.addEventListener('click', async event => {
  const button = event.target.closest('[data-utility]');
  if (!button) return;
  button.disabled = true;
  try {
    const status = await api.settingsUtility(button.dataset.utility);
    if (status) {
      if (['reset', 'import'].includes(button.dataset.utility)) settingsDialog.close();
      toast(status);
    }
  } catch (error) { showSettingsError(error); }
  finally { button.disabled = false; }
});

$('#schedule-queue').addEventListener('change', event => {
  const id = event.target.value;
  writeQueueDraft();
  readQueueDraft(id);
});
$('#new-queue').addEventListener('click', () => {
  if (queueDrafts.length >= 25) return showSettingsError(new Error('You can create up to 24 additional queues.'));
  writeQueueDraft();
  const id = 'queue-' + crypto.randomUUID();
  queueDrafts.push({ id, label: 'New queue', maxActive: 0, schedule: { ...queueDrafts[0].schedule, enabled: false } });
  readQueueDraft(id);
  $('#queue-name').select();
});
$('#remove-queue').addEventListener('click', () => {
  queueDrafts = queueDrafts.filter(queue => queue.id !== editingQueue);
  readQueueDraft('main');
});

$('.settings-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-section]');
  if (tab) settingSection(tab.dataset.section);
});

$('#add-category-rule').addEventListener('click', () => {
  const row = categoryRule({ id: 'custom-' + crypto.randomUUID() });
  $('#category-settings').append(row);
  row.firstElementChild.focus();
});

$('#browse-default').addEventListener('click', async () => {
  try {
    const directory = await api.directory(true, $('#default-folder').value);
    if (directory) $('#default-folder').value = directory;
  } catch (error) { showSettingsError(error); }
});

$('#settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  const settings = Object.fromEntries(Object.entries(numericSettings).map(([selector, name]) => [name, Number($(selector).value)]));
  for (const [selector, name] of Object.entries(timeSettings)) settings[name] = Math.round(Number($(selector).value) * 1000);
  for (const [selector, name] of Object.entries(toggleSettings)) settings[name] = $(selector).checked;
  settings.appearance = $('#appearance').value;
  settings.duplicate = $('#duplicates').value;
  settings.speedLimit = { enabled: $('#speed-enabled').checked, value: Number($('#speed-limit').value), unit: $('#limit-unit').value };
  settings.speedUnit = $('#display-unit').value;
  settings.hostLimits = $('#host-limits').value;
  settings.sortFolders = $('#sort-folders').checked;
  settings.categories = Array.from($('#category-settings').children, row => {
    const [name, formats, browse] = row.children;
    return { id: row.dataset.id, label: name.value, extensions: formats.value, folder: browse.dataset.folder };
  });
  writeQueueDraft();
  settings.schedule = queueDrafts[0].schedule;
  settings.queues = queueDrafts.slice(1);
  try {
    await api.configure(settings, $('#default-folder').value);
    settingsDialog.close();
  } catch (error) {
    showSettingsError(error);
  } finally {
    if (button) button.disabled = false;
  }
});

function openDetails(id) {
  const job = state.jobs.find(item => item.id === id);
  if (!job) return;
  detailsId = id;
  $('#detail-url').value = job.url || '';
  $('#detail-sha').value = job.expectedSha256 || '';
  $('#detail-limit-enabled').checked = job.speedLimit?.enabled || false;
  $('#detail-limit').value = job.speedLimit?.value || 0;
  $('#detail-limit-unit').value = job.speedLimit?.unit || state.settings.speedUnit;
  options($('#detail-category'), null, state.settings.categories);
  $('#detail-category').value = state.settings.categories.some(category => category.id === job.category) ? job.category : 'other';
  $('#detail-queue-field').hidden = state.queues.length <= 1;
  options($('#detail-queue'), null, state.queues);
  $('#detail-queue').value = job.queueId;
  $('#detail-error').hidden = true;
  refreshDetails();
  detailsDialog.showModal();
}

function presentTransfer() {
  if (!pendingTransfer) return;
  const job = state.jobs.find(item => item.id === pendingTransfer);
  if (!job) return;
  if ((!['queued', 'downloading'].includes(job.status) && !(job.browserConnected && job.status === 'paused')) ||
      (detailsDialog.open && detailsId === job.id)) {
    pendingTransfer = null;
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  pendingTransfer = null;
  openDetails(job.id);
}

function refreshDetails() {
  const job = state.jobs.find(item => item.id === detailsId);
  if (!job) {
    detailsDialog.close();
    return;
  }
  $('#detail-name').textContent = job.name;
  $('#detail-folder').textContent = job.output || job.directory || '';
  $('#detail-browser').hidden = !job.browser;
  $('#detail-url-field').hidden = job.browser || job.drive;
  for (const selector of ['#detail-limit-field', '#detail-sha-field']) $(selector).hidden = job.browser;
  $('#detail-queue-field').hidden = job.browser || state.queues.length <= 1;
  const transferred = bytes(job.received) + (job.total === null ? '' : ' of ' + bytes(job.total));
  const connections = job.segmentCount ? ' · ' + job.segmentCount + (job.segmentCount === 1 ? ' segment' : ' segments') : '';
  const status = job.status === 'failed' && job.resumeBlocked ? 'Resume blocked' : phases[job.phase] || labels[job.status] || 'Downloading';
  const rate = job.status === 'downloading' && job.speed > 0 && !job.phase ? ' · ' + rates.formatRate(job.speed, state.settings?.speedUnit) : '';
  $('#detail-status').textContent = status + ' · ' + transferred + rate + connections;
  const progress = $('#detail-progress');
  if (job.total > 0) {
    progress.max = job.total;
    progress.value = job.received;
  } else {
    progress.removeAttribute('value');
  }
  progress.hidden = !job.total && job.status !== 'downloading';
  const support = $('#detail-resume-support');
  support.textContent = resumeLabels[job.resumeSupport] || '';
  support.hidden = !support.textContent;
  $('#detail-verified').hidden = !job.verifiedSha256;
  $('#detail-verified').textContent = job.verifiedSha256 ? 'Computed SHA-256: ' + job.verifiedSha256 : '';
  const segments = $('#detail-parts');
  if (segments.children.length !== (job.segments?.length || 0)) {
    segments.replaceChildren(...(job.segments || []).map((part, index) => {
      const indicator = create('progress');
      indicator.setAttribute('aria-label', 'Segment ' + (index + 1));
      return indicator;
    }));
  }
  Array.from(segments.children).forEach((indicator, index) => {
    indicator.max = job.segments[index].length;
    indicator.value = job.segments[index].received;
  });
  const finished = ['completed', 'cancelled'].includes(job.status);
  const replace = !job.browser && !job.drive && ['queued', 'paused', 'failed', 'completed'].includes(job.status);
  $('[data-detail="copy"]').hidden = job.browser || job.drive;
  $('[data-detail="pause"]').hidden = !['queued', 'downloading'].includes(job.status) || job.phase === 'verifying' ||
    (job.browser && !job.browserConnected);
  const resume = $('[data-detail="resume"]');
  resume.hidden = !['paused', 'failed'].includes(job.status) ||
    (job.browser ? !(job.browserConnected && job.browserCanResume) : !job.url);
  resume.textContent = job.status === 'failed' ? 'Retry resume' : 'Resume';
  $('[data-detail="restart"]').hidden = !job.resumeBlocked || !['paused', 'failed'].includes(job.status) || !job.url;
  $('[data-detail="remove"]').hidden = !finished;
  $('[data-detail="cancel"]').hidden = finished || (job.browser && !job.browserConnected);
  $('[data-detail="priority"]').hidden = job.browser || !['queued', 'paused'].includes(job.status);
  $('[data-detail="url"]').hidden = !replace;
  $('[data-detail="open"]').hidden = job.status !== 'completed';
  $('[data-detail="checksum"]').disabled = job.status === 'downloading' || job.status === 'cancelled';
  $('#detail-url').readOnly = !replace;
  $('#detail-queue').disabled = job.status === 'downloading';
  const error = $('#detail-error');
  if (job.error && error.hidden) {
    error.textContent = job.error;
    error.hidden = false;
  }
}

async function detailAction(action, value) {
  try {
    await api.action(detailsId, action, value);
    if (action === 'remove') detailsDialog.close();
  } catch (error) {
    $('#detail-error').textContent = errorText(error);
    $('#detail-error').hidden = false;
  }
}

$('#detail-category').addEventListener('change', event => detailAction('category', event.target.value));
$('#detail-queue').addEventListener('change', event => detailAction('queue', event.target.value));
detailsDialog.addEventListener('click', async event => {
  const button = event.target.closest('[data-detail]');
  if (!button) return;
  const action = button.dataset.detail;
  button.disabled = true;
  try {
    if (action === 'url') reviewReplacement(await api.checkLink(detailsId, $('#detail-url').value));
    else if (action === 'speed') await detailAction(action, {
      enabled: $('#detail-limit-enabled').checked, value: Number($('#detail-limit').value), unit: $('#detail-limit-unit').value
    });
    else await detailAction(action, action === 'checksum' ? $('#detail-sha').value : undefined);
  } catch (error) {
    $('#detail-error').textContent = errorText(error);
    $('#detail-error').hidden = false;
  } finally {
    button.disabled = action === 'checksum' && state.jobs.find(job => job.id === detailsId)?.status === 'downloading';
  }
});

const replacementCopy = {
  resume: ['The server verified the same file and supports resuming the saved bytes.', 'Use verified link'],
  verified: ['The replacement checksum matches the completed file on disk.', 'Done'],
  'replace-empty': ['This transfer has no saved bytes. You can use the new link.', 'Use new link'],
  new: ['The link could not be verified for resuming. Queue a separate paused download to keep the original untouched.', 'Add separate download']
};

function reviewReplacement(check) {
  replacement = { ...check, id: detailsId };
  const [description, label] = replacementCopy[check.mode];
  $('#replace-description').textContent = description;
  $('#confirm-link').textContent = label;
  $('#replace-destination').textContent = bytes(check.bytes) + ' on disk at ' + check.destination;
  const fields = [
    ['Filename', 'name'], ['Extension', 'extension'], ['Content type', 'mime'], ['Size', 'total'],
    ['ETag', 'etag'], ['Last modified', 'lastModified'], ['Disposition', 'disposition'], ['SHA-256', 'sha256'],
    ['Byte ranges', 'resumable']
  ];
  const values = [{ ...check.original, extension: check.originalExtension },
    { ...check.proposed, extension: check.replacementExtension }];
  $('#replace-metadata').replaceChildren(...fields.map(([title, key]) => {
    const row = create('tr');
    const name = create('th', '', title);
    name.scope = 'row';
    row.append(name);
    for (const value of values) {
      const content = value[key];
      row.append(create('td', '', content === undefined || content === null || content === '' ? 'Unavailable' :
        key === 'total' ? bytes(content) : key === 'resumable' ? content ? 'Verified' : 'Unverified' : content));
    }
    return row;
  }));
  $('#replace-error').hidden = true;
  $('#replacement-dialog').showModal();
}

$('#confirm-link').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api.applyLink(replacement.id, replacement.token, replacement.mode);
    $('#replacement-dialog').close();
    if (replacement.mode === 'new') toast('Separate download added paused.');
    else if (replacement.mode !== 'verified') {
      $('#detail-url').value = state.jobs.find(job => job.id === detailsId)?.url || '';
      toast('Download link updated.');
    }
  } catch (error) {
    $('#replace-error').textContent = errorText(error);
    $('#replace-error').hidden = false;
  } finally { button.disabled = false; }
});

$('#connect').addEventListener('click', async event => {
  const button = event.currentTarget;
  const result = $('#chrome-result');
  button.disabled = true;
  result.classList.remove('error');
  result.hidden = false;
  result.textContent = 'Connecting…';
  try {
    const folder = await api.connectChrome($('#browser-kind').value);
    result.textContent = 'Native host registered. Extension folder: ' + folder;
  } catch (error) {
    result.classList.add('error');
    result.textContent = errorText(error);
  } finally {
    button.disabled = false;
  }
});
$('#browser-kind').addEventListener('change', event => {
  const browser = event.target.value;
  $('#chrome-result').hidden = true;
  $('#browser-instructions').textContent = browser === 'firefox'
    ? 'Open about:debugging, choose This Firefox, then load manifest.json as a temporary add-on.'
    : 'Open ' + browser + '://extensions, enable Developer mode and load the revealed folder as an unpacked extension.';
});

function presentFinished() {
  if (finishedFiles.childElementCount && !document.querySelector('dialog[open]')) finishedDialog.showModal();
}

function addFinished({ id, name, output, total }) {
  if (finishedFiles.childElementCount === 30) finishedFiles.firstElementChild.remove();
  const entry = create('article', 'finished-file');
  const actions = create('div', 'detail-actions');
  for (const [action, label] of [['open', 'Open file'], ['reveal', 'Show in folder']]) {
    const button = create('button', 'secondary', label);
    button.type = 'button';
    button.addEventListener('click', () => api.action(id, action).catch(notify));
    actions.append(button);
  }
  entry.append(create('strong', '', name), create('p', 'helper', bytes(total) + ' · ' + output), actions);
  finishedFiles.append(entry);
  $('#finished-title').textContent = finishedFiles.childElementCount === 1 ? 'Download complete' : 'Downloads complete';
  presentFinished();
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('close', () => {
    if (dialog === finishedDialog) finishedFiles.replaceChildren();
    else presentFinished();
    presentTransfer();
  });
}

$('#check-update').addEventListener('click', async event => {
  const button = event.currentTarget;
  const result = $('#update-result');
  $('#view-release').hidden = $('#download-update').hidden = button.disabled = true;
  result.textContent = 'Checking GitHub…';
  try {
    const release = await api.checkUpdate();
    $('#view-release').hidden = !release.release;
    $('#download-update').hidden = !release.asset;
    result.textContent = release.status === 'no-release' ? 'There is no stable release published yet.'
      : release.status === 'current' ? 'You have the latest stable version.'
        : release.asset ? 'Version ' + release.version + ' is available.'
          : 'Version ' + release.version + ' is available. This platform has no verified installer.';
  } catch (error) { result.textContent = errorText(error); }
  finally { button.disabled = false; }
});
$('#view-release').addEventListener('click', () => api.openRelease().catch(notify));
$('#download-update').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api.downloadUpdate();
    $('#update-result').textContent = 'Installer added to Downloads. SHA-256 will be checked before it can be opened.';
  } catch (error) { $('#update-result').textContent = errorText(error); }
  finally { button.disabled = false; }
});
api.version().then(version => { $('#installed-version').textContent = version; }).catch(notify);
api.onChange(render);
api.onProgress(renderProgress);
api.onFinished(addFinished);
api.onShowTransfer(id => {
  pendingTransfer = id;
  presentTransfer();
});
api.onNotice(message => toast(message, true));
api.list().then(render, notify);
