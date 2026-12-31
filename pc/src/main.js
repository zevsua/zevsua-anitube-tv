'use strict';
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, net, screen, session, shell, webContents } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store, discover } = require('./store');
const streams = require('./streams');
const updates = require('./updates');
const { Loud } = require('./ui/hash');

// another address only for tests
const BASE = (!app.isPackaged && process.env.ANITUBE_BASE) || 'https://anitube.in.ua';
const Polite = require('./polite.js');
const polite = new Polite(!app.isPackaged && process.env.ANITUBE_BASE ? { gap: 20, most: 1e4 } : {});
// Mikai lets programs in by its own open API: https://api.mikai.me/public/docs. It asks to be told who comes and not to be asked over 300 times a minute
const MIKAI = !app.isPackaged && process.env.ANITUBE_BASE ? process.env.MIKAI_BASE || '' : 'https://api.mikai.me/public/v1';
const politeMikai = new Polite({ gap: 0, most: 120, who: 'Mikai зараз не відповідає програмі' });
const TEST_HOST = (!app.isPackaged && process.env.ANITUBE_DIRECT) || '';
if (!app.isPackaged && process.env.ANITUBE_DATA) app.setPath('userData', process.env.ANITUBE_DATA);
// players of the site expect an ordinary browser
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|anitube-pc|AniTube)\/\S+/gi, '');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let store = null;
let guest = null;
let closeFlushed = false;
let flushTimer = null;
let tray = null;
let quitting = false;
let startHidden = process.argv.includes('--hidden'); // started together with Windows
if (process.platform === 'win32') app.setAppUserModelId('ua.zevs.anitubepc'); // otherwise Windows does not show notifications

const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };

// ---------------------------------------------------------------- the video inside the site's player

/** The longest video of a frame: ads are short and must not count as watching. */
const FIND = `(()=>{let b=null;for(const v of document.querySelectorAll('video'))if(v.duration>60&&(!b||v.duration>b.duration))b=v;return b})()`;
const STATE = `(()=>{const v=${FIND};return v?{pos:v.currentTime,dur:v.duration,paused:v.paused,ended:v.ended,rate:v.playbackRate,vol:v.volume,h:v.videoHeight,w:v.videoWidth}:null})()`;
/** The player shows its ad in a separate short video before the episode. We wait for its end. */
const AD = `[...document.querySelectorAll('video')].some(v=>v.duration>0&&v.duration<=60&&!v.paused&&!v.ended)`;
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const clamp = (x, min, max, fallback) => { const n = Number(x); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const COMMANDS = {
  seekTo: (x) => `v.currentTime=Math.max(0,Math.min(${num(x)},v.duration-1))`,
  seekBy: (x) => `v.currentTime=Math.max(0,Math.min(v.currentTime+${num(x)},v.duration-1))`,
  state: () => ';',
  toggle: () => `v.paused?v.play():v.pause()`,
  play: () => `v.play()`,
  pause: () => `v.pause()`,
  rate: (x) => `v.playbackRate=${clamp(x, 0.25, 3, 1)}`,
  volume: (x) => `v.muted=false;v.volume=(${Loud.step.toString().replace(/^step/, 'function')})(v.volume,${num(x) < 0 ? -1 : 1})`.replace(/Loud\.at\(volume\)/g, 'Math.sqrt(volume)').replace('Loud.volume(', '((a)=>a*a)('),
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

const HOTKEYS = new Set([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'f', 'F', 'n', 'N', 'p', 'P', 's', 'S', 'm', 'M', 'o', 'O', 'щ', 'Щ', 'Escape', 'F11',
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

function isVisibleBounds(b) {
  if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x + 80 > a.x && b.x < a.x + a.width - 80 && b.y + 80 > a.y && b.y < a.y + a.height - 80;
  });
}

function saveWindowBounds() {
  if (!win || win.isDestroyed()) return;
  const b = win.getNormalBounds();
  store.setSetting('window', { x: b.x, y: b.y, width: b.width, height: b.height, max: win.isMaximized() });
}

function finishClose() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (closeFlushed) return;
  closeFlushed = true;
  if (win && !win.isDestroyed()) win.close();
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  startHidden = false;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible() && store.data.settings.window?.max) win.maximize();
  win.show();
  win.focus();
}

