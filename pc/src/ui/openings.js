// Where the opening is in every episode, found by its sound (listen.js). Only for the videos our own player shows.
// The sound comes with the smallest picture there is; the opening once found is remembered, so further episodes cost little.
'use strict';
const Openings = (() => {
  const { RATE, FPS, SIZE, HOP } = listenCore();
  const DEEP = 660; // seconds from the beginning to look through
  const KEEP = 90 * 864e5;

  // ---- memory: 'e:' + address of the episode = {from, to} or {prints}; 'a:' + anime = {known: [prints], miss}
  let base = null;
  const open = () => base ||= new Promise((ok, no) => {
    const r = indexedDB.open('openings', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('all');
    r.onsuccess = () => {
      ok(r.result);
      try { // the old goes away by itself
        const c = r.result.transaction('all', 'readwrite').objectStore('all').openCursor();
        c.onsuccess = () => { const x = c.result; if (!x) return; if (Date.now() - (x.value.t || 0) > KEEP) x.delete(); x.continue(); };
      } catch (_) {}
    };
    r.onerror = () => no(r.error);
  });
  const ask = async (mode, f) => { const d = await open(); return new Promise((ok, no) => { const r = f(d.transaction('all', mode).objectStore('all')); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };
  const get = (k) => ask('readonly', (s) => s.get(k)).catch(() => null);
  const put = (k, v) => ask('readwrite', (s) => s.put({ ...v, t: Date.now() }, k)).catch(() => {});

  // ---- the arithmetic goes on beside the page, so that the video does not stutter
  let worker = null, calls = new Map(), n = 0;
  function work(op, ...args) {
    if (!worker) {
      const text = `const L=(${listenCore})();onmessage=({data:[id,op,args]})=>{try{postMessage([id,op==='pair'?L.pick(L.common(args[0],args[1],{min:45})):L[op](...args)])}catch(e){postMessage([id,null,String(e)])}}`;
      const u = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
      worker = new Worker(u);
      URL.revokeObjectURL(u);
      worker.onmessage = ({ data: [id, r, e] }) => { const c = calls.get(id); calls.delete(id); e ? c.no(new Error(e)) : c.ok(r); };
      worker.onerror = () => { for (const c of calls.values()) c.no(new Error('worker')); calls.clear(); worker = null; };
    }
    return new Promise((ok, no) => { calls.set(++n, { ok, no }); worker.postMessage([n, op, args]); });
  }

  // ---- the sound
  /** The sound track out of an MPEG transport stream, as it is; null = none that we can read. */
  function track(ts) {
    let i = 0, pmt = -1, pid = -1, size = 0;
    const parts = [];
    while (i < ts.length && ts[i] !== 0x47) i++;
    for (; i + 188 <= ts.length; i += 188) {
      if (ts[i] !== 0x47) return null;
      const start = ts[i + 1] & 0x40, id = (ts[i + 1] & 0x1f) << 8 | ts[i + 2], how = ts[i + 3] >> 4 & 3;
      if (!(how & 1)) continue;
      let p = i + 4 + (how & 2 ? 1 + ts[i + 4] : 0);
      const end = i + 188;
      if (p >= end) continue;
      if (id === 0 && start) { p += 1 + ts[p]; for (let q = p + 8; q + 4 <= Math.min(end, p + 3 + ((ts[p + 1] & 15) << 8 | ts[p + 2]) - 4); q += 4) if (ts[q] << 8 | ts[q + 1]) pmt = (ts[q + 2] & 0x1f) << 8 | ts[q + 3]; }
      else if (id === pmt && start) {
        p += 1 + ts[p];
        const stop = Math.min(end, p + 3 + ((ts[p + 1] & 15) << 8 | ts[p + 2]) - 4);
        for (let q = p + 12 + ((ts[p + 10] & 15) << 8 | ts[p + 11]); q + 5 <= stop; q += 5 + ((ts[q + 3] & 15) << 8 | ts[q + 4])) if (pid < 0 && [0x0f, 0x03, 0x04].includes(ts[q])) pid = (ts[q + 1] & 0x1f) << 8 | ts[q + 2];
      } else if (id === pid) {
        if (start) p += 9 + ts[p + 8];
        if (p < end) { parts.push(ts.subarray(p, end)); size += end - p; }
      }
    }
    if (!size) return null;
    const out = new Uint8Array(size);
    let at = 0;
    for (const x of parts) { out.set(x, at); at += x.length; }
    return out;
  }
  async function decode(bytes) {
    const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes.buffer);
    const out = b.getChannelData(0).slice();
    for (let c = 1; c < b.numberOfChannels; c++) { const x = b.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += x[i]; }
    return out;
  }

  const read = async (url, signal, bin) => {
    for (let k = 0; ; k++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return bin ? new Uint8Array(await r.arrayBuffer()) : await r.text();
      } catch (e) { if (signal.aborted || k >= 2) throw e; await new Promise((f) => setTimeout(f, 800)); }
    }
  };
  /** [{url, len}] of the smallest picture */
  async function pieces(iframe, signal) {
    const s = await api.stream(iframe);
    const v = s?.videos.at(-1);
    if (!v || !/\.m3u8(\?|$)/i.test(v.url)) return null;
    let url = v.url, text = await read(url, signal);
    const kinds = [...text.matchAll(/#EXT-X-STREAM-INF:([^\n]*)\n(?:#[^\n]*\n)*([^\n#]+)/g)].map((m) => ({ b: Number((/BANDWIDTH=(\d+)/.exec(m[1]) || [])[1]) || 0, u: m[2].trim() }));
    if (kinds.length) { url = new URL(kinds.sort((a, b) => a.b - b.b)[0].u, url).href; text = await read(url, signal); }
    if (/#EXT-X-MAP|#EXT-X-KEY:(?!METHOD=NONE)|#EXT-X-BYTERANGE/.test(text)) return null;
    return [...text.matchAll(/#EXTINF:([\d.]+)[^\n]*\n(?:#[^\n]*\n)*([^\n#]+)/g)].map((m) => ({ len: Number(m[1]), url: new URL(m[2].trim(), url).href }));
  }

  /** Prints of the beginning of an episode. after(prints so far) may say "enough". */
  async function hear(iframe, signal, after) {
    const all = await pieces(iframe, signal);
    if (!all?.length) return null;
    const total = all.reduce((a, x) => a + x.len, 0), deep = Math.min(DEEP, total * 0.5);
    let out = new Uint32Array(0), rest = new Float32Array(0), at = 0, i = 0;
    while (i < all.length && at < deep) {
      const part = [];
      let len = 0;
      while (i < all.length && len < 40) { part.push(all[i]); len += all[i++].len; }
      const got = [];
      for (let k = 0; k < part.length; k += 3) got.push(...await Promise.all(part.slice(k, k + 3).map((x) => read(x.url, signal, true))));
      const bytes = new Uint8Array(got.reduce((a, x) => a + x.length, 0));
      let p = 0;
      for (const x of got) { bytes.set(x, p); p += x.length; }
      const sound = track(bytes);
      if (!sound) return null;
      const pcm = await decode(sound);
      if (signal.aborted) throw signal.reason;
      // exactly as long as the player thinks it is: otherwise small errors would add up
      const need = Math.round((at + len) * RATE) - Math.round(at * RATE), joined = new Float32Array(rest.length + need);
      joined.set(rest);
      joined.set(pcm.subarray(0, need), rest.length);
      at += len;
      const more = await work('prints', joined);
      const first = out.length ? 1 : 0; // the first print has nothing before it to compare with
      const next = new Uint32Array(out.length + Math.max(0, more.length - first));
      next.set(out);
      next.set(more.subarray(first), out.length);
      out = next;
      rest = joined.slice((more.length - 1) * HOP);
      if (await after?.(out)) break;
    }
    return out;
  }

  // ---- the search
  const same = (list, f) => list.reduce((p, x) => p.then((r) => r || f(x)), Promise.resolve(null));

  /** {from, to} in seconds, null = not found; throws if the sound could not be had */
  async function find(anime, episodes, index, signal) {
    const e = episodes[index], key = 'e:' + e.iframe;
    const mine = await get(key);
    if (mine?.to) return mine;
    const about = await get('a:' + anime) || {};
    const known = about.known || [];
    const look = (P) => same(known, (k) => work('place', k, P));
    let found = null, P = mine?.prints || null;
    if (!P && !known.length && (about.miss || 0) >= 4) return null; // this anime seems to have none
    if (P) found = await look(P);
    else {
      P = await hear(e.iframe, signal, async (sofar) => (found = await look(sofar)));
      if (!P) throw new Error('no sound');
    }
    if (found) { await put(key, found); return found; }
    await put(key, { prints: P });

    let compared = false;
    // nothing known yet: both neighbours; otherwise the opening may have changed, and the next episode will tell
    for (const j of known.length ? [index + 1] : [index + 1, index - 1]) {
      const other = episodes[j];
      if (!other) continue;
      const his = await get('e:' + other.iframe);
      if (his?.to && known.length) continue; // his is a known one, and it is not here
      const Q = his?.prints || await hear(other.iframe, signal);
      if (!Q) continue;
      compared = true;
      const r = await work('pair', P, Q);
      if (!r) { if (!his) await put('e:' + other.iframe, { prints: Q }); continue; }
      const here = { from: r.a, to: r.a + r.len };
      await put('a:' + anime, { known: [P.slice(Math.round(r.a * FPS), Math.round((r.a + r.len) * FPS)), ...known].slice(0, 4), miss: 0 });
      await put(key, here);
      await put('e:' + other.iframe, { from: r.b, to: r.b + r.len });
      return here;
    }
    if (compared && !known.length) await put('a:' + anime, { ...about, miss: (about.miss || 0) + 1 });
    return null;
  }

  // one at a time: the episode on the screen first, whatever was going on before it stops
  let job = null;
  function search(anime, episodes, index) {
    const key = episodes[index].iframe;
    if (job?.key === key) return job.done;
    job?.stop.abort();
    const stop = new AbortController(), mine = job = { key, stop };
    const end = () => { if (job === mine) job = null; };
    mine.done = find(anime, episodes, index, stop.signal);
    mine.done.then(end, end);
    return mine.done;
  }
  return {
    search,
    stop: () => { job?.stop.abort(); job = null; },
    /** the viewer has shown it himself */
    tell: (iframe, from, to) => put('e:' + iframe, { from, to, hand: true }),
    track
  };
})();
