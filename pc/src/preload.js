'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const api = {};
for (const ch of [
  'base', 'page', 'store', 'progress', 'history', 'unhistory', 'source', 'list',
  'setting', 'sync', 'connect', 'discover', 'stream', 'sub', 'video', 'command',
  'nudge', 'fullscreen', 'flushed', 'backup', 'restore', 'version',
  'opening', 'cast', 'login', 'logout', 'siteMerge', 'sitePending', 'siteAgain', 'siteSent', 'update', 'updateState', 'checkUpdate',
  'mikai', 'link', 'dub', 'adopt',
  'freshDue', 'freshCheck', 'freshClear', 'notify', 'wheel',
  'quit', 'friends', 'friendSave', 'friendRemove'
]) api[ch] = call(ch);
api.on = (ch, f) => {
  if (['store', 'key', 'fullscreen', 'flush', 'update', 'check', 'hide', 'open'].includes(ch)) ipcRenderer.on(ch, (_e, v) => f(v));
};
contextBridge.exposeInMainWorld('api', api);
