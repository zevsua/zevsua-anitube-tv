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

  /** "Срібний Лис / Gingitsune" is written under the poster: the last part without Ukrainian letters is the original name */
  function original(doc) {
    for (const i of doc.querySelectorAll('.story_c img[alt], article.story img[alt], img[alt*=" / "]')) {
      const last = i.getAttribute('alt').split(/\s\/\s/).pop().trim();
      if (i.getAttribute('alt').includes(' / ') && /[a-z]{2}/i.test(last) && !/[а-яіїєґ]/i.test(last)) return last;
    }
    return '';
  }

  /** what the anime is about, for a quick look: one request, without the episodes */
  function about(doc) {
    const t = text(doc.querySelector('.story_c')) || text(doc.querySelector('article.story'));
    const get = (re) => (re.exec(t) || [])[1]?.trim() || '';
    const rate = Number((/^\d+(?:[.,]\d+)?/.exec(text(doc.querySelector('.lexington-box span'))) || ['0'])[0].replace(',', '.'));
    return {
      orig: original(doc),
      year: get(/Рік[^:]{0,20}:\s*(\d{4})/),
      genres: get(/Жанр[^:]{0,3}:\s*(.{1,200}?)\s*(?:Режисер|Серій|Переклад|Ролі|Студія|Сценари|Автор|Тривалість|Країна|$)/),
      episodes: get(/Серій:\s*(\d+ з [\d?X]+)/i),
      rating: rate > 0 && rate <= 10 ? rate : 0,
      description: (text(doc.querySelector('.story_c_text')) || doc.querySelector('meta[property="og:description"]')?.getAttribute('content') || '').replace(/^Дивитися .{1,200}? онлайн /, ''),
      poster: doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || ''
    };
  }
  async function brief(url) { const b = about(parse(await page(pathOf(url)))); return { ...b, poster: b.poster && abs(b.poster) }; }

  /** "All parts" of the anime in their order; the page marks itself as the current one */
  function series(doc, url) {
    const out = [...doc.querySelectorAll('.afc-grid .afc')].map((c) => {
      const cur = c.classList.contains('afc--cur');
      const u = cur ? url : abs(c.querySelector('a[href*=".html"]')?.getAttribute('href') || '');
      return { id: animeId(u), url: u, cur, n: text(c.querySelector('.afc-n')), title: text(c.querySelector('.afc-title')), meta: text(c.querySelector('.afc-meta')), poster: image(c.querySelector('.afc-poster')) };
    }).filter((x) => x.id && x.title);
    return out.length > 1 ? out : [];
  }

  /** "Схоже аніме" */
  function similar(doc) {
    const out = new Map();
    for (const x of doc.querySelectorAll('li .sl_bg')) {
      const a = x.querySelector('.text_content a') || x.querySelector('a[href*=".html"]');
      const url = abs(a?.getAttribute('href') || ''), id = animeId(url), title = text(a) || text(x.querySelector('.text_content'));
      if (id && title) out.set(id, { id, title, url, poster: image(x) });
    }
    return [...out.values()];
  }

  // the numbers of genres in the filter of the site (/pidbirka/)
  const GENRES = [[70, 'Антиутопія'], [73, 'Бойове мистецтво'], [52, 'Бойовик'], [10, 'Буденність'], [72, 'Війна'], [14, 'Готика'], [77, 'Деменція'], [19, 'Детектив'], [75, 'Джьосей'], [71, 'Для дітей'], [16, 'Драма'], [65, 'Еротика'], [15, 'Еччі'], [4, 'Жахи'], [29, 'Зомбі'], [81, 'Ісекай'], [60, 'Історія'], [62, 'Казка'], [61, 'Кіберпанк'], [58, 'Кодомо'], [5, 'Комедія'], [57, 'Махо-шьоджьо'], [9, 'Меха'], [20, 'Містика'], [56, 'Музичний'], [68, 'Надприродне'], [47, 'Пародія'], [45, 'Постапокаліптика'], [3, 'Пригоди'], [69, 'Психологія'], [11, 'Романтика'], [76, 'Сейнен'], [12, 'Спорт'], [21, 'Триллер'], [41, 'Фантастика'], [6, 'Фентезі'], [22, 'Школа'], [49, 'Шьоджьо'], [55, 'Шьоджьо-аї'], [7, 'Шьонен'], [59, 'Шьонен-аї']];

  /** o: {genres: [id], from, to, sort}; several genres = all of them at once */
  async function browse(o, n = 1) {
    const q = new URLSearchParams();
    for (const g of o.genres || []) q.append('genre[]', g);
    if (o.from) q.set('yf', o.from);
    if (o.to) q.set('yt', o.to);
    q.set('sort', o.sort || 'rating');
    q.set('dir', 'desc');
    if (n > 1) q.set('page', n);
    // past the end the site shows the last page again, the grid notices that by itself
    return list(parse(await page('/pidbirka/?' + q)));
  }

  // ---- account
  const userName = (html) => parse(html).querySelector('#logform .log_ava img')?.getAttribute('alt')?.trim() || '';
  /** the name, and what is in the lists (only numbers): the site writes them into every page as "id/status|id/status" */
  const whoAmI = async () => {
    const html = await page('/');
    const m = /new\s+MyLists\(\s*(["'])([\d/|]*)\1/.exec(html);
    const map = m && m[2].split('|').filter((x) => /^\d+\/[234]$/.test(x)).map((x) => ({ id: Number(x.split('/')[0]), status: Number(x.split('/')[1]) }));
    return { name: userName(html), map };
  };
  // the little profile window of the site: the picture and the last visit. The site wants the number of the session with it
  let session = '';
  async function profile(name) {
    for (let again = 0; again < 2; again++) {
      if (!session) session = (/dle_login_hash\s*=\s*'([^']*)'/.exec(await page('/')) || [])[1] || '';
      const html = await page('/engine/ajax/controller.php?' + new URLSearchParams({ mod: 'profile', name, skin: 'AniTubenew', user_hash: session }), null, true);
      const doc = parse(html);
      if (doc.querySelector('.pp-card')) {
        const src = doc.querySelector('.pp-ava img')?.getAttribute('src') || '';
        const visit = [...doc.querySelectorAll('.pp-stats li')].find((x) => /візит/i.test(x.textContent));
        // the nick is in the title of the window; the big name in it is what the person calls himself, and somebody else may have that as a nick
        const nick = (/^Користувач:\s*(.+)$/.exec(doc.querySelector('#dleprofilepopup')?.getAttribute('title')?.trim() || '') || [])[1]?.trim();
        return { name: nick || name, real: text(doc.querySelector('.pp-name')) || nick || name, avatar: /noavatar/.test(src) || !src ? '' : abs(src), visit: text(visit?.querySelector('b')) };
      }
      if (/не знайдено/.test(html)) return null;
      session = ''; // an old session: once more with a new number
    }
    throw new Error('Сайт не показав профіль');
  }
  const KINDS = { watch: 3, will: 2, seen: 4 };

  /** everything in the lists of the account; any failure fails the whole reading. want: a Set of ids, stop when all are met */
  async function lists(user, kinds = Object.keys(KINDS), want = null) {
    const out = [];
    for (const kind of kinds) {
      const status = KINDS[kind];
      const known = new Set();
      for (let n = 1, max = 1; n <= Math.min(max, 60); n++) {
        let doc;
        try { doc = parse(await page(`/mylists/${encodeURIComponent(user)}/${kind}/page/${n}/`)); } catch (e) {
          if (/HTTP 404/.test(e?.message)) break; // an empty list
          throw e;
        }
        max = Math.max(max, maxPage(doc));
        const fresh = list(doc).filter((a) => a.id && !known.has(a.id));
        if (!fresh.length) break;
        fresh.forEach((a) => { want?.delete(a.id); known.add(a.id); out.push({ id: a.id, title: a.title, url: a.url, poster: a.poster, status }); });
        if (want && !want.size) return out;
      }
    }
    return out;
  }
  async function send(id, status) {
    const raw = await page('/mylists/', { news_id: String(id), status_id: String(status) }, true);
    let j = null;
    try { j = JSON.parse(raw); } catch (_) {}
    if (!j || j.success === false) throw new Error(j?.message || 'Сайт не зберіг зміну');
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
      sources: [],
      series: series(doc, url)
    };
    d.similar = similar(doc).filter((x) => x.id !== id && !d.series.some((s) => s.id === x.id));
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

  return { profile, brief, GENRES, browse, userName, whoAmI, lists, send, series, init: (b, p) => { base = b; page = p; }, list, latest, season, search, details, playlists, describe, seasons, short, parse };
})();
