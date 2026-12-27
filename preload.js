'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel, fn) => {
  const h = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('deck', {
  getState: () => ipcRenderer.invoke('state:get'),
  createTab: opts => ipcRenderer.invoke('tab:create', opts),
  closeTab: id => ipcRenderer.invoke('tab:close', id),
  reopenTab: id => ipcRenderer.invoke('tab:reopen', id),
  activateTab: id => ipcRenderer.invoke('tab:activate', id),
  renameTab: (id, title) => ipcRenderer.invoke('tab:rename', id, title),
  moveTab: (id, idx) => ipcRenderer.invoke('tab:move', id, idx),
  setCaffeinate: (id, mode) => ipcRenderer.invoke('tab:caffeinate', id, mode),
  caffeinateOff: () => ipcRenderer.invoke('caffeinate:off'),
  quitWhenIdle: on => ipcRenderer.invoke('quit:whenIdle', on),
  toggleDisplay: on => ipcRenderer.invoke('display:toggle', on),
  setVisibleTabs: ids => ipcRenderer.send('panes:visible', ids),
  setAppearance: a => ipcRenderer.send('ui:appearance', a),
  listEditors: () => ipcRenderer.invoke('editors:list'),
  resolvePaths: (tabId, list) => ipcRenderer.invoke('paths:resolve', tabId, list),
  openPath: o => ipcRenderer.invoke('path:open', o),
  openUrl: url => ipcRenderer.invoke('url:open', url),
  setTermTitle: (id, t) => ipcRenderer.invoke('tab:termTitle', id, t),
  restartTab: (id, fresh) => ipcRenderer.invoke('tab:restart', id, fresh),
  selectAccount: id => ipcRenderer.invoke('account:select', id),
  saveAccount: acc => ipcRenderer.invoke('account:save', acc),
  removeAccount: id => ipcRenderer.invoke('account:remove', id),
  pickDir: start => ipcRenderer.invoke('dialog:pickDir', start),
  reveal: p => ipcRenderer.invoke('reveal', p),
  ptyStart: (id, cols, rows) => ipcRenderer.send('pty:start', id, cols, rows),
  ptyWrite: (id, data) => ipcRenderer.send('pty:write', id, data),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  // Electron 45: no clipboard in the renderer, so it goes through the main process
  copy: text => ipcRenderer.invoke('clipboard:write', text),
  paste: () => ipcRenderer.invoke('clipboard:read'),
  pathForFile: f => webUtils.getPathForFile(f),
  openArtifact: (tabId, src) => ipcRenderer.invoke('artifact:open', tabId, src),
  selectArtifact: (tabId, src) => ipcRenderer.invoke('artifact:select', tabId, src),
  removeArtifact: (tabId, src) => ipcRenderer.invoke('artifact:remove', tabId, src),
  watchArtifact: src => ipcRenderer.invoke('artifact:watch', src),
  artifactUrl: src => ipcRenderer.invoke('artifact:url', src),
  openArtifactExternal: src => ipcRenderer.invoke('artifact:external', src),
  revealArtifact: src => ipcRenderer.invoke('artifact:reveal', src),
  pickHtml: start => ipcRenderer.invoke('dialog:pickHtml', start),
  onArtifactChanged: fn => on('artifact:changed', fn),
  onArtifactAuto: fn => on('artifact:auto', fn),
  onState: fn => on('state', fn),
  onData: fn => on('pty:data', fn),
  onExit: fn => on('pty:exit', fn),
  onFocusTab: fn => on('focus-tab', fn),
  onMenu: fn => on('menu', fn),
});
