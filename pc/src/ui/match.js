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
    const names = new Set();
    for (const x of [t, ...t.split(/\s[/|]\s|\//)]) {
      let p = plain(x);
      if (!p) continue;
      // a number at the very end is a season too: "Благословення небожителів 2", "Sword Art Online II"
      const m = / (\d|ii|iii|iv|v|vi)$/.exec(p);
      if (m && !season) { names.add(p); const n = ROMAN[m[1]] || Number(m[1]); if (n > 1) names.add(`${p.slice(0, m.index)}#${n}`); } else names.add(p);
    }
    return { names: [...names], season: season || 0, part, kind };
  }

  /** every name of a title of Mikai, ready to be compared */
  function prepare(x) {
    const t = x.titles || {};
    const make = (list) => list.filter(Boolean).map(read);
    return { x, ua: make([t.ua]), other: make([t.english, t.original, ...(t.synonyms || [])]) };
  }

  const keys = (r) => r.names.map((n) => (n.includes('#') ? n : `${n}#${r.season || 1}`));
  const alike = (a, b) => { const k = new Set(keys(a)); return keys(b).some((x) => k.has(x)); };

  class Index {
    constructor(list) {
      this.map = new Map();
      this.count = list.length;
      for (const x of list) {
        const p = prepare(x);
        for (const r of [...p.ua, ...p.other]) for (const k of keys(r)) {
          if (!this.map.has(k)) this.map.set(k, new Set());
          this.map.get(k).add(p);
        }
      }
    }
    find(r) { const out = new Set(); for (const k of keys(r)) for (const p of this.map.get(k) || []) out.add(p); return [...out]; }
  }

  /**
   * a: {title, orig, year, episodes} of anitube; index of Mikai.
   * -> {id, by} when sure, {maybe: [ids]} when several fit or something does not agree.
   */
  function look(a, index) {
    const mine = read(a.title), orig = a.orig ? read(a.orig) : null;
    if (orig && !orig.season) orig.season = mine.season;
    if (orig && !orig.part) orig.part = mine.part;
    let by = 'name', list = index.find(mine);
    const fits = (p) => {
      const x = p.x, all = [...p.ua, ...p.other];
      if (a.year && x.year && Math.abs(a.year - x.year) > 1) return false;
      const part = Math.max(mine.part, orig?.part || 0);
      if (all.some((r) => r.part) !== !!part || (part && !all.some((r) => r.part === part))) return false;
      if (mine.kind === 'movie' && x.format && x.format !== 'movie') return false;
      if (mine.kind === 'ova' && x.format && !/ova|ona|special|movie/.test(x.format)) return false;
      return true;
    };
    let good = list.filter(fits);
    if (orig && good.length !== 1) {
      const more = index.find(orig).filter(fits);
      const both = good.filter((p) => more.includes(p));
      if (more.length) { by = 'orig'; good = both.length ? both : more; list = [...new Set([...list, ...more])]; }
    }
    if (good.length > 1 && a.year) { const y = good.filter((p) => p.x.year === a.year); if (y.length) good = y; }
    if (good.length > 1 && a.episodes) { const y = good.filter((p) => total(p.x) === a.episodes); if (y.length) good = y; }
    if (good.length > 1 && !mine.kind) { const y = good.filter((p) => /tv|ona/.test(p.x.format || '')); if (y.length === 1) good = y; }
    // the same name and nothing else known: a film may be called like the series
    if (good.length === 1) return { id: good[0].x.ids.mikai, by };
    return { maybe: (good.length ? good : list).slice(0, 6).map((p) => p.x.ids.mikai) };
  }
  const total = (x) => (typeof x.episodes === 'object' ? x.episodes?.total : x.episodes) || 0;

  return { plain, read, Index, look, alike, total };
})();
if (typeof module !== 'undefined') module.exports = Match;
