'use strict';
const { app, BrowserWindow, ipcMain, session, shell, webContents } = require('electron');
const path = require('path');
const { Store, discover } = require('./store');
const streams = require('./streams');

// another address only for tests
const BASE = (!app.isPackaged && process.env.ANITUBE_BASE) || 'https://anitube.in.ua';
const TEST_HOST = (!app.isPackaged && process.env.ANITUBE_DIRECT) || '';
if (!app.isPackaged && process.env.ANITUBE_DATA) app.setPath('userData', process.env.ANITUBE_DATA);
// players of the site expect an ordinary browser
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|anitube-pc|AniTube)\/\S+/gi, '');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let store = null;
let guest = null;

const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };

// ---------------------------------------------------------------- the video inside the site's player

/** The longest video of a frame: ads are short and must not count as watching. */
const FIND = `(()=>{let b=null;for(const v of document.querySelectorAll('video'))if(v.duration>60&&(!b||v.duration>b.duration))b=v;return b})()`;
const STATE = `(()=>{const v=${FIND};return v?{pos:v.currentTime,dur:v.duration,paused:v.paused,ended:v.ended,rate:v.playbackRate,h:v.videoHeight,w:v.videoWidth}:null})()`;
/** The player shows its ad in a separate short video before the episode. We wait for its end. */
const AD = `[...document.querySelectorAll('video')].some(v=>v.duration>0&&v.duration<=60&&!v.paused&&!v.ended)`;
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const COMMANDS = {
  seekTo: (x) => `v.currentTime=Math.min(Math.max(0,${num(x)}),v.duration-1)`,
  seekBy: (x) => `v.currentTime=Math.min(Math.max(0,v.currentTime+${num(x)}),v.duration-1)`,
  toggle: () => `v.paused?v.play():v.pause()`,
  play: () => `v.play()`,
  pause: () => `v.pause()`,
  rate: (x) => `v.playbackRate=${Math.min(3, Math.max(0.25, num(x) || 1))}`,
  volume: (x) => `v.muted=false;v.volume=Math.min(1,Math.max(0,v.volume+${num(x)}))`,
  mute: () => `v.muted=!v.muted`,
  pip: () => `document.pictureInPictureElement?document.exitPictureInPicture():v.requestPictureInPicture()`
};

const frames = () => { try { return guest && !guest.isDestroyed() ? guest.mainFrame.framesInSubtree : []; } catch (_) { return []; } };

async function videoState() {
  let best = null;
  for (const f of frames()) {
    try {
      if (await f.executeJavaScript(AD)) return { f, s: { ad: true } };
      const s = await f.executeJavaScript(STATE);
      if (s && (!best || s.dur > best.s.dur)) best = { f, s };
    } catch (_) { /* the frame went away */ }
  }
  return best;
}

async function command(name, value) {
  const make = Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : null;
  const best = make && await videoState();
  if (!best || best.s.ad) return null;
  await best.f.executeJavaScript(`(async()=>{const v=${FIND};if(v){${make(value)}}})()`, true).catch(() => {});
  return (await videoState())?.s ?? null;
}

const HOTKEYS = new Set([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'f', 'F', 'n', 'N', 'p', 'P', 's', 'S', 'm', 'M', 'Escape', 'F11',
  '<', '>', ',', '.', 'а', 'А', 'т', 'Т', 'з', 'З', 'і', 'І', 'ь', 'Ь', 'б', 'Б', 'ю', 'Ю']);

app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    // links of the program itself open in the browser, pop-ups of the players don't open at all
    if (wc.getType() === 'window' && /^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (wc.getType() !== 'webview') {
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e, prefs, params) => {
      delete prefs.preload;
      prefs.nodeIntegration = false;
      prefs.contextIsolation = true;
      prefs.sandbox = true;
      if (!/^https?:\/\//.test(params.src)) e.preventDefault();
    });
    return;
  }
  guest = wc;
  const start = () => { try { return new URL(wc.getURL()).host; } catch (_) { return ''; } };
  wc.on('will-navigate', (e) => {
    // ad redirects: the player page must stay
    try { if (start() && new URL(e.url).host !== start()) e.preventDefault(); } catch (_) { e.preventDefault(); }
  });
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || input.control || input.alt || input.meta || !HOTKEYS.has(input.key)) return;
    e.preventDefault();
    send('key', input.key);
  });
  wc.on('destroyed', () => { if (guest === wc) guest = null; });
});

// ---------------------------------------------------------------- window

function createWindow() {
  const size = store.data.settings.window || {};
  win = new BrowserWindow({
    width: size.width || 1360, height: size.height || 860, minWidth: 900, minHeight: 600,
    backgroundColor: '#14161c', title: 'AniTube', autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, webviewTag: true }
  });
  win.removeMenu();
  if (size.max) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('enter-full-screen', () => send('fullscreen', true));
  win.on('leave-full-screen', () => send('fullscreen', false));
  win.on('focus', () => store.sync());
  win.on('close', () => {
    const b = win.getNormalBounds();
    store.setSetting('window', { width: b.width, height: b.height, max: win.isMaximized() });
  });
  win.on('closed', () => { win = null; });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) win.webContents.openDevTools({ mode: 'detach' });
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

