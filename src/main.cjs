'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, safeStorage, Tray, Notification } = require('electron');
const { DownloadManager } = require('./downloads.cjs');
const { defaultSettings } = require('./preferences.cjs');
const { connectChrome } = require('./chrome.cjs');
const { requestPath, acceptBrowserRequest } = require('./browser-bridge.cjs');
const { checkUpdate } = require('./updates.cjs');
const { DriveClient } = require('./drive.cjs');

app.setName('ThiccPackets');
app.enableSandbox();
if (process.platform === 'win32') app.setAppUserModelId('app.thiccpackets.desktop');

let window;
let downloads;
let drive;
let tray;
let closing = false;
let shutdownComplete = false;
const pending = [];
const pendingFinished = [];
let pendingTransfer;
let rendererReady = false;
let updateOffer;
const renderer = path.join(__dirname, 'index.html');
const bridgeFlag = '--thiccpackets-url=';
const icon = path.join(__dirname, 'icon.png');

function encryptedURLs() {
  const available = () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  const cache = new Map();
  return {
    encrypt(value) {
      if (!available()) return null;
      if (cache.has(value)) return cache.get(value);
      let encrypted;
      try { encrypted = safeStorage.encryptString(value).toString('base64'); }
      catch { return null; }
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(value, encrypted);
      return encrypted;
    },
    decrypt(value) {
      if (!available()) return null;
      const result = safeStorage.decryptString(Buffer.from(value, 'base64'));
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(result, value);
      return result;
    },
    available
  };
}

function applyDesktopSettings(settings) {
  if (app.isPackaged && app.getLoginItemSettings().openAtLogin !== settings.startOnLogin) {
    app.setLoginItemSettings({ openAtLogin: settings.startOnLogin });
  }
  if (settings.tray && !tray) {
    tray = new Tray(icon);
    tray.setToolTip('ThiccPackets');
    tray.on('click', bringForward);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open ThiccPackets', click: bringForward },
      { label: 'Quit', click: () => app.quit() }
    ]));
  } else if (!settings.tray && tray) {
    tray.destroy();
    tray = null;
  }
}

async function confirm(title, message, detail, button = 'Continue') {
  const result = await dialog.showMessageBox(window, {
    type: 'warning', title, message, detail, buttons: ['Cancel', button], defaultId: 0, cancelId: 0
  });
  return result.response === 1;
}

