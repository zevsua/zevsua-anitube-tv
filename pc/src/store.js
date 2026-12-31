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

// Titles that only Mikai has carry a number below zero and the address https://mikai.me/anime/<n>. The projector knows them, anitube does not.
// Which title of Mikai is this one of anitube is told to the projector as s:m<anitube id>: servers of any version pass such a key on.
const linkValue = (l) => ({ m: l.m, p: l.p || '' });

class Store {
  constructor(file, fetchImpl = fetch) {
    this.file = file;
    this.fetch = fetchImpl;
    this.onChange = () => {};
    this.error = '';
    this.serverOld = false;
    this.data = {
      progress: {}, history: {}, source: {}, list: {}, opening: {}, settings: {},
      friends: {}, // lists of other people from the site: {name: {t, ts, items}}
      links: {}, // which title of Mikai is this one of anitube: {anitube id: {m, by, t, orig, year, episodes, maybe}}, m = 0: not found
      dub: {}, // the dub chosen last, by its name, the same for both sources: {id: 'kind|studio|player'}
      fresh: {}, // episodes that appeared since the last look, see freshCheck()
      sync: { url: '', id: '', rev: 0, last: 0, pending: {} },
      // account of anitube.in.ua: what is still to be told to the site, and which lists were already brought from it
      site: { name: '', last: 0, brought: [], pending: {} }
    };
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const k of Object.keys(this.data)) if (d[k]) this.data[k] = { ...this.data[k], ...d[k] };
    } catch (e) {
      if (e.code !== 'ENOENT') try { fs.renameSync(file, file + '.bad'); } catch (_) {}
    }
    this.busy = null;
    // before the first start with Mikai everything is put aside, just in case
    if (!this.data.settings.v) {
      try { if (fs.existsSync(file) && !fs.existsSync(file + '.before-2.0')) fs.copyFileSync(file, file + '.before-2.0'); } catch (e) { console.error(e); }
      this.data.settings.v = 2;
    }
    // since 2.0.1 the projector gets the titles of Mikai too: tell it those that were kept back
    if (this.data.settings.v < 3) {
      this.data.settings.v = 3;
      if (this.data.sync.url) for (const [k, p] of Object.entries(this.everything())) if (/^[los]:-|^h:https:\/\/mikai|^s:m/.test(k)) this.data.sync.pending[k] ||= p;
    }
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
  /** manual = marked by hand, not watched: does not count in the statistics */
  setProgress(iframe, pos, dur, now = Date.now(), manual = false) {
    if (!(dur > 0)) return;
    const v = { pos: Math.round(pos), dur: Math.round(dur), ...(manual ? { m: 1 } : {}) };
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
    this.toSite(v);
  }
  /** when the opening of an anime begins and ends, in seconds; null = forget */
  setOpening(id, o, now = Date.now()) {
    if (!id) return;
    if (o) this.data.opening[id] = { a: o.a, b: o.b, auto: o.auto !== false, t: now }; else delete this.data.opening[id];
    this.mark('o:' + id, o ? { a: o.a, b: o.b, auto: o.auto !== false } : { gone: true }, now);
  }
  setSetting(k, v) { this.data.settings[k] = v; this.save(); }

  /** for the window: what it needs to draw */
  view() {
    const { progress, source, list, opening, settings, fresh, sync, site, links, dub } = this.data;
    const history = Object.values(this.data.history).sort((a, b) => b.t - a.t).slice(0, 60);
    return {
      progress, source, list, opening, settings, fresh, history, links, dub,
      sync: { url: sync.url, last: sync.last, error: this.error || '', old: this.serverOld, waiting: Object.keys(sync.pending).length },
      site: { name: site.name, last: site.last, waiting: Object.keys(site.pending).length }
    };
  }

  exportSnapshot() {
    const { progress, history, source, list, opening, settings, links, dub } = this.data;
    return { app: 'anitube-pc', version: 1, exportedAt: Date.now(), progress, history, source, list, opening, settings, links, dub };
  }

  /**
   * Merges an exported snapshot without overwriting newer local records.
   * What is missing here may have been removed after the copy was made. The other devices remember that removal,
   * so a restored record is a new change made now, otherwise it would come back only on this PC.
   */
  importSnapshot(raw, okUrl = (u) => /^https:\/\/(anitube\.in\.ua|mikai\.me\/anime)\//.test(u), now = Date.now()) {
    if (!raw || typeof raw !== 'object') throw new Error('Некоректний файл резервної копії');
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (!isObj(raw.progress) && !isObj(raw.history) && !isObj(raw.list) && !isObj(raw.source) && !isObj(raw.settings)) {
      throw new Error('У файлі немає даних AniTube');
    }
    const counts = { progress: 0, history: 0, list: 0, source: 0 };
    if (isObj(raw.progress)) {
      for (const [k, v] of Object.entries(raw.progress)) {
        if (!/^-?\d+$/.test(k) || !isObj(v) || !(Number(v.dur) > 0)) continue;
        const t = Number(v.t) || 1;
        if (!this.data.progress[k] || t > (this.data.progress[k].t || 0)) {
          const item = { pos: Math.round(Number(v.pos) || 0), dur: Math.round(Number(v.dur)), ...(v.m ? { m: 1 } : {}) };
          this.data.progress[k] = { ...item, t };
          this.mark('p:' + k, item, t);
          counts.progress++;
        }
      }
    }
    if (isObj(raw.history)) {
      for (const [u, v] of Object.entries(raw.history)) {
        if (!isObj(v) || !v.title || v.url !== u || !okUrl(u)) continue;
        const lost = !this.data.history[u];
        const t = Number(v.t) || 1;
        if (!this.data.history[u] || t > (this.data.history[u].t || 0)) {
          const { t: _t, ...rest } = v;
          this.data.history[u] = { ...rest, t };
          this.mark('h:' + u, rest, lost ? now : t);
          counts.history++;
        }
      }
    }
    if (isObj(raw.source)) {
      for (const [id, v] of Object.entries(raw.source)) {
        if (!/^\d+$/.test(id) || !isObj(v) || typeof v.src !== 'string') continue;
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
        if (!isObj(v) || Number(id) !== v.id || !v.title || ![2, 3, 4].includes(v.status) || !okUrl(String(v.url))) continue;
        const added = Number(v.added) || 0; // 0 = brought from the site, which does not tell the date
        const here = this.data.list[id];
        if (!here || added > (here.added || 0)) {
          const item = { id: v.id, title: String(v.title), url: v.url, poster: String(v.poster || ''), status: v.status, added };
          this.data.list[id] = item;
          this.mark('l:' + id, item, here ? added : now);
          this.toSite(item);
          counts.list++;
        }
      }
    }
    if (isObj(raw.opening)) {
      for (const [id, v] of Object.entries(raw.opening)) {
        if (/^\d+$/.test(id) && isObj(v) && v.b > v.a && v.a >= 0 && !this.data.opening[id]) this.setOpening(Number(id), v, now);
      }
    }
    for (const k of ['links', 'dub']) if (isObj(raw[k])) {
      for (const [id, v] of Object.entries(raw[k])) {
        const ok = k === 'dub' ? typeof v === 'string' : isObj(v) && Number.isInteger(v.m);
        if (/^-?\d+$/.test(id) && ok && !(k === 'links' ? this.data.links[id]?.m : this.data.dub[id])) this.data[k][id] = v;
      }
    }
    if (isObj(raw.settings)) {
      for (const k of ['skip', 'step', 'autoNext', 'rail', 'own', 'findOp', 'from', 'volume', 'quality', 'subs', 'rate']) {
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
    for (const [h, p] of Object.entries(d.progress)) out['p:' + h] = { t: p.t || 1, v: { pos: p.pos, dur: p.dur, ...(p.m ? { m: 1 } : {}) } };
    for (const [u, { t, ...v }] of Object.entries(d.history)) out['h:' + u] = { t, v };
    for (const [i, s] of Object.entries(d.source)) out['s:' + i] = { t: s.t || 1, v: { src: s.src } };
    for (const [i, v] of Object.entries(d.list)) out['l:' + i] = { t: v.added || 1, v };
    for (const [i, { t, ...v }] of Object.entries(d.opening)) out['o:' + i] = { t: t || 1, v };
    for (const [i, l] of Object.entries(d.links)) if (l.m || l.by === 'hand') out['s:m' + i] = { t: l.t || 1, v: linkValue(l) };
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
    if (k[0] === 'p') d.progress[id] = { pos: v.pos, dur: v.dur, t, ...(v.m ? { m: 1 } : {}) };
    else if (k[0] === 'h') { if (v.gone) delete d.history[id]; else d.history[id] = { ...v, t }; }
    else if (/^s:m\d+$/.test(k)) { // from another PC
      const i = id.slice(1);
      if (Number.isInteger(v.m) && v.m > 0 && !d.links[i]?.m) d.links[i] = { m: v.m, by: 'sync', p: String(v.p || ''), t };
    } else if (k[0] === 's') {
      const src = String(v.src || '');
      d.source[id] = { src, t };
      if (src.includes('|')) d.dub[id] = src; else delete d.dub[id]; // the projector chose another dub
    }
    else if (k[0] === 'o') { if (v.gone) delete d.opening[id]; else d.opening[id] = { a: v.a, b: v.b, auto: v.auto !== false, t }; }
    else if (k[0] === 'l') {
      const was = d.list[id]?.status || 0;
      if (v.status) d.list[id] = v; else delete d.list[id];
      // the projector is a guest here: this PC passes its changes on to the site
      if (was !== (v.status || 0)) this.toSite({ ...v, id: Number(id) });
    }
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
      this.serverOld = !(body.v >= 2);
      // an old server throws the openings away: keep them until it is updated
      for (const [k, p] of sent) if (s.pending[k] === p && !(this.serverOld && k[0] === 'o')) delete s.pending[k];
      let changed = false;
      for (const it of body.items) if (!s.pending[it.k]) { this.apply(it); changed = true; }
      if (changed) this.adoptKnown();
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

Object.assign(Store.prototype, {
  // ---- friends
  friendSave(name, f) { this.data.friends[name] = f; this.save(); },
  friendRemove(name) { delete this.data.friends[name]; this.save(); },

  // ---- new episodes of what is being watched
  /**
   * src: which dub was looked at, eps: its episodes in all players [{s: number, h: [hashes]}]. Returns the ones that were not there before.
   * By numbers, not by count: the site has gaps and fills them later.
   * The first look and another dub only set the starting point.
   */
  freshCheck(id, src, eps, now = Date.now()) {
    const f = this.data.fresh[id];
    this.save();
    if (!f || f.src !== src) { this.data.fresh[id] = { src, known: eps.map((e) => e.s), eps: [], t: now, chg: now }; return []; }
    f.t = now;
    const added = eps.filter((e) => !f.known.includes(e.s));
    // an episode marked as new may appear in one more player
    for (const e of f.eps) e.h = eps.find((x) => x.s === e.s)?.h || e.h;
    if (!added.length) return [];
    f.known.push(...added.map((e) => e.s)); // what disappears from the site for a while stays known
    f.chg = now;
    f.eps = f.eps.concat(added).slice(-50);
    return added;
  },
  freshClear(id) { if (this.data.fresh[id]) { this.data.fresh[id].eps = []; this.save(); } },
  /** ids that are worth a look now: often while episodes keep coming, rarely when nothing has changed for long */
  freshDue(now = Date.now(), all = false) {
    const { list, fresh } = this.data;
    for (const id of Object.keys(fresh)) if (list[id]?.status !== 3) { delete fresh[id]; this.save(); }
    return Object.values(list).filter((x) => x.status === 3 && x.url).filter((x) => {
      const f = fresh[x.id];
      return all || !f || now - f.t > (now - f.chg < 30 * 864e5 ? 115 * 60e3 : 12 * 3600e3);
    }).map((x) => x.id);
  },

  // ---- Mikai
  /** {anitube id: {m, ...}} */
  link(found, now = Date.now()) {
    for (const [id, v] of Object.entries(found)) {
      const was = this.data.links[id], l = { ...v, t: now };
      if (l.m && !l.p && was?.m === l.m && was.p) l.p = was.p;
      this.data.links[id] = l;
      if ((l.m || l.by === 'hand' || was?.m) && !(was?.told && was.m === l.m && was.p === l.p)) { l.told = 1; this.mark('s:m' + id, linkValue(l), now); } else if (was?.told && was.m === l.m) l.told = 1;
    }
    this.save();
  },
  /** What the projector took from Mikai, while here it is known which title of anitube that is. */
  adoptKnown() {
    const d = this.data, byMikai = new Map(Object.entries(d.links).filter(([, l]) => l.m).map(([id, l]) => [l.m, Number(id)]));
    const here = (id) => d.list[id] || Object.values(d.history).find((h) => h.id === id);
    for (const id of new Set([...Object.values(d.list), ...Object.values(d.history)].map((x) => x.id).filter((x) => x < 0))) {
      const a = here(byMikai.get(-id));
      if (a) this.adopt(id, { id: a.id, url: a.url, title: a.title });
    }
  },
  setDub(id, text) { if (id && this.data.dub[id] !== text) { this.data.dub[id] = text; this.save(); } },
  /** A title taken from Mikai (id below zero) turned out to be there on anitube too: from now on it goes under the number of anitube. */
  adopt(id, a, now = Date.now()) {
    const d = this.data, was = d.list[id];
    if (d.links[a.id]?.m !== -id) this.link({ [a.id]: { m: -id, by: 'found' } }, now);
    if (was) {
      delete d.list[id];
      this.mark('l:' + id, { ...was, status: 0, added: now }, now);
      if (!d.list[a.id]) {
        const v = { ...was, id: a.id, url: a.url, title: a.title };
        d.list[a.id] = v;
        this.mark('l:' + a.id, v, now);
        this.toSite(v);
      }
    }
    const old = Object.entries(d.history).find(([, h]) => h.id === id);
    if (old) {
      const { t, ...h } = old[1], v = { ...h, id: a.id, url: a.url, title: a.title };
      delete d.history[old[0]];
      this.mark('h:' + old[0], { url: old[0], gone: true }, now);
      if (!(d.history[a.url]?.t > t)) { d.history[a.url] = { ...v, t }; this.mark('h:' + a.url, v, t); }
    }
    for (const k of ['opening', 'fresh', 'dub']) if (d[k][id]) { d[k][a.id] ||= d[k][id]; delete d[k][id]; }
    for (const x of d.settings.wheel?.items || []) if (x.id === id) Object.assign(x, { id: a.id, url: a.url });
    this.save();
    this.onChange();
  },

  // ---- account of the site
  toSite(v) {
    if (!this.data.site.name || !(v.id > 0)) return;
    this.data.site.pending[v.id] = { status: v.status || 0, url: v.url || '' };
    this.save();
  },
  siteLogin(name) {
    const pending = {};
    for (const v of Object.values(this.data.list)) if (v.id > 0) pending[v.id] = { status: v.status, url: v.url, offline: true };
    this.data.site = { name, last: 0, brought: [], pending };
    this.save();
  },
  siteLogout() {
    this.data.site = { name: '', last: 0, brought: [], pending: {} };
    this.save();
  },
  /**
   * Joins the lists with the ones read from the site, returns what the site has to be told.
   * Never removes anything here: a half-loaded page must not wipe the lists.
   */
  siteMerge(remote, now = Date.now()) {
    const { list, site } = this.data;
    const byId = new Map(remote.filter((r) => r.id && [2, 3, 4].includes(r.status)).map((r) => [r.id, r]));
    let changed = 0;
    const put = (r, added) => {
      const v = { id: r.id, title: r.title, url: r.url, poster: r.poster || list[r.id]?.poster || '', status: r.status, added };
      list[r.id] = v;
      this.mark('l:' + r.id, v, now);
      changed++;
    };
    for (const [id, p] of Object.entries(site.pending)) {
      const r = byId.get(Number(id));
      if ((r?.status || 0) === p.status) delete site.pending[id];
      else if (p.offline && r && r.status > p.status) { delete site.pending[id]; put(r, list[id]?.added || 0); }
    }
    for (const r of byId.values()) {
      if (site.pending[r.id]) continue;
      const here = list[r.id];
      if (!here) put(r, site.brought.includes(r.status) ? now : 0);
      else if (here.status !== r.status) put(r, now);
    }
    site.brought = [2, 3, 4];
    site.last = now;
    this.save();
    if (changed) this.onChange();
    return this.sitePending();
  },
  sitePending() { return Object.entries(this.data.site.pending).map(([id, p]) => ({ id: Number(id), status: p.status, url: p.url })); },
  siteSent(id, status) {
    if (this.data.site.pending[id]?.status === status) { delete this.data.site.pending[id]; this.save(); }
  },

  // ---- the projector
  async cast(cmd) {
    const url = this.data.sync.url;
    if (!url) return { error: 'Спершу підключи сервер у налаштуваннях' };
    await this.sync(); // the place in the episode goes first
    if (this.serverOld) return { error: 'Онови сервер синхронізації, цей ще не вміє відкривати серії на проекторі' };
    try {
      const r = await this.fetch(url + '/cast', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Anitube-Sync': '1' }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(9000)
      });
      if (!r.ok) throw new Error();
      return { ok: !!(await r.json()).delivered };
    } catch (_) { return { error: 'Сервер не відповідає' }; }
  }
});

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
