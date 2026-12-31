// Where the titles and the episodes come from: Mikai first, anitube when Mikai is silent or does not have it (or the other way, as set).
'use strict';
const Source = (() => {
  const primary = () => (setting('from', 'mikai') === 'site' ? 'site' : 'mikai');
  const linked = (id) => (id < 0 ? (id > -1e7 ? -id : 0) : S.links[id]?.m || 0); // numbers like -1767… are lines typed into the wheel
  let down = 0; // Mikai did not answer: until when to go straight to anitube

  // ---- cards of Mikai under the numbers of anitube, where they are known
  let known = null, knownOf = null;
  function back() {
    if (knownOf !== S.links) { knownOf = S.links; known = new Map(Object.entries(S.links).filter(([, l]) => l.m).map(([id, l]) => [l.m, Number(id)])); }
    return known;
  }
  const byId = (id) => S.list[id] || S.history.find((h) => h.id === id) || S.links[id];
  function own(a) {
    if (!a?.mikai) return a;
    const id = back().get(a.mikai), here = id && byId(id);
    return here?.url ? { ...a, id, url: here.url } : a;
  }

  /** one source, and if it fails, the other */
  async function either(mikai, site) {
    const a = { mikai, site }, one = primary(), two = one === 'mikai' ? 'site' : 'mikai';
    if (one === 'mikai' && Date.now() < down) { try { return await site(); } catch (_) { return mikai(); } }
    try { return await a[one](); } catch (e) {
      if (one === 'mikai') down = Date.now() + 60000;
      try { return await a[two](); } catch (_) { throw e; }
    }
  }
  const cards = (f) => async () => (await f()).map(own);

  const latest = (n) => either(cards(() => Mikai.latest(n)), () => Site.latest(n));
  const fresh = (n) => either(cards(() => Mikai.fresh(n)), async () => (await Site.latest(1)).slice(0, n));
  const season = (tag, sort) => either(cards(() => Mikai.season(tag, sort)), () => Site.season(tag, sort));
  const search = (q, n) => either(cards(async () => {
    const r = await Mikai.search(q, n);
    if (!r.length && n === 1) { const s = await Site.search(q, n).catch(() => []); return s; } // rare things are only there
    return r;
  }), () => Site.search(q, n));

  // the two have different genres: the names join them
  const siteGenre = (name) => Site.GENRES.find(([, t]) => t === name)?.[0];
  const SAME = { Музика: 'Музичний', Трилер: 'Триллер' };
  const GENRES = () => (primary() === 'mikai' ? Mikai.GENRES : Site.GENRES).map(([, t]) => t);
  const browse = (o, n) => either(
    cards(() => { const g = o.genres.map((t) => Mikai.GENRES.find(([, x]) => x === t)?.[0]); if (g.includes(undefined)) throw new Error('Такого жанру тут немає'); return Mikai.browse({ ...o, genres: g }, n); }),
    () => Site.browse({ ...o, genres: o.genres.map((t) => siteGenre(SAME[t] || t)).filter(Boolean) }, n));

  // ---- one title
  /** The title of Mikai for one of anitube, asked at once when somebody opens it. 0 = not there or not sure. */
  async function link(a) {
    if (linked(a.id) || !(a.id > 0) || !a.title) return linked(a.id);
    const l = S.links[a.id];
    if (l && (l.by === 'hand' || Date.now() - l.t < 864e5)) return 0;
    const names = Match.read(a.title).names.map((n) => n.replace(/#\d+$/, ''));
    const list = await Mikai.find(names[0].length > 2 ? String(a.title).split(/\s\/\s|\(/)[0].trim() : a.title);
    const r = Match.look({ title: a.title, orig: l?.orig }, new Match.Index(list));
    const v = r.id ? { m: r.id, by: r.by, p: list.find((x) => x.ids.mikai === r.id)?.poster } : { m: 0, by: '', orig: l?.orig, read: l?.read, maybe: r.maybe };
    S.links[a.id] = { ...v, t: Date.now() };
    knownOf = null;
    await api.link({ [a.id]: v });
    return v.m;
  }
  const dress = (d, a) => ({ ...d, id: a.id, url: a.url, title: a.title || d.title, series: d.series.map(own), similar: d.similar.map(own) });
  async function fromMikai(a, f) {
    const id = await link(a);
    if (!id) throw new Error('HTTP 404');
    return dress(await f(id), a);
  }
  async function details(a) {
    const site = async () => { if (!(a.id > 0)) throw new Error('HTTP 404'); return { ...(await Site.details(a.url)), from: 'site' }; };
    if (primary() === 'site') {
      try { return await site(); } catch (e) { try { return await fromMikai(a, Mikai.details); } catch (_) { throw e; } }
    }
    let d = null, bad = null;
    try { d = await fromMikai(a, Mikai.details); } catch (e) { bad = e; }
    if (d?.sources.length) return d;
    // nothing to watch there: licensed, or only the site has it
    try { const s = await site(); return d ? { ...d, sources: s.sources, from: 'site' } : s; } catch (e) { if (d) return d; throw a.id > 0 && /404/.test(bad?.message) ? e : bad || e; }
  }
  const brief = (a) => either(() => fromMikai(a, Mikai.brief), () => { if (!(a.id > 0)) throw new Error('HTTP 404'); return Site.brief(a.url); });

  /** What is being watched and has just got an episode: one question about everything at once. */
  let asked = 0;
  async function hot() {
    if (primary() !== 'mikai') return [];
    const since = asked || Date.now() - 2 * 3600e3, now = Date.now();
    try {
      const got = await Mikai.updated(since);
      asked = now - 60000;
      return Object.values(S.list).filter((x) => x.status === WATCH && got.has(linked(x.id))).map((x) => x.id);
    } catch (_) { return []; }
  }

  // ---- the lists: which of them are which
  /** Everything known by the number of anitube, the own things first. */
  function wanted() {
    const out = new Map();
    const put = (x, mine) => { if (x.id > 0 && x.title && x.url && !out.has(x.id)) out.set(x.id, { id: x.id, title: x.title, url: x.url, mine }); };
    Object.values(S.list).forEach((x) => put(x, true));
    S.history.forEach((x) => put(x, true));
    if (typeof F !== 'undefined') for (const f of Object.values(F)) f.items.forEach((x) => put(x, false));
    return [...out.values()];
  }
  const state = { run: null, text: '' };
  const say = (t) => { state.text = t; const e = $('#linkState'); if (e) e.textContent = linkText(); };
  function linkText() {
    const all = wanted().filter((x) => x.mine), yes = all.filter((x) => linked(x.id)).length;
    return state.text || (all.length ? `Знайдено в Mikai: ${yes} з ${all.length}.` : '');
  }
  /** those that a person has to look at: several titles fit */
  const doubts = () => wanted().filter((x) => x.mine && !linked(x.id) && S.links[x.id]?.maybe?.length);
  /** and those that were not found at all: either Mikai has another name for them or does not have them */
  const lost = () => wanted().filter((x) => { const l = S.links[x.id]; return x.mine && l && !l.m && l.by !== 'hand' && !l.maybe?.length; });
  /** What to show for a title that nothing was found for: by the original name, by the name, by its rare words. */
  async function guess(x) {
    const l = S.links[x.id], name = String(x.title).split(/\s\/\s|\(/)[0].trim();
    if (l?.maybe?.length) { const near = await Mikai.some(l.maybe); if (near.length) return { q: l.orig || name, list: near }; }
    for (const q of [l?.orig, name].filter(Boolean)) { const list = await Mikai.search(q); if (list.length) return { q, list }; }
    const words = [...new Set(Match.plain(name).split(' '))].filter((w) => w.length > 5).sort((a, b) => b.length - a.length).slice(0, 5), out = [];
    for (const q of words) { const list = await Mikai.search(q); if (list.length && list.length < 40) out.push({ q, list }); }
    return out.sort((a, b) => a.list.length - b.list.length)[0] || { q: name, list: [] };
  }

  /** Quietly, after the start: the whole catalogue of names is read once, the rest is arithmetic. */
  function linkAll() {
    return state.run ||= (async () => {
      const old = 7 * 864e5, now = Date.now();
      // what the rules before 2.0.1 joined by the name is looked at once more
      const again = setting('links', 0) < 2;
      const todo = wanted().filter((x) => { const l = S.links[x.id]; return !l || (again && l.by !== 'hand') || (!l.m && l.by !== 'hand' && now - l.t > old); });
      if (todo.length) {
        say('Шукаю твої аніме в Mikai…');
        const all = await Mikai.index((p) => say(`Шукаю твої аніме в Mikai… ${Math.round(p * 100)}%`));
        const index = new Match.Index(all), poster = new Map(all.map((x) => [x.ids.mikai, x.poster]));
        const found = {};
        for (const x of todo) {
          const l = S.links[x.id], r = Match.look({ title: x.title, orig: l?.orig }, index);
          if (l?.m && (l.by !== 'name' || l.m === r.id)) found[x.id] = { ...l, p: poster.get(l.m) }; // proved in another way, or the same again
          else found[x.id] = r.id ? { m: r.id, by: r.by, p: poster.get(r.id) } : { m: 0, by: '', orig: l?.orig, read: l?.read, maybe: r.maybe };
        }
        await api.link(found);
        if (again) { S.settings.links = 2; await api.setting('links', 2); }
        await reload();
        // the names did not tell: the page of anitube knows the original name, the year and the number of episodes
        // (few at a time, the next ones in six hours: the site does not like many requests)
        const rest = wanted().filter((x) => x.mine && !linked(x.id) && !S.links[x.id]?.read).slice(0, 60);
        let bad = 0, i = 0;
        for (const x of rest) {
          say(`Дивлюсь оригінальні назви: ${++i} з ${rest.length}`);
          try {
            const b = await Site.brief(x.url), l = S.links[x.id];
            let r = Match.look({ title: x.title, orig: b.orig, year: Number(b.year) || 0, episodes: Number(/з (\d+)/.exec(b.episodes)?.[1]) || 0 }, index);
            if (!r.id && r.maybe.length) r = await bySound(x, r);
            const v = r.id ? { m: r.id, by: r.by, orig: b.orig, p: poster.get(r.id) } : { m: 0, by: '', orig: b.orig, read: 1, maybe: r.maybe.length ? r.maybe : l?.maybe };
            S.links[x.id] = { ...v, t: Date.now() };
            await api.link({ [x.id]: v });
            bad = 0;
          } catch (e) { if (/не пускає|403|429/.test(e.message) || ++bad >= 3) break; }
          await pause(8000);
        }
      }
    })().catch(() => {}).finally(async () => { state.run = null; knownOf = null; say(''); await reload(); drawNav(); });
  }
  /** Several fit: the same episodes at Ashdi mean the same anime. */
  async function bySound(x, r) {
    const videos = (sources) => new Set(sources.flatMap((s) => s.episodes.map((e) => /ashdi\.vip\/vod\/(\d+)/.exec(e.iframe)?.[1]).filter(Boolean)));
    const here = videos((await Site.details(x.url)).sources);
    if (here.size) for (const id of r.maybe.slice(0, 4)) for (const v of videos((await Mikai.details(id)).sources)) if (here.has(v)) return { id, by: 'ashdi' };
    return r;
  }

  /** A title taken from Mikai into a list: which one is it on anitube? Only for those who are signed in there. */
  const tried = new Set();
  async function adoptAll() {
    for (const x of Object.values(S.list).filter((v) => v.id < 0 && !tried.has(v.id)).slice(0, 5)) {
      tried.add(x.id);
      const real = (await Mikai.brief(-x.id)), one = new Match.Index([{ ids: { mikai: -x.id }, titles: { ua: real.title, original: real.orig }, year: real.year, format: real.format, episodes: real.count.total }]);
      const hit = (await Site.search(x.title.split(/\s\/\s|\(/)[0].trim())).find((c) => Match.look({ title: c.title }, one).id);
      if (hit) await api.adopt(x.id, { id: hit.id, url: hit.url, title: hit.title });
      await pause(1500);
    }
  }

  return { primary, linked, own, latest, fresh, season, search, browse, GENRES, details, brief, linkAll, linkText, doubts, lost, guess, adoptAll, hot, busy: () => !!state.run, forget: () => { knownOf = null; down = 0; } };
})();