/** what the cross of the window does: 'tray' near the clock, 'taskbar', or 'quit' */
function onClose() {
  const { onClose: v, tray: old } = store.data.settings;
  return ['tray', 'taskbar', 'quit'].includes(v) ? v : old === false ? 'quit' : 'tray';
}

/** The icon near the clock. While it is there, the cross of the window only puts the program away. */
function setTray() {
  const on = onClose() === 'tray';
  if (!on) { tray?.destroy(); tray = null; return; }
  if (tray) return;
  tray = new Tray(path.join(__dirname, 'tray.png'));
  tray.setToolTip('AniTube');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Відкрити', click: showWindow },
    { label: 'Перевірити нові серії', click: () => send('check', true) },
    { type: 'separator' },
    { label: 'Вийти', click: () => app.quit() }
  ]));
  tray.on('click', showWindow);
}

const shown = new Set(); // a notification that is not kept anywhere loses its click
function notify(title, body, click) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  shown.add(n);
  if (shown.size > 20) shown.delete(shown.values().next().value);
  n.on('click', () => { shown.delete(n); click(); });
  n.show();
}

function createWindow() {
  const saved = store.data.settings.window || {};
  const opts = {
    width: saved.width || 1360, height: saved.height || 860, minWidth: 900, minHeight: 600,
    backgroundColor: '#14161c', title: 'AniTube', autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, webviewTag: true }
  };
  if (isVisibleBounds(saved)) { opts.x = saved.x; opts.y = saved.y; }
  win = new BrowserWindow(opts);
  win.removeMenu();
  win.once('ready-to-show', () => { if (!startHidden) showWindow(); else if (onClose() === 'taskbar') win.minimize(); });
  win.on('enter-full-screen', () => send('fullscreen', true));
  win.on('leave-full-screen', () => send('fullscreen', false));
  win.on('focus', () => { store.sync(); updates.again(); });
  win.on('session-end', () => { try { store.saveNow(); } catch (_) {} });
  win.on('close', (e) => {
    saveWindowBounds();
    const how = onClose();
    // from the taskbar, "close the window" of a window that is already down means it
    if (!quitting && (how === 'tray' || (how === 'taskbar' && !win.isMinimized()))) {
      // stays and keeps looking for new episodes
      e.preventDefault();
      send('hide', true);
      if (win.isFullScreen()) win.setFullScreen(false);
      if (how === 'tray') win.hide(); else win.minimize();
      return;
    }
    // Ask renderer to flush active video progress before closing
    if (!closeFlushed && win && !win.isDestroyed()) {
      e.preventDefault();
      send('flush', true);
      if (!flushTimer) flushTimer = setTimeout(finishClose, 1500);
    }
  });
  win.on('closed', () => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    win = null;
  });
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const items = [];
    if (params.isEditable) {
      items.push(
        { role: 'cut', label: 'Вирізати', enabled: params.editFlags.canCut },
        { role: 'copy', label: 'Копіювати', enabled: params.editFlags.canCopy },
        { role: 'paste', label: 'Вставити', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: 'Виділити все', enabled: params.editFlags.canSelectAll }
      );
    } else if (params.selectionText) {
      items.push({ role: 'copy', label: 'Копіювати' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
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
    const r = await polite.run(p, () => session.defaultSession.fetch(BASE + p, {
      method: form ? 'POST' : 'GET',
      headers: { 'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.6', ...(ajax ? { 'X-Requested-With': 'XMLHttpRequest' } : {}) },
      body: form ? new URLSearchParams(form) : undefined,
      signal: AbortSignal.timeout(25000)
    }));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  });

  handle('mikai', async (p) => {
    if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//')) throw new Error('bad path');
    if (!MIKAI) throw new Error('HTTP 503');
    const r = await politeMikai.run(p, () => net.fetch(MIKAI + p, {
      headers: { 'User-Agent': `AniTubePC/${app.getVersion()} (https://github.com/zevsua/zevsua-anitube-tv)`, 'X-Attribution': 'mikai.me', Accept: 'application/json' },
      signal: AbortSignal.timeout(20000)
    }));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
  handle('link', (found) => {
    const out = {};
    for (const [id, v] of Object.entries(found || {})) {
      if (!(num(id) > 0)) continue;
      out[num(id)] = { m: num(v?.m), by: String(v?.by || '').slice(0, 10), ...(/^https:\/\/images\.mikai\.me\//.test(v?.p || '') ? { p: String(v.p).slice(0, 300) } : {}), ...(v?.orig ? { orig: String(v.orig).slice(0, 300) } : {}), ...(v?.read ? { read: 1 } : {}), ...(Array.isArray(v?.maybe) && v.maybe.length ? { maybe: v.maybe.slice(0, 6).map(num) } : {}) };
    }
    store.link(out);
  });
  handle('dub', (id, text) => { store.setDub(num(id), String(text).slice(0, 300)); });
  handle('adopt', (id, a) => { if (num(id) < 0 && num(a?.id) > 0 && String(a?.url).startsWith(BASE + '/')) store.adopt(num(id), { id: num(a.id), url: String(a.url), title: String(a.title) }); });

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

  /** fetch subtitle text via main process to avoid CDN CORS issues */
  handle('sub', async (rawUrl) => {
    let u;
    try { u = new URL(String(rawUrl)); } catch (_) { return ''; }
    if (u.protocol !== 'https:' && !(TEST_HOST && u.host === TEST_HOST)) return '';
    try {
      const headers = streams.MEDIA.test(u.host) ? { Referer: 'https://ashdi.vip/' } : {};
      const r = await session.fromPartition('persist:player').fetch(u.href, { headers, signal: AbortSignal.timeout(10000) });
      if (!r.ok) return '';
      const len = Number(r.headers.get('content-length') || 0);
      if (len > 5 * 1024 * 1024) return '';
      const text = await r.text();
      return text.length <= 5 * 1024 * 1024 ? text : '';
    } catch (_) { return ''; }
  });

  handle('store', () => store.view());
  handle('progress', (i, p, d, manual) => { store.setProgress(String(i), num(p), num(d), Date.now(), !!manual); });
  handle('history', (a, ep, i) => { store.addHistory(a, String(ep), String(i)); });
  handle('unhistory', (u) => { store.removeHistory(String(u)); store.sync(); });
  handle('source', (id, s) => { store.setSource(num(id), String(s)); });
  handle('list', (a, st) => { store.setList(a, num(st)); store.sync(); });
  handle('opening', (id, o) => {
    const a = Math.round(num(o?.a)), b = Math.round(num(o?.b));
    if (o && !(a >= 0 && b > a)) return;
    store.setOpening(num(id), o ? { a, b, auto: o.auto !== false } : null);
    store.sync();
  });
  handle('cast', (c) => store.cast({
    id: num(c?.id), m: num(c?.m), title: String(c?.title), url: String(c?.url), poster: String(c?.poster || ''),
    src: String(c?.src), episode: String(c?.episode), iframe: String(c?.iframe), pos: Math.round(num(c?.pos))
  }));

  // account: the password goes to the site and nowhere else, only its cookies stay, as in any browser
  const site = session.defaultSession;
  const forget = async () => {
    for (const c of await site.cookies.get({ url: BASE })) await site.cookies.remove(BASE + c.path, c.name).catch(() => {});
  };
  handle('login', async (name, password) => {
    polite.check(); // before the old login is thrown away
    await forget();
    const r = await polite.run('/', () => site.fetch(BASE + '/', {
      method: 'POST', body: new URLSearchParams({ login: 'submit', login_name: String(name), login_password: String(password) }), signal: AbortSignal.timeout(25000)
    }));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const html = await r.text();
    const got = await site.cookies.get({ url: BASE });
    if (!['dle_user_id', 'dle_password'].every((n) => got.some((c) => c.name === n && c.value && c.value !== 'deleted'))) {
      await forget();
      throw new Error('Сайт не прийняв логін або пароль');
    }
    await site.cookies.flushStore();
    return html;
  });
  handle('logout', async () => { await forget(); store.siteLogout(); return store.view(); });
  handle('siteMerge', (name, remote, first) => {
    if (first && store.data.site.name !== String(name)) store.siteLogin(String(name)); // the same person again: what waits to be sent stays
    if (!store.data.site.name || !Array.isArray(remote)) return [];
    const left = store.siteMerge(remote);
    store.sync();
    return left;
  });
  handle('siteAgain', () => polite.again());
  handle('sitePending', () => store.sitePending());
  handle('siteSent', (id, status) => { store.siteSent(num(id), num(status)); });

  handle('freshDue', (all) => store.freshDue(Date.now(), !!all));
  handle('freshCheck', (id, src, eps) => (Array.isArray(eps) ? store.freshCheck(num(id), String(src), eps.map((e) => ({ s: String(e.s), h: [].concat(e.h).map(String) }))) : []));
  handle('freshClear', (id) => { store.freshClear(num(id)); });
  /** news: [{id, title, eps: [number]}] */
  handle('notify', (news) => {
    if (store.data.settings.notify === false || !Array.isArray(news)) return;
    const what = ({ eps }) => {
      if (eps.length === 1) return /^\d/.test(eps[0]) ? eps[0] + ' серія' : eps[0];
      const row = eps.every((s, i) => i === 0 || Number(s) === Number(eps[i - 1]) + 1);
      return (row ? `${eps[0]}–${eps[eps.length - 1]}` : eps.slice(0, 5).join(', ')) + ' серії';
    };
    const open = (id) => () => { showWindow(); send('open', id); };
    if (news.length > 3) return notify('Нові серії', news.map((x) => x.title).join(', '), open(0));
    for (const x of news) notify('Нова серія', `${x.title}: ${what(x)}`, open(num(x.id)));
  });

  handle('wheel', (w) => {
    if (!Array.isArray(w?.items)) return;
    store.setSetting('wheel', {
      items: w.items.slice(0, 100).map((x) => ({
        id: num(x.id), title: String(x.title).slice(0, 300), url: String(x.url || ''), poster: String(x.poster || ''),
        points: Math.round(clamp(x.points, 1, 100000, 1)), c: Math.round(clamp(x.c, 0, 7, 0)), out: Math.round(clamp(x.out, 0, 1000, 0))
      })),
      points: !!w.points, mode: w.mode === 'once' ? 'once' : 'out', sec: clamp(w.sec, 1, 60, 6), auto: !!w.auto
    });
  });

  handle('quit', () => app.quit());

  handle('friends', () => store.data.friends);
  handle('friendRemove', (name) => { store.friendRemove(String(name)); });
  handle('friendSave', (name, f) => {
    if (!Array.isArray(f?.items)) return;
    store.friendSave(String(name).slice(0, 80), {
      real: String(f.real || '').slice(0, 80), alias: String(f.alias || '').slice(0, 40), t: num(f.t), ts: num(f.ts), looked: num(f.looked), visit: String(f.visit || '').slice(0, 60), at: String(f.at || '').slice(0, 60),
      avatar: String(f.avatar || '').startsWith(BASE + '/') ? String(f.avatar) : '',
      news: (Array.isArray(f.news) ? f.news : []).slice(0, 60).filter((x) => String(x?.url).startsWith(BASE + '/'))
        .map((x) => ({ t: num(x.t), id: num(x.id), title: String(x.title).slice(0, 300), url: String(x.url), poster: String(x.poster || ''), status: num(x.status) })),
      items: f.items.slice(0, 8000).filter((x) => num(x?.id) > 0 && [2, 3, 4].includes(x.status) && String(x.url).startsWith(BASE + '/'))
        .map((x) => ({ id: num(x.id), title: String(x.title).slice(0, 300), url: String(x.url), poster: String(x.poster || ''), status: x.status }))
    });
  });

  handle('version', () => app.getVersion());
  handle('checkUpdate', () => updates.check());
  handle('update', () => updates.install());
  handle('updateState', () => updates.state());

  handle('setting', (k, v) => {
    if (k === 'onClose') { store.setSetting(k, String(v)); setTray(); return; }
    if (k === 'background') {
      store.setSetting(k, !!v);
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!v, args: ['--hidden'] });
      return;
    }
    const allowed = ['notify', 'projector', 'server', 'skip', 'step', 'autoNext', 'rail', 'own', 'findOp', 'from', 'volume', 'quality', 'subs', 'rate'];
    if (!allowed.includes(k)) return;
    if (k === 'from') v = v === 'site' ? 'site' : 'mikai';
    else if (k === 'findOp') v = ['auto', 'button', 'off'].includes(v) ? v : 'auto';
    else if (k === 'rate') v = clamp(v, 0.25, 3, 1);
    else if (k === 'skip') v = Math.round(clamp(v, 10, 300, 85));
    else if (k === 'step') v = Math.round(clamp(v, 1, 120, 10));
    else if (k === 'volume') v = Math.round(clamp(v, 0, 1, 1) * 1e5) / 1e5;
    store.setSetting(k, v);
  });

  handle('sync', async () => { await store.sync(); return store.view(); });
  handle('connect', async (url) => { store.connect(String(url)); await store.sync(); return store.view(); });
  handle('discover', () => discover());

  handle('backup', async () => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Зберегти резервну копію AniTube',
      defaultPath: `anitube-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    await fs.promises.writeFile(r.filePath, JSON.stringify(store.exportSnapshot(), null, 2), 'utf8');
    return { ok: true, filePath: r.filePath };
  });
  handle('restore', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Відновити резервну копію AniTube',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const text = await fs.promises.readFile(r.filePaths[0], 'utf8');
    const counts = store.importSnapshot(JSON.parse(text));
    await store.sync();
    return { ok: true, counts };
  });

  handle('video', async () => (await videoState())?.s ?? null);
  handle('command', command);
  handle('nudge', () => {
    // many players load the video only after a click on the big button in the middle
    if (!guest || guest.isDestroyed()) return;
    const el = webContents.fromId(guest.id);
    if (!el || el.isDestroyed()) return;
    return el.executeJavaScript('[innerWidth,innerHeight]').then(([w, h]) => {
      const at = { x: Math.round(w / 2), y: Math.round(h / 2), button: 'left', clickCount: 1 };
      el.sendInputEvent({ type: 'mouseMove', ...at });
      el.sendInputEvent({ type: 'mouseDown', ...at });
      el.sendInputEvent({ type: 'mouseUp', ...at });
    }).catch(() => {});
  });
  handle('fullscreen', (on) => win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on));
  handle('flushed', () => { finishClose(); });

  setTray();
  if (onClose() === 'quit') startHidden = false; // there would be no way to open it
  createWindow();
  updates.start((state) => send('update', state));
  store.sync();
  setInterval(() => store.sync(), 30000);
  setInterval(() => send('check'), 15 * 60e3);
});

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', async () => {
  // the last minutes of the episode must reach the projector
  if (store) {
    await Promise.race([store.sync(), new Promise((r) => setTimeout(r, 2500))]);
    try { store.saveNow(); } catch (_) {}
  }
  app.quit();
});
