'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('thiccpackets', {
  list: () => ipcRenderer.invoke('downloads:list'),
  add: (url, options) => ipcRenderer.invoke('downloads:add', url, options),
  batch: (urls, options) => ipcRenderer.invoke('downloads:batch', urls, options),
  action: (id, action, value) => ipcRenderer.invoke('downloads:action', id, action, value),
  configure: (settings, directory) => ipcRenderer.invoke('downloads:settings', settings, directory),
  queue: (start, id) => ipcRenderer.invoke('downloads:queue', start, id),
  directory: (draft, current) => ipcRenderer.invoke('downloads:directory', draft, current),
  connectChrome: browser => ipcRenderer.invoke('chrome:connect', browser),
  chooseDrive: options => ipcRenderer.invoke('drive:choose', options),
  configureDrive: () => ipcRenderer.invoke('drive:configure'),
  checkLink: (id, url) => ipcRenderer.invoke('downloads:replacement-check', id, url),
  applyLink: (id, token, mode) => ipcRenderer.invoke('downloads:replacement-apply', id, token, mode),
  clearCompleted: () => ipcRenderer.invoke('downloads:clear'),
  defaultDirectory: () => ipcRenderer.invoke('downloads:default-directory'),
  settingsUtility: action => ipcRenderer.invoke('settings:utility', action),
  onNotice: listener => ipcRenderer.on('downloads:notice', (event, message) => listener(message)),
  onProgress: listener => ipcRenderer.on('downloads:progress', (event, updates) => listener(updates)),
  onFinished: listener => ipcRenderer.on('downloads:finished', (event, file) => listener(file)),
  onShowTransfer: listener => ipcRenderer.on('downloads:show-transfer', (event, id) => listener(id)),
  version: () => ipcRenderer.invoke('updates:version'),
  checkUpdate: () => ipcRenderer.invoke('updates:check'),
  openRelease: () => ipcRenderer.invoke('updates:open'),
  downloadUpdate: () => ipcRenderer.invoke('updates:download'),
  onChange: listener => {
    const receive = (event, state) => listener(state);
    ipcRenderer.on('downloads:change', receive);
    return () => ipcRenderer.removeListener('downloads:change', receive);
  }
});
