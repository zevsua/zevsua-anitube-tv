// New versions from the "pc-latest" release of the repository. Nothing is downloaded until the button is pressed.
'use strict';
const { app } = require('electron');

let tell = () => {};
let updater = null;
let state = { version: '', percent: null, error: '' };
const set = (o) => { state = { ...state, ...o }; tell(state); };

function start(onState) {
  tell = onState;
  if (!app.isPackaged) return;
  try { updater = require('electron-updater').autoUpdater; } catch (e) { console.error(e); return; }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.logger = null;
  updater.on('update-available', (i) => set({ version: i.version, error: '' }));
  updater.on('download-progress', (p) => set({ percent: Math.floor(p.percent) }));
  updater.on('error', () => {}); // told by the calls below
  check();
  setInterval(check, 4 * 3600e3);
}

/** {version} of a newer program, '' = this one is the newest, or {error} */
async function check() {
  if (!updater) return { error: 'Перевірка працює лише у встановленій програмі' };
  if (state.percent != null) return state;
  try {
    const r = await updater.checkForUpdates();
    const newer = r?.isUpdateAvailable ? r.updateInfo.version : '';
    if (!newer) set({ version: '' });
    return { version: newer };
  } catch (_) { return { error: 'Не вдалося перевірити оновлення' }; }
}

async function install() {
  if (!updater || !state.version || state.percent != null) return;
  set({ percent: 0, error: '' });
  try {
    await updater.downloadUpdate();
    set({ percent: 100 });
    updater.quitAndInstall(true, true); // without questions, and open the program again
  } catch (_) { set({ percent: null, error: 'Не вдалося завантажити оновлення' }); }
}

module.exports = { start, check, install, state: () => state };
