// Everything the program remembers, plus syncing with the home server. No Electron here, so it can be tested alone.
'use strict';
const fs = require('fs');
const dgram = require('dgram');
const os = require('os');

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
    this.error = '';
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

  exportSnapshot() {
    const { progress, history, source, list, settings } = this.data;
    return { app: 'anitube-pc', version: 1, exportedAt: Date.now(), progress, history, source, list, settings };
  }

  /** Merges an exported snapshot without overwriting newer local records. */
  importSnapshot(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('Некоректний файл резервної копії');
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (!isObj(raw.progress) && !isObj(raw.history) && !isObj(raw.list) && !isObj(raw.source) && !isObj(raw.settings)) {
      throw new Error('У файлі немає даних AniTube');
    }
    const counts = { progress: 0, history: 0, list: 0, source: 0 };
    if (isObj(raw.progress)) {
      for (const [k, v] of Object.entries(raw.progress)) {
        if (!isObj(v) || !(Number(v.dur) > 0)) continue;
        const t = Number(v.t) || 1;
        if (!this.data.progress[k] || t > (this.data.progress[k].t || 0)) {
          const item = { pos: Math.round(Number(v.pos) || 0), dur: Math.round(Number(v.dur)) };
          this.data.progress[k] = { ...item, t };
          this.mark('p:' + k, item, t);
          counts.progress++;
        }
      }
    }
    if (isObj(raw.history)) {
      for (const [u, v] of Object.entries(raw.history)) {
        if (!isObj(v) || !v.url || !v.title) continue;
        const t = Number(v.t) || 1;
        if (!this.data.history[u] || t > (this.data.history[u].t || 0)) {
          const { t: _t, ...rest } = v;
          this.data.history[u] = { ...rest, t };
          this.mark('h:' + u, rest, t);
          counts.history++;
        }
      }
    }
    if (isObj(raw.source)) {
      for (const [id, v] of Object.entries(raw.source)) {
        if (!isObj(v) || typeof v.src !== 'string') continue;
        const t = Number(v.t) || 1;
        if (!this.data.source[id] || t > (this.data.source[id].t || 0)) {
          this.data.source[id] = { src: v.src, t };
          this.mark('s:' + id, { src: v.src }, t);
          counts.source++;
        }
      }
    }
    if (isObj(raw.list)) {
      for (const [id, v] of Object.entries(raw.list)) {
        if (!isObj(v) || !v.id || !v.title || !v.url) continue;
        const added = Number(v.added) || 1;
        if (!this.data.list[id] || added > (this.data.list[id].added || 0)) {
          this.data.list[id] = { ...v, added };
          this.mark('l:' + id, this.data.list[id], added);
          counts.list++;
        }
      }
    }
    if (isObj(raw.settings)) {
      for (const k of ['skip', 'step', 'autoNext', 'rail', 'own', 'volume', 'quality', 'subs', 'rate']) {
        if (raw.settings[k] !== undefined && this.data.settings[k] === undefined) this.data.settings[k] = raw.settings[k];
      }
    }
    this.saveNow();
    this.onChange();
    return counts;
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
    const prevError = this.error || '';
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
      if (changed || prevError !== '' || sent.length > 0) this.onChange();
      return lost ? this.syncOnce() : true;
    } catch (e) {
      this.error = /fetch|abort|timeout|ECONN|network/i.test(String(e.message)) ? 'Сервер не відповідає' : e.message;
      if (this.error !== prevError) this.onChange();
      return false;
    }
  }
}

function normalize(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try {
    const parsed = new URL(u);
    if (!parsed.port && parsed.protocol === 'http:' && (parsed.pathname === '/' || parsed.pathname === '')) {
      parsed.port = '8377';
    }
    return parsed.href.replace(/\/+$/, '');
  } catch (_) {
    return u;
  }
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
      try { sock.setBroadcast(true); } catch (_) { return finish(''); }
      const to = new Set(['255.255.255.255']);
      for (const list of Object.values(os.networkInterfaces())) {
        if (!list) continue;
        for (const i of list) {
          if (i.family !== 'IPv4' || i.internal || !i.netmask) continue;
          const ip = i.address.split('.').map(Number), mask = i.netmask.split('.').map(Number);
          to.add(ip.map((b, n) => (b | (~mask[n] & 255))).join('.'));
        }
      }
      for (const a of to) {
        try { sock.send('anitube-sync?', port, a, () => {}); } catch (_) {}
      }
    });
    setTimeout(() => finish(''), wait);
  });
}

module.exports = { Store, hash, discover, normalize };
