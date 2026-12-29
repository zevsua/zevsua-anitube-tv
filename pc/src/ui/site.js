// Reading pages of anitube.in.ua.
'use strict';
const Site = (() => {
  let base = 'https://anitube.in.ua';
  let page = null; // (path, form, ajax) => html

  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const abs = (u) => { try { return new URL(u, base + '/').href; } catch (_) { return ''; } };
  const pathOf = (u) => { const x = new URL(u, base + '/'); return x.pathname + x.search; };
  const animeId = (u) => Number((/\/(\d+)-/.exec(u) || [])[1]) || 0;
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const image = (el) => { const i = el && el.querySelector('img'); const s = i && (i.getAttribute('data-src') || i.getAttribute('src')); return s ? abs(s) : ''; };

  function list(doc) {
    const out = [];
    const seen = new Set();
    for (const st of doc.querySelectorAll('article.story, div.news_2')) {
      const a = st.querySelector('h2 a, .title2 a') || st.querySelector('a[href*=".html"]');
      if (!a) continue;
      const url = abs(a.getAttribute('href'));
      const title = text(st.querySelector('h2, .title2')) || text(a);
      if (!title || seen.has(url)) continue;
      seen.add(url);
      let episodes = '';
      for (const dt of st.querySelectorAll('.story_infa dt, .news_2_infa dt')) if (dt.textContent.includes('Серій')) episodes = (dt.nextSibling?.textContent || '').split('(')[0].replace(/\s+/g, ' ').trim();
      const rate = /\d+(?:[.,]\d+)?/.exec(text(st.querySelector('.story_c_rate .lexington-box span') || st.querySelector('[class*=rate] span')));
      out.push({ id: animeId(url), title, url, poster: image(st.querySelector('.story_c_l, .news_2_c_l')) || image(st), episodes, rating: rate ? Number(rate[0].replace(',', '.')) : 0 });
    }
    return out;
  }
  const maxPage = (doc) => Math.max(1, ...[...doc.querySelectorAll('.navigation a, .navi_pages a')].map((a) => Number(text(a))).filter(Number.isFinite));

  async function latest(n) { return list(parse(await page(n <= 1 ? '/anime/' : `/anime/page/${n}/`))); }

  async function season(tag, sort) {
    const p = '/tags/' + encodeURIComponent(tag) + '/';
    const doc = parse(await page(p, { dlenewssortby: sort, dledirection: 'desc', set_new_sort: 'dle_sort_tags', set_direction_sort: 'dle_direction_tags' }));
    const all = new Map(list(doc).map((a) => [a.url, a]));
    const max = Math.min(maxPage(doc), 12);
    // Page 1 sets DLE sort cookie; fetch remaining pages in parallel batches of 3
    const BATCH = 3;
    for (let i = 2; i <= max; i += BATCH) {
      const nums = [];
      for (let j = i; j < i + BATCH && j <= max; j++) nums.push(j);
      const pages = await Promise.all(nums.map((n) => page(`${p}page/${n}/`).then((h) => list(parse(h))).catch(() => null)));
      const before = all.size;
      let broken = false;
      for (const more of pages) {
        if (!more) { broken = true; continue; }
        more.forEach((a) => { if (!all.has(a.url)) all.set(a.url, a); });
      }
      if (broken || all.size === before) break;
    }
    const res = [...all.values()];
    return sort === 'rating' ? res.sort((a, b) => b.rating - a.rating) : res;
  }

  async function search(q, n = 1) {
    const form = n <= 1
      ? { do: 'search', subaction: 'search', search_start: '0', full_search: '0', result_from: '1', story: q }
      : { do: 'search', subaction: 'search', search_start: String(n), full_search: '0', result_from: String((n - 1) * 10 + 1), story: q };
    return list(parse(await page('/index.php?do=search', form)));
  }

  const nice = (s) => (s === s.toUpperCase() ? s.charAt(0) + s.slice(1).toLowerCase() : s);

  async function details(url) {
    const html = await page(pathOf(url));
    const doc = parse(html);
    const id = animeId(url);
    const meta = (p) => doc.querySelector(`meta[property="${p}"]`)?.getAttribute('content') || '';
    const d = {
      id, url,
      title: (text(doc.querySelector('article.story h2, .story_c h2')) || meta('og:title')).replace(/^Дивитися /, '').replace(/( українською)? онлайн$/, ''),
      poster: meta('og:image') ? abs(meta('og:image')) : image(doc.querySelector('.story_c_left')),
      description: (text(doc.querySelector('.story_c_text')) || meta('og:description')).replace(/^Дивитися .{1,200}? онлайн /, ''),
      sources: []
    };
    if (html.includes('playlists-ajax')) {
      const hash = (/dle_login_hash\s*=\s*'([^']+)'/.exec(html) || [])[1] || '';
      const j = JSON.parse(await page(`/engine/ajax/playlists.php?news_id=${id}&xfield=playlist&user_hash=${encodeURIComponent(hash)}`, null, true));
      if (!j.success) throw new Error(j.message || 'сайт повернув помилку');
      d.sources = playlists(parse(j.response || ''));
    }
    if (!d.sources.length) d.sources = ralode(doc);
    return d;
  }

  function playlists(doc) {
    const names = {};
    for (const li of doc.querySelectorAll('.playlists-lists .playlists-items li')) names[li.dataset.id] = text(li);
    const groups = new Map();
    for (const li of doc.querySelectorAll('.playlists-videos .playlists-items li')) {
      const sid = li.dataset.id || '';
      if (!li.dataset.file) continue;
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push({ name: text(li), iframe: abs(li.dataset.file) });
    }
    return [...groups].map(([sid, episodes]) => {
      const parts = sid.split('_');
      const way = parts.map((_, i) => names[parts.slice(0, i + 1).join('_')]).filter(Boolean);
      return describe(sid, way, episodes);
    });
  }

  /** ["ОЗВУЧЕННЯ", "Рідний Голос", "ПЛЕЄР ASHDI"] -> kind, studio, player */
  function describe(id, way, episodes) {
    const rest = [...way];
    const pl = rest.findIndex((s) => /^плеєр/i.test(s));
    const player = pl >= 0 ? nice(rest.splice(pl, 1)[0].replace(/^плеєр\s*/i, '')) : '';
    const kd = rest.findIndex((s) => /^(субтитри|озвучення|озвучка|дубляж|оригінал)/i.test(s));
    const kind = kd >= 0 ? nice(rest.splice(kd, 1)[0]) : '';
    return { id, kind, studio: rest.join(', ') || kind || 'Варіант ' + id, player, episodes };
  }

  function ralode(doc) {
    const js = [...doc.scripts].map((s) => s.textContent).find((s) => s.includes('RalodePlayer.init('));
    const m = js && /RalodePlayer\.init\(([\s\S]*),(\[\[[\s\S]*\]\])/.exec(js);
    if (!m) return [];
    try {
      const audios = JSON.parse(m[1]), videos = JSON.parse(m[2]);
      return audios.map((a, i) => describe(String(i), [text(parse(a).body)], (videos[i] || []).map((v, j) => ({
        name: v.name || `Серія ${j + 1}`, iframe: abs((/src="([^"]+)"/.exec(v.code || '') || [])[1] || '')
      })).filter((e) => e.iframe))).filter((s) => s.episodes.length);
    } catch (_) { return []; }
  }

  /** newest first: "Осінь 2026", "Літо 2026"… */
  function seasons(n = 16, now = new Date()) {
    const names = ['Зима', 'Весна', 'Літо', 'Осінь'];
    let y = now.getFullYear(), i = Math.floor(now.getMonth() / 3);
    return Array.from({ length: n }, () => { const s = `${names[i]} ${y}`; if (--i < 0) { i = 3; y--; } return s; });
  }

  /** "Серія 7", "7 серія" -> "7" */
  function short(name) {
    const m = /^(?:серія|серия|епізод)?\s*№?\s*(\d+(?:[.-]\d+)?)\s*(?:серія|серия|епізод)?$/i.exec(name.trim());
    return m ? m[1] : name.trim();
  }

  return { init: (b, p) => { base = b; page = p; }, list, latest, season, search, details, playlists, describe, seasons, short, parse };
})();