function queuedURL(argv) {
  const parameter = argv.find(value => value.startsWith(bridgeFlag));
  const value = parameter?.slice(bridgeFlag.length);
  if (!value || value.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  return Buffer.from(value, 'base64url').toString('utf8');
}

function bringForward() {
  if (!app.isReady()) return;
  if (!window) createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function showTransfer(id) {
  if (!id || !downloads.settings.transferDialog ||
      !downloads.jobs.some(job => job.id === id && job.status !== 'paused')) return;
  if (window && rendererReady) window.webContents.send('downloads:show-transfer', id);
  else pendingTransfer = id;
}

function revealBrowserTransfer(id, automatic = false) {
  if (automatic && !downloads.settings.transferDialog) return;
  bringForward();
  showTransfer(id);
}

function acceptLink(link) {
  if (!link) return;
  if (!downloads) {
    pending.push(link);
    return;
  }
  try {
    showTransfer(downloads.add(link));
  } catch (error) {
    dialog.showErrorBox('Could not queue download', error.message);
  }
}

function acceptCommand({ link, mailbox }) {
  if (!downloads) {
    pending.push({ link, mailbox });
    return;
  }
  if (mailbox) {
    acceptBrowserRequest(mailbox, downloads, revealBrowserTransfer).catch(() => {});
  } else {
    acceptLink(link);
    bringForward();
  }
}

function createWindow() {
  rendererReady = false;
  window = new BrowserWindow({
    width: 1170,
    height: 750,
    minWidth: 740,
    minHeight: 500,
    backgroundColor: '#111213',
    title: 'ThiccPackets',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  if (process.platform === 'darwin') app.dock.setIcon(icon);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.once('ready-to-show', () => window?.show());
  window.on('minimize', event => {
    if (tray) {
      event.preventDefault();
      window?.hide();
    }
  });
  window.on('closed', () => { window = null; });
  window.loadFile(renderer);
}

function handle(name, operation) {
  ipcMain.handle(name, async (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Unrecognized app window.');
    }
    return operation(...args);
  });
}

function command(argv) {
  return { link: queuedURL(argv), mailbox: requestPath(argv) };
}

if (!app.requestSingleInstanceLock(command(process.argv))) {
  app.quit();
} else {
  acceptCommand(command(process.argv));
  app.on('second-instance', (event, argv, cwd, data) => {
    acceptCommand(data?.link || data?.mailbox ? data : command(argv));
  });
  app.whenReady().then(() => {
    const protector = encryptedURLs();
    const standardDownloads = app.getPath('downloads');
    drive = new DriveClient({ vault: path.join(app.getPath('userData'), 'drive-auth.json'), protector,
      openBrowser: url => shell.openExternal(url) });
    downloads = new DownloadManager({
      database: path.join(app.getPath('userData'), 'transfers.json'),
      directory: standardDownloads, protector, drive
    });
    applyDesktopSettings(downloads.settings);
    downloads.on('change', state => window?.webContents.send('downloads:change', state));
    downloads.on('progress', updates => window?.webContents.send('downloads:progress', updates));
    downloads.on('completed', ({ id, name, output, total, browser }) => {
      if (downloads.settings.completionDialog) {
        const file = { id, name, output, total };
        if (window && rendererReady) window.webContents.send('downloads:finished', file);
        else {
          if (pendingFinished.length === 30) pendingFinished.shift();
          pendingFinished.push(file);
        }
      }
      if (downloads.settings.notifications && Notification.isSupported()) {
        const notification = new Notification({ title: 'Download complete', body: name });
        notification.on('click', bringForward);
        notification.show();
      }
      if (!browser && downloads.settings.autoOpen && /\.(?:png|jpe?g|webp|gif|mp4|webm|mp3|wav|flac)$/i.test(output)) {
        shell.openPath(output).then(message => {
          if (message) window?.webContents.send('downloads:notice', 'The completed file could not be opened.');
        }).catch(() => window?.webContents.send('downloads:notice', 'The completed file could not be opened.'));
      }
    });
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    handle('downloads:list', () => {
      rendererReady = true;
      if (pendingTransfer) showTransfer(pendingTransfer);
      pendingTransfer = null;
      for (const file of pendingFinished.splice(0)) window.webContents.send('downloads:finished', file);
      return downloads.list();
    });
    handle('downloads:add', (url, options) => {
      const id = downloads.add(url, options);
      showTransfer(id);
      return id;
    });
    handle('downloads:batch', (urls, options) => {
      const ids = downloads.addBatch(urls, options);
      showTransfer(ids[0]);
      return ids;
    });
    async function importDriveClient() {
      const choice = await dialog.showOpenDialog(window, {
        title: 'Import Google OAuth Desktop App client',
        properties: ['openFile'],
        filters: [{ name: 'Google OAuth client JSON', extensions: ['json'] }]
      });
      if (choice.canceled || !choice.filePaths.length) return false;
      const file = choice.filePaths[0];
      if ((await fs.stat(file)).size > 65536) throw new Error('Choose the downloaded Google OAuth client JSON.');
      let config;
      try { config = JSON.parse(await fs.readFile(file, 'utf8')); }
      catch { throw new Error('Choose a valid Google OAuth client JSON.'); }
      drive.configure(config);
      return true;
    }
    handle('drive:configure', importDriveClient);
    handle('drive:choose', async options => {
      if (!drive.client && !await importDriveClient()) return null;
      const { files, skipped } = await drive.choose();
      const ids = files.map(file => downloads.addDriveFile(file, {
        category: options?.category, queue: options?.queue || 'main', later: downloads.settings.startPaused
      }));
      showTransfer(ids[0]);
      return { count: ids.length, skipped };
    });
    handle('downloads:settings', (settings, directory) => {
      downloads.configure(settings, directory);
      applyDesktopSettings(downloads.settings);
    });
    handle('downloads:queue', (start, id) => downloads.queue(start === true, id));
    handle('downloads:replacement-check', (id, url) => downloads.prepareReplacement(id, url));
    handle('downloads:replacement-apply', (id, token, mode) => downloads.applyReplacement(id, token, mode));
    handle('downloads:clear', async () => {
      if (await confirm('Clear completed history', 'Clear completed downloads from history?',
        'Files stay on disk.', 'Clear history')) downloads.clearCompleted();
    });
    handle('downloads:action', async (id, action, value) => {
      if (typeof id !== 'string') return;
      if (action === 'reveal' || action === 'open') {
        const job = downloads.jobs.find(item => item.id === id);
        if (job?.status !== 'completed') return;
        await fs.access(job.output).catch(() => { throw new Error('The downloaded file is missing or inaccessible.'); });
        if (action === 'reveal') shell.showItemInFolder(job.output);
        else {
          if (/\.(?:exe|msi|msix|bat|cmd|ps1|sh|app|pkg|dmg|js|vbs|scr|lnk|desktop)$/i.test(job.output) &&
              !await confirm('Open a program or installer', 'Open ' + job.name + '?',
                'Open executable files only when you trust their source.', 'Open')) return;
          const error = await shell.openPath(job.output);
          if (error) throw new Error('The operating system could not open this file.');
        }
        return;
      }
      if (action === 'copy') {
        const job = downloads.jobs.find(item => item.id === id);
        if (job?.url) clipboard.writeText(job.url);
        return;
      }
      if (action === 'cancel' && downloads.settings.confirmCancel &&
          !await confirm('Cancel download', 'Cancel this transfer?', 'Temporary download fragments will be removed.', 'Cancel transfer')) return;
      if (action === 'restart' && !await confirm('Restart download', 'Discard the saved bytes and restart this transfer?',
        'The download will start from zero.', 'Restart from beginning')) return;
      return downloads.action(id, action, value);
    });
    handle('downloads:directory', async (draft = false, current) => {
      const result = await dialog.showOpenDialog(window, {
        defaultPath: typeof current === 'string' && path.isAbsolute(current) ? current : downloads.directory,
        properties: ['openDirectory', 'createDirectory']
      });
      if (result.canceled) return null;
      if (!draft) downloads.setDirectory(result.filePaths[0]);
      return result.filePaths[0];
    });
    handle('downloads:default-directory', () => standardDownloads);
    handle('settings:utility', async action => {
      if (action === 'diagnostics') {
        clipboard.writeText(JSON.stringify({ version: app.getVersion(), platform: process.platform, arch: process.arch,
          protectedURLStorage: protector.available(), transfers: downloads.jobs.length, active: downloads.running.size }, null, 2));
        return 'Diagnostics copied.';
      }
      if (action === 'reset') {
        if (!await confirm('Reset settings', 'Restore default settings?', 'Transfer history and files stay in place.', 'Reset settings')) return;
        downloads.configure(defaultSettings(3), standardDownloads);
      } else if (action === 'export') {
        const { canceled, filePath } = await dialog.showSaveDialog(window, {
          defaultPath: 'ThiccPackets-settings.json', filters: [{ name: 'JSON', extensions: ['json'] }]
        });
        if (canceled) return;
        await fs.writeFile(filePath, JSON.stringify({ version: 1, directory: downloads.directory, settings: downloads.settings }, null, 2));
        return 'Settings exported.';
      } else if (action === 'import') {
        const { canceled, filePaths } = await dialog.showOpenDialog(window, {
          properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }]
        });
        if (canceled) return;
        if ((await fs.stat(filePaths[0])).size > 256 * 1024) throw new Error('The settings file is too large.');
        const saved = JSON.parse(await fs.readFile(filePaths[0], 'utf8'));
        if (saved.version !== 1 || typeof saved.settings !== 'object' || !saved.settings || typeof saved.directory !== 'string') {
          throw new Error('Choose a ThiccPackets settings backup.');
        }
        downloads.configure(saved.settings, saved.directory);
      } else {
        return;
      }
      applyDesktopSettings(downloads.settings);
      return 'Settings saved.';
    });
    handle('chrome:connect', connectChrome);
    handle('updates:check', async () => {
      updateOffer = null;
      try { updateOffer = await checkUpdate(app.getVersion(), process.platform, process.arch); }
      catch (error) {
        if (['TypeError', 'TimeoutError'].includes(error.name)) throw new Error('Could not reach GitHub. Check your connection.');
        throw error;
      }
      return updateOffer;
    });
    handle('updates:version', () => app.getVersion());
    handle('updates:open', () => updateOffer?.release && shell.openExternal(updateOffer.release));
    handle('updates:download', () => {
      if (!updateOffer?.asset) throw new Error('No verified installer is available for this platform.');
      const { name, url, sha256 } = updateOffer.asset;
      return downloads.add(url, { hint: name, expectedSha256: sha256, later: false });
    });
    createWindow();
    for (const input of pending.splice(0)) acceptCommand(input);
  }).catch(error => {
    dialog.showErrorBox('ThiccPackets could not start', error.message);
    app.exit(1);
  });
  app.on('activate', bringForward);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', event => {
    if (!downloads || shutdownComplete) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    drive.shutdown.abort();
    downloads.shutdown().catch(error => {
      dialog.showErrorBox('Could not save downloads', error.message);
    }).finally(() => {
      shutdownComplete = true;
      app.quit();
    });
  });
}
