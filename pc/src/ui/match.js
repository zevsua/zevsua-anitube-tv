// Which anime of Mikai is this one of anitube? Pure functions, also run by the tests.
'use strict';
const Match = (() => {
  const ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

  /** letters and digits only; what people write in several ways is made the same */
  const plain = (s) => String(s || '').toLowerCase().normalize('NFKC')
    .replace(/[ʼ'’`´"«»“”„]/g, '').replace(/ґ/g, 'г').replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  /**
   * "Сворд Арт Онлайн / Мистецтво Меча Онлайн (2 сезон)" -> {names: [...], season: 2, part: 0, kind: ''}
   * The number of the season is told in many ways, so it is taken out of the name and compared by itself.
   */
  function read(title) {
    let t = ' ' + String(title || '').normalize('NFKC') + ' ', season = 0, part = 0, kind = '';
    const cut = (re, f) => { t = t.replace(re, (...m) => { f(m); return ' '; }); };
    cut(/[([]?\s*(?:TV|ТБ)\s*-?\s*(\d)?\s*[)\]]/gi, (m) => { if (m[1]) season ||= Number(m[1]); });
    cut(/[-–,(\[]?\s*(?:частина|part|кур|cour)\s*(\d+)\s*[)\]]?/gi, (m) => { part ||= Number(m[1]); });
    cut(/[-–,(\[]?\s*(\d+)\s*(?:частина|part)(?![\p{L}])\s*[)\]]?/giu, (m) => { part ||= Number(m[1]); });
    cut(/[-–,(\[]?\s*(\d+)(?:-?[ийа]{1,2})?\s*сезон(?![\p{L}])\s*[)\]]?/giu, (m) => { season ||= Number(m[1]); });
    cut(/[-–,(\[]?\s*(?:сезон|season)\s*(\d+)\s*[)\]]?/gi, (m) => { season ||= Number(m[1]); });
    cut(/[-–,(\[]?\s*(\d+)(?:st|nd|rd|th)\s*season\s*[)\]]?/gi, (m) => { season ||= Number(m[1]); });
    // "+ OVA" only tells that something is added to the series
    cut(/\+\s*(?:OVA|ОВА|ONA|спешл\p{L}*|спецвипуск\p{L}*|special\p{L}*|фільм\p{L}*)/giu, () => {});
    cut(/(?<![\p{L}])(?:OVA|ОВА|OAD|ОАД)(?![\p{L}])/giu, () => { kind ||= 'ova'; });
    cut(/[([]\s*(?:фільм|movie)\s*[)\]]/gi, () => { kind ||= 'movie'; });
    const names = [], put = (x) => {
      const p = plain(x);
      if (!p) return;
      // a number at the very end is a season too: "Благословення небожителів 2", "Sword Art Online II"
      const m = / (\d|ii|iii|iv|v|vi)$/.exec(p), n = m && !season ? ROMAN[m[1]] || Number(m[1]) : 0;
      for (const y of n > 1 ? [p, `${p.slice(0, m.index)}#${n}`] : [p]) if (!names.includes(y)) names.push(y);
    };
    put(t);
    const full = names.length; // the whole name comes first, then the parts of "A / B", which tell less: "Доля/Апокриф"
    const pieces = t.split(/\s[/|]\s|\//);
    if (pieces.length > 1) pieces.forEach(put);
    return { names, full, season: season || 0, part, kind };
  }

  /** every name of a title of Mikai, ready to be compared */
  function prepare(x) {
    const t = x.titles || {};
    const make = (list) => list.filter(Boolean).map(read);
    const p = { x, ua: make([t.ua]), other: make([t.english, t.original, ...(t.synonyms || [])]) };
    // the Ukrainian name often forgets the season that the original one tells
    const season = Math.max(0, ...p.other.map((r) => r.season)), part = Math.max(0, ...p.other.map((r) => r.part));
    for (const r of [...p.ua, ...p.other]) { if (!r.season && !r.names.some((n) => n.includes('#'))) r.season = season; r.part ||= part; }
    return p;
  }

  const keys = (r, names = r.names) => names.map((n) => (n.includes('#') ? n : `${n}#${r.season || 1}`));
  const alike = (a, b) => { const k = new Set(keys(a)); return keys(b).some((x) => k.has(x)); };
  const bare = (n) => n.replace(/#\d+$/, '');

  class Index {
    constructor(list) {
      this.map = new Map(); // whole names
      this.parts = new Map(); // parts of "A / B"
      this.of = new Map(); // part -> the anime it belongs to
      this.count = list.length;
      const put = (map, k, v) => { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(v); };
      for (const x of list) {
        const p = prepare(x), group = bare(read(x.titles?.original || x.titles?.ua).names.slice(-1)[0] || ''); // the seasons of one anime are one group
        for (const r of [...p.ua, ...p.other]) {
          for (const k of keys(r, r.names.slice(0, r.full))) put(this.map, k, p);
          for (const k of keys(r, r.names.slice(r.full))) { put(this.parts, k, p); put(this.of, bare(k), group); }
        }
      }
    }
    whole(r) { const out = new Set(); for (const k of keys(r, r.names.slice(0, r.full))) for (const p of this.map.get(k) || []) out.add(p); return [...out]; }
    /** by one of several names; a part that different anime share ("Доля") names nobody */
    piece(r) {
      const out = new Set(), add = (s) => { for (const p of s || []) out.add(p); };
      const mine = r.names.slice(r.full);
      for (const k of keys(r, mine)) if (!(this.of.get(bare(k))?.size > 1)) add(this.map.get(k));
      for (const k of keys(r)) if (!(this.of.get(bare(k))?.size > 1)) add(this.parts.get(k));
      return [...out];
    }
    find(r) { return [...new Set([...this.whole(r), ...this.piece(r)])]; }
  }

  /**
   * a: {title, orig, year, episodes} of anitube; index of Mikai.
   * -> {id, by} when sure, {maybe: [ids]} when several fit or something does not agree.
   */
  function look(a, index) {
    const mine = read(a.title), orig = a.orig ? read(a.orig) : null;
    if (orig && !orig.season && !orig.names.some((n) => n.includes('#'))) orig.season = mine.season;
    if (orig && !orig.part) orig.part = mine.part;
    const part = Math.max(mine.part, orig?.part || 0);
    const basic = (p) => {
      const x = p.x;
      if (a.year && x.year && Math.abs(a.year - x.year) > 1) return false;
      if (mine.kind === 'movie' && x.format && x.format !== 'movie') return false;
      if (mine.kind === 'ova' && x.format && !/ova|ona|special|movie/.test(x.format)) return false;
      return true;
    };
    const parts = (p) => new Set([...p.ua, ...p.other].map((r) => r.part));
    /** the same part; the first one is often not numbered at all */
    const pick = (list) => {
      const l = list.filter(basic), same = l.filter((p) => { const s = parts(p); return part ? s.has(part) : Math.max(...s) === 0; });
      return same.length ? same : part < 2 ? l.filter((p) => Math.max(...parts(p)) < 2) : [];
    };
    const steps = [['name', index.whole(mine)], ['name', index.piece(mine)]];
    let by = 'name', good = [];
    for (const [, l] of steps) if (!good.length) good = pick(l);
    if (orig && good.length !== 1) {
      const w = index.whole(orig), o = index.piece(orig);
      steps.push(['orig', w], ['orig', o]);
      const more = pick(w).length ? pick(w) : pick(o), both = good.filter((p) => more.includes(p));
      if (more.length) { by = 'orig'; good = both.length ? both : more; }
    }
    if (good.length > 1 && a.year) { const y = good.filter((p) => p.x.year === a.year); if (y.length) good = y; }
    if (good.length > 1 && a.episodes) { const y = good.filter((p) => total(p.x) === a.episodes); if (y.length) good = y; }
    // the same name and nothing else known: a film may be called like the series
    if (good.length > 1 && !mine.kind) { const y = good.filter((p) => /tv|ona/.test(p.x.format || '')); if (y.length === 1) good = y; }
    if (good.length === 1) return { id: good[0].x.ids.mikai, by };
    const all = good.length ? good : [...new Set(steps.flatMap(([, l]) => l))];
    return { maybe: all.slice(0, 6).map((p) => p.x.ids.mikai) };
  }
  const total = (x) => (typeof x.episodes === 'object' ? x.episodes?.total : x.episodes) || 0;

  return { plain, read, Index, look, alike, total };
})();
if (typeof module !== 'undefined') module.exports = Match;
