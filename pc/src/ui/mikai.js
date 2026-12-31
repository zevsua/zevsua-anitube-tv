// The open catalogue of mikai.me, turned into the same shapes that site.js gives.
'use strict';
const Mikai = (() => {
  let ask = null; // (path) => {result, pages}
  const URL_OF = 'https://mikai.me/anime/';
  const SEASONS = { Зима: 'winter', Весна: 'spring', Літо: 'summer', Осінь: 'autumn' };
  const PLAYERS = { ashdi: 'Ashdi', moon: 'Moon', fenix: 'Fenix', tortuga: 'Tortuga' };
  const ORDER = ['ashdi', 'moon', 'fenix', 'tortuga'];
  const GENRES = [['action', 'Бойовик'], ['slice of life', 'Буденність'], ['mystery', 'Детектив'], ['drama', 'Драма'], ['ecchi', 'Еччі'], ['horror', 'Жахи'], ['isekai', 'Ісекай'], ['comedy', 'Комедія'],
    ['mahou shoujo', 'Махо-шьоджьо'], ['mecha', 'Меха'], ['music', 'Музика'], ['supernatural', 'Надприродне'], ['adventure', 'Пригоди'], ['psychological', 'Психологія'], ['romance', 'Романтика'],
    ['sports', 'Спорт'], ['thriller', 'Трилер'], ['sci-fi', 'Фантастика'], ['fantasy', 'Фентезі']];

  const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, String(v)]));
  const get = async (path, o) => ask(path + (o ? '?' + query(o) : ''));
  const pic = (i, size) => i?.[size]?.webp || i?.[size]?.jpg || '';
  const first = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

  /** a card; the number is below zero until it is known which title of anitube this is */
  function card(x) {
    const t = x.titles || {}, n = typeof x.episodes === 'object' && x.episodes ? x.episodes : { total: x.episodes };
    const have = n.localized ?? null;
    return {
      id: -x.ids.mikai, mikai: x.ids.mikai, url: URL_OF + x.ids.mikai,
      title: t.ua || t.english || t.original || 'Без назви', orig: t.original || t.english || '',
      poster: pic(x.images?.poster, 'big'), banner: pic(x.images?.banner, 'big'),
      year: x.year || 0, episodes: n.total ? (have != null && x.status === 'ongoing' ? `${have} з ${n.total}` : `${n.total} ${ending(n.total)}`) : '', rating: score(x)
    };
  }
  const ending = (n) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? 'серія' : a > 1 && a < 5 && (b < 12 || b > 14) ? 'серії' : 'серій'; };
  const score = (x) => { const s = x.scores; return !s ? 0 : s.mikaiCount >= 10 ? s.mikai : s.hikkaCount >= 10 ? s.hikka : s.mal || 0; };
  const cards = (r) => (Array.isArray(r.result) ? r.result : Object.values(r.result || {})).filter((x) => x?.ids && !x.isAdult).map(card);

  /** What has a new episode, the newest first. One title comes once. */
  async function latest(n) {
    const r = await get('/anime', { sort: 'updated', page: n, limit: 40 });
    return cards(r);
  }
  /** What has just been added: each title once, with its episode and who voiced it. */
  async function fresh(count = 18) {
    const out = new Map();
    for (let n = 1; n <= 4 && out.size < count; n++) {
      const r = await get('/updates', { page: n, limit: 100 });
      for (const x of r.result || []) {
        const id = x.anime?.ids?.mikai;
        if (!id || x.anime.isAdult) continue;
        const was = out.get(id);
        if (!was) out.set(id, { ...card(x.anime), last: x.episode, team: x.teamName || '' });
        else if (x.episode > was.last && x.teamName === was.team) was.last = x.episode;
      }
      if (n >= (r.pages || 1)) break;
    }
    return [...out.values()].slice(0, count).map((a) => ({ ...a, episodes: `${a.last} серія${a.team ? ', ' + a.team : ''}` }));
  }
  async function season(tag, sort) {
    const [name, year] = tag.split(' ');
    const out = [];
    for (let n = 1, pages = 1; n <= pages && n <= 4; n++) {
      const r = await get('/anime', { seasons: SEASONS[name], years: year, sort: sort === 'rating' ? 'mal_rating' : 'views', page: n, limit: 100 });
      pages = r.pages || 1;
      out.push(...cards(r));
    }
    return out;
  }
  const search = async (q, n = 1) => { const r = await get('/anime', { search: q, page: n, limit: 40 }); return n > (r.pages || 1) ? [] : cards(r); };
  async function browse(o, n = 1) {
    const r = await get('/anime', { genres: (o.genres || []).join(','), yearFrom: o.from || '', yearTo: o.to || '', sort: { rating: 'mal_rating', views: 'views', year: 'year' }[o.sort] || 'mal_rating', page: n, limit: 40 });
    return n > (r.pages || 1) ? [] : cards(r);
  }

  /** who voiced it, in which player, which episodes */
  function sources(releases, movie) {
    const out = [];
    for (const r of releases || []) {
      const studio = (r.teams || []).map((t) => t.name).filter(Boolean).join(' + ') || r.teamName || 'Невідома команда';
      const by = new Map();
      const eps = [...(r.episodes || [])].sort((a, b) => a.number - b.number);
      for (const e of eps) for (const s of e.sources || []) {
        if (!/^https:\/\//.test(s.embedUrl || '')) continue;
        if (!by.has(s.provider)) by.set(s.provider, []);
        const list = by.get(s.provider);
        if (!list.some((x) => x.iframe === s.embedUrl)) list.push({ name: movie && eps.length === 1 ? 'Фільм' : `${e.label || e.number} серія`, iframe: s.embedUrl, added: Date.parse(s.addedAt || e.addedAt) || 0 });
      }
      const rank = (p) => { const i = ORDER.indexOf(p); return i < 0 ? 9 : i; };
      for (const [p, episodes] of [...by].sort((a, b) => rank(a[0]) - rank(b[0]))) out.push({ id: `${r.id}|${p}`, kind: r.kind === 'sub' ? 'Субтитри' : 'Озвучення', studio, player: PLAYERS[p] || first(p), episodes });
    }
    // voices first, among them the ones that have more
    return out.map((s, i) => [s, i]).sort(([a, i], [b, j]) => (a.kind === 'Субтитри') - (b.kind === 'Субтитри') || i - j).map(([s]) => s);
  }

  const KINDS = { sequel: 'Продовження', prequel: 'Передісторія', side_story: 'Побічна історія', parent_story: 'Основна історія', summary: 'Стислий переказ', full_story: 'Повна історія', spin_off: 'Спіноф', alternative_version: 'Інша версія', alternative_setting: 'Інший світ', adaptation: 'Екранізація', character: 'Ті самі герої', other: 'Інше' };
  function describe(x) {
    const c = card(x);
    return {
      ...c,
      description: String(x.description || '').replace(/<[^>]+>/g, '').replace(/\s+\n/g, '\n').trim(),
      genres: (x.genres || []).map((g) => first(g.ua || g.name)).join(', '),
      count: { have: x.episodes?.localized || 0, total: x.episodes?.total || 0 }, format: x.format || '', status: x.status || '',
      license: x.license?.link && /^https:\/\//.test(x.license.link) ? { by: String(x.license.licensedBy || ''), link: x.license.link } : null,
      series: (x.relations || []).filter((r) => r.anime?.ids?.mikai).map((r) => ({ ...card(r.anime), cur: false, meta: [KINDS[r.kind] || KINDS.other, r.anime.year].filter(Boolean).join(', ') })),
      similar: (x.similar || []).filter((s) => s.ids?.mikai).map(card)
    };
  }
  async function brief(id) { return describe((await get('/anime/' + id)).result); }
  async function details(id) {
    const [a, p] = await Promise.all([get('/anime/' + id), get(`/anime/${id}/player`)]);
    const d = describe(a.result);
    return { ...d, from: 'mikai', sources: p.result?.licensed ? [] : sources(p.result?.releases, d.format === 'movie') };
  }
  /** the whole catalogue, only names and years: to find in it what is in the lists. seen(part) tells how far it is */
  async function index(seen = () => {}) {
    const out = [];
    for (let n = 1, pages = 1; n <= pages; n++) {
      const r = await get('/anime', { sort: 'name', page: n, limit: 100 });
      pages = Math.min(r.pages || 1, 200);
      for (const x of r.result || []) out.push({ ids: { mikai: x.ids.mikai }, titles: x.titles, year: x.year, episodes: x.episodes, format: x.format, poster: pic(x.images?.poster, 'medium') });
      seen(n / pages);
    }
    return out;
  }
  /** raw answers of the search, for the matching */
  const find = async (q) => ((await get('/anime', { search: q, limit: 20 })).result || []).map((x) => ({ ids: { mikai: x.ids.mikai }, titles: x.titles, year: x.year, episodes: x.episodes, format: x.format, poster: pic(x.images?.poster, 'medium') }));
  const some = async (ids) => cards(await get('/anime/batch', { source: 'mikai', ids: ids.join(',') }));
  /** ids of titles that got episodes after a moment */
  async function updated(since) {
    const out = new Set();
    for (let n = 1, pages = 1; n <= pages && n <= 5; n++) {
      const r = await get('/updates', { since: new Date(since).toISOString(), page: n, limit: 100 });
      pages = r.pages || 1;
      for (const x of r.result || []) if (x.anime?.ids?.mikai) out.add(x.anime.ids.mikai);
    }
    return out;
  }
  return { init: (f) => { ask = f; }, URL_OF, GENRES, card, sources, describe, latest, fresh, season, search, browse, brief, details, index, find, some, updated };
})();
if (typeof module !== 'undefined') module.exports = Mikai;
