// Everything the program remembers, plus syncing with the home server. No Electron here, so it can be tested alone.
'use strict';
const fs = require('fs');
const dgram = require('dgram');
const os = require('os');

const WILL = 2;
const SEEN = 4;

/** Same number as String.hashCode() on the projector: both sides must name an episode alike. */
function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h);
}

class Store {
  constructor(file, fetchImpl = fetch) {
    this.file = file;
    this.fetch = fetchImpl;
    this.onChange = () => {};
    this.data = { progress: {}, history: {}, source: {}, list: {}, settings: {}, sync: { url: '', id: '', rev: 0, last: 0, pending: {} } };
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const k of Object.keys(this.data)) if (d[k]) this.data[k] = { ...this.data[k], ...d[k] };
    } catch (e) {
      if (e.code !== 'ENOENT') try { fs.renameSync(file, file + '.bad'); } catch (_) {}
    }
    this.busy = null;
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data));
    fs.renameSync(this.file + '.tmp', this.file);
  }
  save() {
    if (!this.timer) this.timer = setTimeout(() => { try { this.saveNow(); } catch (e) { console.error(e); } }, 800);
  }

  mark(k, v, t) {
    if (this.data.sync.url) this.data.sync.pending[k] = { t, v };
    this.save();
  }

  // ---- changes made on this PC
  setProgress(iframe, pos, dur, now = Date.now()) {
    if (!(dur > 0)) return;
    const v = { pos: Math.round(pos), dur: Math.round(dur) };
    this.data.progress[hash(iframe)] = { ...v, t: now };
    this.mark('p:' + hash(iframe), v, now);
  }
  addHistory(a, episode, iframe, now = Date.now()) {
    const v = { id: a.id, title: a.title, url: a.url, poster: a.poster || '', episode, p: hash(iframe) };
    this.data.history[a.url] = { ...v, t: now };
    this.mark('h:' + a.url, v, now);
  }
  removeHistory(url, now = Date.now()) {
    delete this.data.history[url];
    this.mark('h:' + url, { url, gone: true }, now);
  }
  setSource(id, src, now = Date.now()) {
    if (this.data.source[id]?.src === src) return;
    this.data.source[id] = { src, t: now };
    this.mark('s:' + id, { src }, now);
  }
  setList(a, status, now = Date.now()) {
    if (!a.id || (this.data.list[a.id]?.status || 0) === status) return;
    const v = { id: a.id, title: a.title, url: a.url, poster: a.poster || '', status, added: now };
    if (status) this.data.list[a.id] = v; else delete this.data.list[a.id];
    this.mark('l:' + a.id, v, now);
  }
  setSetting(k, v) { this.data.settings[k] = v; this.save(); }

  /** for the window: what it needs to draw */
  view() {
    const { progress, source, list, settings, sync } = this.data;
    const history = Object.values(this.data.history).sort((a, b) => b.t - a.t).slice(0, 60);
    return { progress, source, list, settings, history, sync: { url: sync.url, last: sync.last, error: this.error || '', waiting: Object.keys(sync.pending).length } };
  }

  // ---- sync
  everything() {
    const d = this.data;
    const out = {};
    for (const [h, p] of Object.entries(d.progress)) out['p:' + h] = { t: p.t || 1, v: { pos: p.pos, dur: p.dur } };
    for (const [u, { t, ...v }] of Object.entries(d.history)) out['h:' + u] = { t, v };
    for (const [i, s] of Object.entries(d.source)) out['s:' + i] = { t: s.t || 1, v: { src: s.src } };
    for (const [i, v] of Object.entries(d.list)) out['l:' + i] = { t: v.added || 1, v };
    return out;
  }

  connect(url) {
    this.data.sync = { url: normalize(url), id: '', rev: 0, last: 0, pending: {} };
    this.error = '';
    if (this.data.sync.url) this.data.sync.pending = this.everything();
    this.save();
  }

  apply({ k, t, v }) {
    const d = this.data;
    const id = k.slice(2);
    if (k[0] === 'p') d.progress[id] = { pos: v.pos, dur: v.dur, t };
    else if (k[0] === 'h') { if (v.gone) delete d.history[id]; else d.history[id] = { ...v, t }; }
    else if (k[0] === 's') d.source[id] = { src: v.src, t };
    else if (k[0] === 'l') { if (v.status) d.list[id] = v; else delete d.list[id]; }
  }

  sync() {
    if (!this.data.sync.url) return Promise.resolve(false);
    if (!this.busy) this.busy = this.syncOnce().finally(() => { this.busy = null; });
    return this.busy;
  }

  async syncOnce() {
    const s = this.data.sync;
    const sent = Object.entries(s.pending);
    try {
      const r = await this.fetch(s.url + '/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Anitube-Sync': '1' },
        body: JSON.stringify({ id: s.id, since: s.rev, now: Date.now(), items: sent.map(([k, p]) => ({ k, t: p.t, v: p.v })) }),
        signal: AbortSignal.timeout(6000)
      });
      if (!r.ok) throw new Error('сервер відповів помилкою ' + r.status);
      const body = await r.json();
      if (!body.id || !Array.isArray(body.items)) throw new Error('це не сервер синхронізації');
      if (this.data.sync !== s) return false; // switched to another server meanwhile
      for (const [k, p] of sent) if (s.pending[k] === p) delete s.pending[k];
      let changed = false;
      for (const it of body.items) if (!s.pending[it.k]) { this.apply(it); changed = true; }
      // the server was set up anew: give it all we have
      const lost = s.id && s.id !== body.id;
      if (lost) s.pending = { ...this.everything(), ...s.pending };
      s.id = body.id;
      s.rev = body.rev;
      s.last = Date.now();
      this.error = '';
      this.save();
      if (changed) this.onChange();
      return lost ? this.syncOnce() : true;
    } catch (e) {
      this.error = /fetch|abort|timeout|ECONN|network/i.test(String(e.message)) ? 'Сервер не відповідає' : e.message;
      return false;
    }
  }
}

function normalize(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//.test(u)) u = 'http://' + u;
  if (!/:\d+$/.test(u)) u += ':8377';
  return u;
}

/** Asks the home network where the sync server is. */
function discover(port = 8377, wait = 2500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (v) => { if (!done) { done = true; try { sock.close(); } catch (_) {} resolve(v); } };
    sock.on('error', () => finish(''));
    sock.on('message', (m, from) => {
      const r = /^anitube-sync (\d+)$/.exec(m.toString());
      if (r) finish(`http://${from.address}:${r[1]}`);
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      const to = new Set(['255.255.255.255']);
      for (const list of Object.values(os.networkInterfaces())) for (const i of list) {
        if (i.family !== 'IPv4') continue;
        const ip = i.address.split('.').map(Number), mask = i.netmask.split('.').map(Number);
        to.add(ip.map((b, n) => (b | (~mask[n] & 255))).join('.'));
      }
      for (const a of to) sock.send('anitube-sync?', port, a, () => {});
    });
    setTimeout(() => finish(''), wait);
  });
}

module.exports = { Store, hash, discover, normalize, WILL, SEEN };
