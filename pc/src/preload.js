'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const api = {};
for (const ch of ['base', 'page', 'store', 'progress', 'history', 'unhistory', 'source', 'list', 'setting', 'sync', 'connect', 'discover',
  'stream', 'video', 'command', 'nudge', 'fullscreen']) api[ch] = call(ch);
api.on = (ch, f) => { if (['store', 'key', 'fullscreen'].includes(ch)) ipcRenderer.on(ch, (_e, v) => f(v)); };
contextBridge.exposeInMainWorld('api', api);