app.whenReady().then(() => {
  store = new Store(path.join(app.getPath('userData'), 'anitube.json'));
  store.onChange = () => send('store', store.view());

  // the site gives pictures and pages only to its own visitors
  const host = new URL(BASE).host;
  session.defaultSession.webRequest.onBeforeSendHeaders((d, cb) => {
    try {
      const u = new URL(d.url);
      if (u.host === host) d.requestHeaders.Referer = BASE + '/';
      else if (streams.MEDIA.test(u.host)) { d.requestHeaders.Referer = 'https://ashdi.vip/'; d.requestHeaders.Origin = 'https://ashdi.vip'; }
    } catch (_) {}
    cb({ requestHeaders: d.requestHeaders });
  });
  // our player is not a page of that site, so the browser engine must be told that it may read the video
  session.defaultSession.webRequest.onHeadersReceived((d, cb) => {
    let h = d.responseHeaders;
    try {
      if (streams.MEDIA.test(new URL(d.url).host)) {
        h = Object.fromEntries(Object.entries(h).filter(([k]) => !/^access-control-allow-(origin|credentials)$/i.test(k)));
        h['Access-Control-Allow-Origin'] = ['*'];
      }
    } catch (_) {}
    cb({ responseHeaders: h });
  });
  session.fromPartition('persist:player').webRequest.onBeforeSendHeaders((d, cb) => {
    // a page of the player opened by the program itself, not by the site
    if (d.resourceType !== 'mainFrame' && !d.webContentsId) d.requestHeaders.Referer = BASE + '/';
    cb({ requestHeaders: d.requestHeaders });
  });
  for (const s of [session.defaultSession, session.fromPartition('persist:player')]) {
    s.setPermissionRequestHandler((_wc, p, cb) => cb(p === 'fullscreen'));
  }

  // only our own window may ask for anything
  const handle = (ch, f) => ipcMain.handle(ch, (e, ...a) => { if (e.sender !== win?.webContents) throw new Error('denied'); return f(...a); });

  handle('base', () => BASE);
  handle('page', async (p, form, ajax) => {
    if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//')) throw new Error('bad path');
    const r = await session.defaultSession.fetch(BASE + p, {
      method: form ? 'POST' : 'GET',
      headers: { 'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.6', ...(ajax ? { 'X-Requested-With': 'XMLHttpRequest' } : {}) },
      body: form ? new URLSearchParams(form) : undefined,
      signal: AbortSignal.timeout(25000)
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  });

  /** the video of an episode for our own player, or null = open the player of the site */
  handle('stream', async (iframe) => {
    let u;
    try { u = new URL(iframe); } catch (_) { return null; }
    if (!(u.protocol === 'https:' && streams.HOSTS.test(u.host)) && !(TEST_HOST && u.host === TEST_HOST)) return null;
    try {
      const r = await session.fromPartition('persist:player').fetch(u.href, { signal: AbortSignal.timeout(12000) });
      return r.ok ? streams.parse(await r.text()) : null;
    } catch (_) { return null; }
  });

  handle('store', () => store.view());
  handle('progress', (i, p, d) => { store.setProgress(String(i), num(p), num(d)); });
  handle('history', (a, ep, i) => { store.addHistory(a, String(ep), String(i)); });
  handle('unhistory', (u) => { store.removeHistory(String(u)); store.sync(); });
  handle('source', (id, s) => { store.setSource(num(id), String(s)); });
  handle('list', (a, st) => { store.setList(a, num(st)); store.sync(); });
  handle('setting', (k, v) => { if (['skip', 'step', 'autoNext', 'rail', 'own', 'volume', 'quality', 'subs'].includes(k)) store.setSetting(k, v); });

  handle('sync', async () => { await store.sync(); return store.view(); });
  handle('connect', async (url) => { store.connect(String(url)); await store.sync(); return store.view(); });
  handle('discover', () => discover());

  handle('video', async () => (await videoState())?.s ?? null);
  handle('command', command);
  handle('nudge', () => {
    // many players load the video only after a click on the big button in the middle
    if (!guest || guest.isDestroyed()) return;
    const el = webContents.fromId(guest.id);
    return el.executeJavaScript('[innerWidth,innerHeight]').then(([w, h]) => {
      const at = { x: Math.round(w / 2), y: Math.round(h / 2), button: 'left', clickCount: 1 };
      el.sendInputEvent({ type: 'mouseMove', ...at });
      el.sendInputEvent({ type: 'mouseDown', ...at });
      el.sendInputEvent({ type: 'mouseUp', ...at });
    }).catch(() => {});
  });
  handle('fullscreen', (on) => win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on));

  createWindow();
  store.sync();
  setInterval(() => store.sync(), 30000);
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', async () => {
  // the last minutes of the episode must reach the projector
  await Promise.race([store.sync(), new Promise((r) => setTimeout(r, 2500))]);
  try { store.saveNow(); } catch (_) {}
  app.quit();
});
