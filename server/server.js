// Синхронізація AniTube між проектором і ПК. Без залежностей, лише Node.js.
// Працює тільки в домашній мережі: не відкривай цей порт на роутері.
'use strict';
const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8377);
const FILE = process.env.DATA || path.join(__dirname, 'data.json');
const VERSION = 2; // 2: openings and "open on the projector"
const KEY = /^[phslo]:.{1,400}$/; // progress, history, source (dub), list, opening
const MAX_BODY = 8 * 1024 * 1024;
const MAX_VALUE = 4096;
const MAX_KEYS = 100000;

let state = { id: crypto.randomUUID(), rev: 0, items: {} };
try {
  const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (s && s.id && s.items) state = s;
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error('Файл даних пошкоджено, починаю новий:', e.message);
    try { fs.renameSync(FILE, FILE + '.bad'); } catch (_) {}
  }
}

let timer = null;
function saveNow() {
  clearTimeout(timer);
  timer = null;
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(state));
  fs.renameSync(FILE + '.tmp', FILE);
}
function saveSoon() {
  if (!timer) timer = setTimeout(() => { try { saveNow(); } catch (e) { console.error('Не вдалося зберегти:', e.message); } }, 1500);
}

/** The newest change of every key wins. Device clocks may be wrong, so times are moved to the server clock. */
function sync(req) {
  const now = Date.now();
  const shift = Number.isFinite(req.now) ? now - req.now : 0;
  const since = req.id === state.id && Number.isFinite(req.since) ? req.since : 0;
  const mine = new Set();
  let size = Object.keys(state.items).length;
  for (const it of Array.isArray(req.items) ? req.items : []) {
    if (!it || typeof it.k !== 'string' || !KEY.test(it.k) || !it.v || typeof it.v !== 'object') continue;
    if (JSON.stringify(it.v).length > MAX_VALUE) continue;
    // tiny times mean "old, date unknown" and must stay old
    const t = it.t > 1e11 ? Math.min(now, it.t + shift) : Math.max(1, Number(it.t) || 1);
    const cur = Object.prototype.hasOwnProperty.call(state.items, it.k) ? state.items[it.k] : null;
    if (cur && cur.t > t) continue;
    mine.add(it.k);
    if (cur && JSON.stringify(cur.v) === JSON.stringify(it.v)) continue;
    if (!cur && ++size > MAX_KEYS) continue;
    state.items[it.k] = { t, v: it.v, rev: ++state.rev };
  }
  if (mine.size) saveSoon();
  const items = [];
  for (const k of Object.keys(state.items)) {
    const c = state.items[k];
    if (c.rev > since && !mine.has(k)) items.push({ k, t: c.t > 1e11 ? c.t - shift : c.t, v: c.v });
  }
  return { v: VERSION, id: state.id, rev: state.rev, items };
}

// ---- "open on the projector". The projector keeps a request open while AniTube is on its screen,
// so a command reaches it at once. Nothing is stored: a command nobody takes in a few seconds is dropped.
const waiting = new Set();
let parked = null;

function deliver(cmd) {
  let ok = false;
  for (const w of waiting) { w.done(cmd); ok = true; break; }
  return ok;
}
function wait(res, send) {
  const w = {};
  const end = () => { clearTimeout(w.timer); waiting.delete(w); };
  w.done = (cmd) => { end(); send(200, JSON.stringify({ v: VERSION, cmd: cmd || null })); };
  w.timer = setTimeout(() => w.done(null), 25000);
  res.on('close', end);
  for (const old of [...waiting]) old.done(null); // one screen: the newest request is the live one
  waiting.add(w);
  if (parked) { const p = parked; parked = null; clearTimeout(p.timer); w.done(p.cmd); p.answer(true); }
}
function cast(cmd, send) {
  const answer = (delivered) => send(200, JSON.stringify({ v: VERSION, delivered }));
  if (deliver(cmd)) return answer(true);
  if (parked) { clearTimeout(parked.timer); parked.answer(false); }
  // the projector may be between two requests right now
  parked = { cmd, answer, timer: setTimeout(() => { parked = null; answer(false); }, 5000) };
}

const server = http.createServer((req, res) => {
  const send = (code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  if (req.method === 'GET' && req.url === '/') {
    return send(200, `AniTube sync працює. Записів: ${Object.keys(state.items).length}\n`, 'text/plain; charset=utf-8');
  }
  // the header can't be sent by a web page of another site, so sites in a browser can't touch the data
  if (req.method !== 'POST' || !['/sync', '/wait', '/cast'].includes(req.url) || req.headers['x-anitube-sync'] !== '1') return send(404, '{}');
  const parts = [];
  let len = 0;
  req.on('data', (c) => {
    len += c.length;
    if (len > MAX_BODY) { send(413, '{}'); req.destroy(); } else parts.push(c);
  });
  req.on('end', () => {
    if (len > MAX_BODY) return;
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) { return send(400, '{}'); }
    if (!body || typeof body !== 'object') return send(400, '{}');
    if (req.url === '/wait') return wait(res, send);
    if (req.url === '/cast') return len > 16384 ? send(413, '{}') : cast(body, send);
    send(200, JSON.stringify(sync(body)));
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`AniTube sync: порт ${PORT}, дані ${FILE}`));

// Devices find the server by themselves: they ask the whole network and we answer.
const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', (m, from) => {
  if (m.toString() === 'anitube-sync?') udp.send(`anitube-sync ${PORT}`, from.port, from.address);
});
udp.on('error', (e) => console.error('Пошук у мережі не працює:', e.message));
udp.bind(PORT);

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { try { if (timer) saveNow(); } catch (_) {} process.exit(0); });
