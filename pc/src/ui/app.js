'use strict';
const $ = (s, r = document) => r.querySelector(s);
/** el('button', {class: 'x', onclick: f}, 'text', child…): texts from the site are always text, never markup */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? (k.startsWith('aria-') ? 'true' : '') : v);
  }
  e.append(...kids.flat().filter((k) => k != null && k !== false));
  if (tag === 'button' && !props.type) e.type = 'button';
  return e;
}
const clock = (sec) => {
  const t = Math.max(0, Math.floor(sec)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};
const APP_VERSION = '1.1.1';
const WILL = 2, WATCH = 3, SEEN = 4; // numbers of anitube.in.ua
const LIST = { [WATCH]: 'Переглядаю', [WILL]: 'Заплановано', [SEEN]: 'Подивився' };
const STATUSES = [WATCH, WILL, SEEN];
const PAGE_OF = { watch: WATCH, will: WILL, seen: SEEN };
const PERIODS = [[0, 'Весь час'], [1, 'Сьогодні'], [7, 'Тиждень'], [30, 'Місяць'], [90, '3 місяці'], [365, 'Рік']];

let S = null; // everything saved, see Store.view()
const view = $('#view');
const setting = (k, d) => (S.settings[k] === undefined ? d : S.settings[k]);
const statusOf = (id) => S.list[id]?.status || 0;
const progressOf = (h) => S.progress[h];
const isSeen = (h) => { const p = progressOf(h); return !!p && p.dur > 0 && p.pos >= p.dur * 0.9; };
const isStarted = (h) => { const p = progressOf(h); return !!p && p.pos > 30000 && !isSeen(h); };

let toastTimer;
function toast(t) {
  const x = $('#toast');
  x.textContent = t;
  x.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => x.classList.remove('on'), 1400);
}
const fail = (e) => {
  const m = String(e?.message || e).replace(/^Error invoking remote method '\w+': (\w*Error: )?/, '');
  return /[а-яі]/i.test(m) ? m : /HTTP (\d+)/.test(m) ? `Сайт відповів помилкою ${RegExp.$1}` : "Немає зв'язку із сайтом";
};

// ---------------------------------------------------------------- moving between pages

const past = [];
let here = { name: 'continue' };
let ticket = 0; // answers for a page that is no longer open are dropped

function go(page, keep = true) {
  if (keep) past.push({ ...here, scroll: view.scrollTop });
  here = page;
  draw();
}
function back() {
  if (!$('#player').hidden) return closePlayer();
  const p = past.pop();
  if (p) { here = p; draw(); }
}
function draw() {
  ticket++;
  closeMenu();
  view.replaceChildren();
  view.onscroll = null;
  $('#back').disabled = !past.length;
  if (here.name !== 'search') $('#search').value = '';
  drawNav();
  PAGES[here.name](here);
  if (here.scroll) requestAnimationFrame(() => { view.scrollTop = here.scroll; });
}

const NAV = [['continue', 'Продовжити'], ['new', 'Новинки'], ['season', 'Сезони'], ['watch', 'Переглядаю'], ['will', 'Заплановано'], ['seen', 'Подивився']];
function drawNav() {
  const count = (st) => Object.values(S.list).filter((x) => x.status === st).length;
  $('#nav').replaceChildren(
    ...NAV.map(([n, t]) => el('button', { 'aria-current': here.name === n ? 'page' : null, onclick: () => { if (here.name !== n) go({ name: n }); } },
      t, PAGE_OF[n] ? el('small', {}, count(PAGE_OF[n])) : null)),
    el('button', { onclick: settings }, 'Налаштування'));
  const b = $('#syncState');
  b.className = 'sync' + (!S.sync.url ? '' : S.sync.error ? ' bad' : ' on');
  const wait = S.sync.waiting > 0 ? ` (${S.sync.waiting})` : '';
  b.querySelector('span').textContent = !S.sync.url ? 'Синхронізацію вимкнено' : (S.sync.error || 'Синхронізовано') + wait;
}

// ---------------------------------------------------------------- cards

function card(a, opt = {}) {
  const st = statusOf(a.id);
  const p = opt.p && progressOf(opt.p);
  return el('button', {
    class: 'card', title: a.title,
    onclick: () => go({ name: 'anime', a, play: opt.p }),
    oncontextmenu: (e) => { e.preventDefault(); cardMenu(e, a, opt); }
  },
  el('span', { class: 'pic' },
    a.poster ? el('img', { src: a.poster, alt: '', loading: 'lazy' }) : null,
    st && !opt.plain ? el('span', { class: 'tag' }, LIST[st]) : null,
    a.rating ? el('span', { class: 'tag r' }, a.rating.toFixed(1).replace('.', ',')) : null,
    p && p.dur ? el('span', { class: 'pbar' }, el('i', { style: `width:${Math.min(100, p.pos / p.dur * 100)}%` })) : null),
  el('span', { class: 'name' }, a.title),
  opt.sub ? el('span', { class: 'sub' }, opt.sub) : null);
}

function cardMenu(e, a, opt) {
  const st = statusOf(a.id);
  const items = [['Відкрити', () => go({ name: 'anime', a, play: opt.p })]];
  for (const s of STATUSES) if (st !== s) items.push([`Додати в «${LIST[s]}»`, () => setList(a, s)]);
  if (st) items.push([`Прибрати з «${LIST[st]}»`, () => setList(a, 0)]);
  if (opt.history) items.push(['Прибрати з «Продовжити»', async () => { await api.unhistory(a.url); await reload(); draw(); }]);
  openMenu(e.clientX, e.clientY, items);
}
function openMenu(x, y, items, anchor = null) {
  const m = $('#menu');
  m.replaceChildren(...items.map(([t, f]) => el('button', { role: 'menuitem', onclick: () => { closeMenu(); f(); } }, t)));
  m.hidden = false;
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = x, top = y;
  if (anchor) {
    // Open upward if the anchor sits in the lower half of the window
    if (anchor.bottom + 6 + mh <= innerHeight - 8) top = anchor.bottom + 6;
    else top = anchor.top - mh - 6;
    left = anchor.left;
  } else if (top + mh > innerHeight - 8) {
    top = innerHeight - mh - 8;
  }
  m.style.left = Math.max(8, Math.min(left, innerWidth - mw - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(top, innerHeight - mh - 8)) + 'px';
  m.firstChild?.focus();
}
function closeMenu() { $('#menu').hidden = true; }

async function setList(a, st) {
  await api.list({ id: a.id, title: a.title, url: a.url, poster: a.poster }, st);
  await reload();
  toast(st ? `Додано в «${LIST[st]}»` : 'Прибрано зі списку');
  here.scroll = view.scrollTop;
  draw();
}

const heading = (t, ...right) => el('div', { class: 'bar' }, el('h1', {}, t), right.length ? el('div', { class: 'chips' }, ...right) : null);
const note = (t, again) => el('div', { class: 'note' }, t, again ? el('button', { onclick: again }, 'Спробувати ще раз') : null);

async function fillGrid(load, empty) {
  const mine = ticket;
  const wait = el('div', { class: 'more' }, 'Завантажую…');
  view.append(wait);
  try {
    const items = await load();
    if (mine !== ticket) return;
    wait.replaceWith(items.length ? el('div', { class: 'grid' }, items.map((a) => card(a, { sub: a.episodes }))) : note(empty));
    if (here.scroll) view.scrollTop = here.scroll;
  } catch (e) {
    if (mine === ticket) wait.replaceWith(note(fail(e) + '.', draw));
  }
}

const CACHE_TTL = 10 * 60000;
const CACHE_MAX = 150;
const cache = new Map(); // so that "back" is instant
const cached = async (k, f) => {
  const now = Date.now();
  const c = cache.get(k);
  if (c && now - c.t < CACHE_TTL) { cache.delete(k); cache.set(k, c); return c.v; }
  const v = await f();
  for (const [ck, cv] of cache) if (now - cv.t >= CACHE_TTL) cache.delete(ck);
  while (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(k, { v, t: now });
  return v;
};

function infiniteGrid(h, fetcher, emptyText, maxPages = 50) {
  h.items ||= [];
  h.page ||= 0;
  const grid = el('div', { class: 'grid' }, h.items.map((a) => card(a, { sub: a.episodes })));
  const more = el('div', { class: 'more' });
  view.append(grid, more);
  let busy = false;
  const mine = ticket;
  const load = async () => {
    if (busy || h.end || mine !== ticket) return;
    busy = true;
    more.replaceChildren('Завантажую…');
    try {
      const known = new Set(h.items.map((a) => a.url));
      const fresh = (await fetcher(h.page + 1)).filter((a) => !known.has(a.url));
      if (mine !== ticket) return;
      h.page++;
      h.end = !fresh.length || h.page >= maxPages;
      h.items.push(...fresh);
      grid.append(...fresh.map((a) => card(a, { sub: a.episodes })));
      more.replaceChildren(h.items.length ? '' : emptyText);
    } catch (e) {
      if (mine === ticket) more.replaceChildren(note(fail(e) + '.', () => { load(); }));
      return;
    } finally { busy = false; }
    near();
  };
  const near = () => { if (view.scrollTop + view.clientHeight > view.scrollHeight - 900) load(); };
  view.onscroll = near;
  if (h.items.length) requestAnimationFrame(near); else load();
}

const PAGES = {
  continue() {
    view.append(heading('Продовжити'));
    if (!S.history.length) return view.append(note('Тут з\'явиться те, що ти почав дивитися на ПК або на проекторі.'));
    view.append(el('div', { class: 'grid' }, S.history.map((a) => {
      const p = progressOf(a.p);
      const left = p && !isSeen(a.p) && p.pos > 30000 ? `, лишилося ${Math.max(1, Math.round((p.dur - p.pos) / 60000))} хв` : p && isSeen(a.p) ? ', переглянуто' : '';
      return card(a, { p: a.p, history: true, sub: a.episode + left });
    })));
  },

  new(h) {
    view.append(heading('Новинки'));
    infiniteGrid(h, (n) => Site.latest(n), 'Сайт не повернув жодного аніме.');
  },

  season(h) {
    const all = Site.seasons();
    h.tag ||= all[0];
    h.sort ||= 'rating';
    const pick = el('select', { 'aria-label': 'Сезон', onchange: (e) => { h.tag = e.target.value; h.scroll = 0; draw(); } }, all.map((s) => el('option', { selected: s === h.tag }, s)));
    view.append(el('div', { class: 'bar' }, el('h1', {}, h.tag), el('div', { class: 'chips' }, pick,
      [['rating', 'За рейтингом'], ['news_read', 'За переглядами']].map(([k, t]) => el('button', { 'aria-pressed': h.sort === k, onclick: () => { h.sort = k; h.scroll = 0; draw(); } }, t)))));
    fillGrid(() => cached(h.tag + h.sort, () => Site.season(h.tag, h.sort)), 'За цей сезон поки нічого немає.');
  },

  watch: (h) => listPage(h, WATCH),
  will: (h) => listPage(h, WILL),
  seen: (h) => listPage(h, SEEN),

  search(h) {
    view.append(heading(`Пошук: ${h.q}`));
    $('#search').value = h.q;
    infiniteGrid(h, (n) => cached(`?${h.q}#${n}`, () => Site.search(h.q, n)), 'Нічого не знайдено. Спробуй іншу назву, українською або англійською.', 10);
  },

  anime: animePage
};

/** Same rules as on the projector: titles that came from the site have no date. */
function filterList(list, status, days, newest, now = Date.now()) {
  const all = Object.values(list).filter((x) => x.status === status);
  const from = days === 0 ? 0 : days === 1 ? new Date(now).setHours(0, 0, 0, 0) : now - days * 864e5;
  const dated = all.filter((x) => x.added > 0 && x.added >= from).sort((a, b) => (newest ? b.added - a.added : a.added - b.added));
  return days === 0 ? dated.concat(all.filter((x) => !(x.added > 0))) : dated;
}

function listPage(h, st) {
  h.days ??= 0;
  h.newest ??= true;
  const set = (o) => { Object.assign(h, o, { scroll: 0 }); draw(); };
  view.append(el('div', { class: 'bar' }, el('h1', {}, LIST[st]),
    el('div', { class: 'chips' }, PERIODS.map(([d, t]) => el('button', { 'aria-pressed': h.days === d, onclick: () => set({ days: d }) }, t)),
      el('button', { onclick: () => set({ newest: !h.newest }) }, h.newest ? 'Спершу нові ↓' : 'Спершу давні ↑'))));
  const items = filterList(S.list, st, h.days, h.newest);
  const date = (t) => (t > 0 ? 'Додано ' + new Date(t).toLocaleDateString('uk', { day: 'numeric', month: 'long', ...(new Date(t).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }) : 'Із сайту');
  if (items.length) return view.append(el('div', { class: 'grid' }, items.map((a) => card(a, { plain: true, sub: date(a.added) }))));
  view.append(note(Object.values(S.list).some((x) => x.status === st) ? 'За цей час нічого не додано. Вибери інший період.' : 'Список порожній. Клацни правою кнопкою на будь-якому аніме, щоб додати його сюди.'));
}

// ---------------------------------------------------------------- anime page

/** The episode that was started, else the one after the last watched. */
function nextIndex(eps) {
  let last = -1;
  eps.forEach((e, i) => { if (isSeen(e.h) || isStarted(e.h)) last = i; });
  if (last < 0) return 0;
  return isStarted(eps[last].h) ? last : Math.min(last + 1, eps.length - 1);
}
const epName = (e) => { const s = Site.short(e.name); return /^\d/.test(s) ? `серію ${s}` : e.name; };

async function animePage(h) {
  const mine = ticket;
  const a = h.a;
  const info = el('div', { class: 'info' }, el('h1', {}, a.title), el('div', { class: 'more' }, 'Завантажую серії…'));
  view.append(el('div', { class: 'details' }, a.poster ? el('img', { class: 'poster', src: a.poster, alt: '' }) : el('div', { class: 'poster' }), info));
  let d;
  try {
    d = await cached('a' + a.url, () => Site.details(a.url));
  } catch (e) {
    if (mine === ticket) info.lastChild.replaceWith(note(fail(e) + '.', draw));
    return;
  }
  if (mine !== ticket) return;
  d.sources.forEach((s) => s.episodes.forEach((e) => { e.h = hash(e.iframe); }));
  const item = { id: a.id || d.id, title: a.title || d.title, url: a.url, poster: a.poster || d.poster };
  h.d = d;

  const pickSource = () => Math.max(0, d.sources.findIndex((s) => s.id === S.source[item.id]?.src));
  const render = () => {
    const cur = pickSource();
    const src = d.sources[cur];
    const st = statusOf(item.id);
    const lists = STATUSES.map((s) => el('button', { 'aria-pressed': st === s, onclick: async () => { await api.list(item, st === s ? 0 : s); await reload(); drawNav(); render(); } }, LIST[s]));
    const out = [el('h1', {}, item.title)];
    if (!src) {
      out.push(el('div', { class: 'actions' }, lists), note('Серій поки немає, або сайт показує їх лише після входу.'));
    } else {
      const n = nextIndex(src.episodes), e = src.episodes[n], p = progressOf(e.h);
      out.push(el('div', { class: 'actions' },
        el('button', { class: 'main', onclick: () => openPlayer(item, d, cur, n) }, isStarted(e.h) ? `Продовжити ${epName(e)} з ${clock(p.pos / 1000)}` : `Дивитися ${epName(e)}`), lists));
      out.push(sourceChips(d.sources, cur, async (i) => { await api.source(item.id, d.sources[i].id); await reload(); render(); }));
      out.push(el('div', { class: 'block' }, el('h2', {}, `Серії, ${src.episodes.length}`), el('div', { class: 'eps' }, src.episodes.map((x, i) => {
        const s = Site.short(x.name), pr = progressOf(x.h);
        return el('button', {
          class: [s.length > 5 ? 'wide' : '', isSeen(x.h) ? 'seen' : '', i === n ? 'next' : ''].join(' ').trim(),
          title: x.name + (isSeen(x.h) ? ', переглянуто' : isStarted(x.h) ? `, зупинка на ${clock(pr.pos / 1000)}` : ''),
          onclick: () => openPlayer(item, d, cur, i),
          oncontextmenu: (ev) => {
            ev.preventDefault();
            const mark = (pos) => async () => { await api.progress(x.iframe, pos, pr?.dur || 1440000); await reload(); render(); };
            openMenu(ev.clientX, ev.clientY, [isSeen(x.h) ? ['Позначити непереглянутою', mark(0)] : ['Позначити переглянутою', mark(pr?.dur || 1440000)]]);
          }
        }, (isSeen(x.h) ? '✓ ' : '') + s, isStarted(x.h) ? el('span', { class: 'pbar' }, el('i', { style: `width:${pr.pos / pr.dur * 100}%` })) : null);
      }))));
    }
    if (d.description) out.push(el('p', { class: 'text' }, d.description));
    info.replaceChildren(...out);
  };
  h.render = render;
  render();
  if (here.scroll) view.scrollTop = here.scroll;
}

/** First who dubbed it, then which player: the site mixes both in one long list. */
function sourceChips(sources, cur, pick) {
  const studios = new Map();
  sources.forEach((s, i) => { const k = s.kind + '|' + s.studio; if (!studios.has(k)) studios.set(k, []); studios.get(k).push(i); });
  const now = sources[cur];
  const mine = studios.get(now.kind + '|' + now.studio);
  return el('div', { class: 'block' },
    el('h2', {}, 'Озвучка'),
    el('div', { class: 'chips' }, [...studios.values()].map((ids) => {
      const s = sources[ids[0]];
      const same = ids.find((i) => sources[i].player === now.player) ?? ids[0];
      return el('button', { 'aria-pressed': ids === mine, onclick: () => { if (ids !== mine) pick(same); } }, s.studio, el('small', {}, `${s.kind ? s.kind.toLowerCase() + ', ' : ''}${Math.max(...ids.map((i) => sources[i].episodes.length))}`));
    })),
    mine.length > 1 ? el('div', { class: 'chips' }, mine.map((i) => el('button', { 'aria-pressed': i === cur, onclick: () => { if (i !== cur) pick(i); } }, 'Плеєр ' + (sources[i].player || i + 1)))) : null);
}

// ---------------------------------------------------------------- Media Session

function updateMediaSession(item, ep) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.title,
      artist: ep.name,
      artwork: item.poster ? [{ src: item.poster, sizes: '300x450' }] : []
    });
    navigator.mediaSession.setActionHandler('play', () => command('play'));
    navigator.mediaSession.setActionHandler('pause', () => command('pause'));
    navigator.mediaSession.setActionHandler('seekbackward', () => jump(-setting('step', 10)));
    navigator.mediaSession.setActionHandler('seekforward', () => jump(setting('step', 10)));
    navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
  } catch (_) {}
}
function clearMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack']) {
      navigator.mediaSession.setActionHandler(a, null);
    }
  } catch (_) {}
}

// ---------------------------------------------------------------- player

let P = null; // what is playing

/** to our own player or to the one of the site, whichever is on the screen */
const command = (name, value) => (P?.own ? P.own.command(name, value) : api.command(name, value));

async function openPlayer(item, d, source, index) {
  P = { item, d, source, index, t: 0 };
  $('#player').hidden = false;
  const btn = (t, title, f, extra = {}) => el('button', { title, onclick: (e) => { f(e); e.currentTarget.blur(); }, ...extra }, t);
  $('#player').replaceChildren(
    el('div', { class: 'edge', onmouseenter: () => peek() }),
    el('div', { class: 'pbarTop' },
      btn('← Назад', 'Назад (Esc)', closePlayer),
      el('div', { class: 't' }, el('b', {}, item.title), el('span', { id: 'pName' }), el('span', { id: 'pInfo' })),
      btn('◀', 'Попередня серія (P)', () => step(-1), { 'aria-label': 'Попередня серія' }), btn('▶', 'Наступна серія (N)', () => step(1), { 'aria-label': 'Наступна серія' }),
      btn('Опенінг', 'Пропустити опенінг (S)', skip),
      el('button', { id: 'pRate', title: 'Швидкість ( < і > )', onclick: (e) => rateMenu(e) }, String(setting('rate', 1)).replace('.', ',') + '×'),
      btn('Мініплеєр', 'Відео в маленькому вікні поверх інших', () => command('pip')),
      btn('Серії', 'Показати або сховати список', () => { const r = $('.rail'); r.hidden = !r.hidden; api.setting('rail', !r.hidden); S.settings.rail = !r.hidden; }),
      btn('На весь екран', 'F', () => api.fullscreen())),
    el('div', { class: 'pbody' }, el('div', { class: 'stage' }), el('div', { class: 'rail', hidden: !setting('rail', true) })));
  await play(source, index);
}

const cur = () => P.d.sources[P.source].episodes[P.index];

/** at: seconds to continue from; by default the saved place */
async function play(source, index, at) {
  await saveNow();
  if (!P) return;
  P.source = source;
  P.index = index;
  P.last = null;
  P.ready = false;
  P.ended = false;
  P.settle = 0;
  P.opened0 = 0;
  P.nudges = 0;
  P.opened = Date.now();
  P.token = {}; // changes with every opened episode
  const e = cur(), saved = progressOf(e.h);
  P.at = at ?? (saved && isStarted(e.h) && saved.pos < saved.dur - 60000 ? saved.pos / 1000 : 0);
  $('#pName').textContent = e.name;
  $('#pInfo').textContent = '';
  P.own?.destroy();
  P.own = null;
  $('.stage').replaceChildren(el('div', { class: 'spin' }));
  updateMediaSession(P.item, e);
  const now = P, token = P.token;
  const stream = setting('own', true) && !P.failed?.has(e.iframe) ? await api.stream(e.iframe) : null;
  if (P !== now || P.token !== token) return; // another episode was chosen meanwhile
  if (stream) {
    P.own = ownPlayer($('.stage'), stream, {
      at: P.at, volume: setting('volume', 1), quality: setting('quality', 'max'), subs: setting('subs', true),
      rate: setting('rate', 1), step: setting('step', 10),
      onChange: (k, v) => { S.settings[k] = v; api.setting(k, v); },
      onMove: () => { P.settle = 0; },
      onRate: (ev) => rateMenu(ev),
      onFail: () => {
        // for example, the video was moved: the player of the site knows better
        if (P !== now || P.token !== token) return;
        toast('Відкриваю плеєр сайту');
        (P.failed ||= new Set()).add(e.iframe);
        play(source, index, P.last?.pos > 5 ? P.last.pos : P.at || undefined);
      }
    });
  } else {
    const w = document.createElement('webview');
    w.setAttribute('partition', 'persist:player');
    w.setAttribute('httpreferrer', BASE + '/');
    w.setAttribute('src', e.iframe);
    $('.stage').replaceChildren(w);
  }
  P.opened = Date.now();
  P.item.id && await api.source(P.item.id, P.d.sources[source].id);
  await api.history(P.item, e.name, e.iframe);
  await reload();
  drawRail();
  clearInterval(P.timer);
  P.timer = setInterval(tick, 1000);
}

function drawRail() {
  if (!P) return;
  const rail = $('.rail');
  if (!rail) return;
  const src = P.d.sources[P.source];
  const label = (s) => [s.studio, s.kind.toLowerCase(), s.player].filter(Boolean).join(', ');
  rail.replaceChildren(
    el('select', { 'aria-label': 'Озвучка', onchange: (e) => switchSource(Number(e.target.value)) }, P.d.sources.map((s, i) => el('option', { value: i, selected: i === P.source }, label(s)))),
    ...src.episodes.map((e, i) => el('button', { class: i === P.index ? 'now' : isSeen(e.h) ? 'seen' : '', onclick: () => { if (i !== P.index) play(P.source, i); } },
      e.name, el('small', {}, i === P.index ? 'зараз' : isSeen(e.h) ? '✓' : isStarted(e.h) ? clock(progressOf(e.h).pos / 1000) : ''))));
  $('.rail .now')?.scrollIntoView({ block: 'nearest' });
}

/** Another dub of the same episode, from the same second. */
function switchSource(i) {
  const n = Site.short(cur().name);
  const j = P.d.sources[i].episodes.findIndex((e) => Site.short(e.name) === n);
  if (j < 0) { toast('Тут ще немає цієї серії'); return drawRail(); }
  play(i, j, P.last && P.last.pos > 5 ? P.last.pos : undefined);
}

let ticking = false;
async function tick() {
  if (!P || ticking) return;
  ticking = true;
  const now = P, ep = cur(), token = P.token;
  try {
    const v = await (P.own ? P.own.video() : api.video());
    if (P !== now || P.token !== token) return;
    if (v?.ad) { $('#pInfo').textContent = 'реклама плеєра, серія почнеться за мить'; P.opened0 = Date.now(); return; }
    if (!v && P.own) return;
    if (!v) {
      const passed = (Date.now() - (P.opened0 || P.opened)) / 1000;
      if (passed > 3 + P.nudges * 6 && P.nudges < 4) { P.nudges++; await api.nudge(); }
      if (passed > 25 && P.nudges < 9) { P.nudges = 9; $('#pInfo').textContent = 'Не йде? Вибери інший плеєр у списку справа'; }
      return;
    }
    if (!P.ready) {
      P.ready = true;
      P.settle = 3;
      // the site's player has its own memory of the place; ours is the one shared with the projector
      if (Math.abs(v.pos - P.at) > 5) await command('seekTo', P.at);
      if (P.at > 0) toast(`Продовжую з ${clock(P.at)}`);
      if (v.paused) await command('play');
      if (setting('rate', 1) !== 1) await command('rate', S.settings.rate);
      return;
    }
    if (P.settle > 0) {
      P.settle--;
      if (Math.abs(v.pos - P.at) > 15) { await command('seekTo', P.at); return; }
    }
    P.last = v;
    $('#pInfo').textContent = v.h ? Math.max(v.h, Math.round(v.w * 9 / 16)) + 'p' : '';
    $('#pRate').textContent = String(v.rate).replace('.', ',') + '×';
    if (++P.t % 5 === 0 && !v.paused) await api.progress(ep.iframe, v.pos * 1000, v.dur * 1000);
    if ((v.ended || v.dur - v.pos < 0.6) && !P.ended) {
      P.ended = true;
      await api.progress(ep.iframe, v.dur * 1000, v.dur * 1000);
      P.last = null;
      if (setting('autoNext', true) && P.index + 1 < P.d.sources[P.source].episodes.length) { toast('Наступна серія'); await play(P.source, P.index + 1); }
      else { await reload(); drawRail(); }
    } else if (!v.ended && v.dur - v.pos > 2) P.ended = false;
  } finally { ticking = false; }
}

async function saveNow() {
  if (P?.last && P.last.dur) await api.progress(cur().iframe, P.last.pos * 1000, P.last.dur * 1000);
}

async function closePlayer() {
  if (!P) return;
  const p = P;
  await saveNow();
  clearInterval(p.timer);
  p.own?.destroy();
  P = null;
  clearMediaSession();
  $('#player').hidden = true;
  $('#player').replaceChildren();
  api.fullscreen(false);
  api.sync();
  await reload();
  drawNav();
  if (here.name === 'anime') here.render?.(); else draw();
  view.focus();
}

function step(n) {
  const j = P.index + n;
  if (j < 0) toast('Це перша серія');
  else if (j >= P.d.sources[P.source].episodes.length) toast('Це остання серія');
  else play(P.source, j);
}
async function jump(sec) {
  const v = await command('seekBy', sec);
  if (v) { if (P) { P.last = v; P.settle = 0; } toast(`${sec > 0 ? '+' : '−'}${Math.abs(sec)} с, ${clock(v.pos)}`); }
}
const skip = () => jump(setting('skip', 85));
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
async function rate(r) {
  S.settings.rate = r;
  api.setting('rate', r);
  const v = await command('rate', r);
  if (v) { $('#pRate').textContent = String(r).replace('.', ',') + '×'; toast(`Швидкість ${String(r).replace('.', ',')}×`); }
}
function rateMenu(e) {
  const b = e.currentTarget.getBoundingClientRect();
  const curRate = P?.last?.rate || setting('rate', 1);
  openMenu(b.left, b.bottom + 4, RATES.map((r) => [(Math.abs(r - curRate) < 0.01 ? '✓ ' : '') + String(r).replace('.', ',') + '×', () => rate(r)]), b);
}
let peekTimer;
function peek() {
  const b = $('.pbarTop');
  b?.classList.add('show');
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => b?.classList.remove('show'), 3000);
}

// the same physical keys work in the Ukrainian layout
const LAYOUT = { а: 'f', т: 'n', з: 'p', і: 's', ь: 'm', б: '<', ю: '>', ',': '<', '.': '>' };
async function playerKey(key) {
  if (!P) return;
  let k = key.length === 1 ? key.toLowerCase() : key;
  k = LAYOUT[k] || k;
  const st = setting('step', 10);
  if (k === ' ') { const v = await command('toggle'); if (v) toast(v.paused ? 'Пауза' : 'Грає'); }
  else if (k === 'ArrowLeft') jump(-st);
  else if (k === 'ArrowRight') jump(st);
  else if (k === 'ArrowUp') command('volume', 0.1);
  else if (k === 'ArrowDown') command('volume', -0.1);
  else if (k === 'f' || k === 'F11') api.fullscreen();
  else if (k === 'n') step(1);
  else if (k === 'p') step(-1);
  else if (k === 's') skip();
  else if (k === 'm') command('mute');
  else if (k === '<' || k === '>') {
    const now = P.last?.rate || 1, i = RATES.reduce((b, r, j) => (Math.abs(r - now) < Math.abs(RATES[b] - now) ? j : b), 0);
    rate(RATES[Math.min(RATES.length - 1, Math.max(0, i + (k === '>' ? 1 : -1)))]);
  } else if (k === 'Escape') { if (document.body.classList.contains('fs')) api.fullscreen(false); else closePlayer(); }
}

// ---------------------------------------------------------------- settings

let settingsToken = 0;
function settings() {
  const myToken = ++settingsToken;
  const d = $('#dialog');
  const s = S.sync;
  const address = el('input', { type: 'text', id: 'srv', placeholder: '192.168.0.130', value: s.url.replace(/^http:\/\//, ''), spellcheck: 'false' });
  const waitNote = s.waiting > 0 ? ` У черзі: ${s.waiting}.` : '';
  const state = el('p', { id: 'srvState' }, s.url
    ? (s.error ? `${s.error}. Зміни не загубляться, передам пізніше.${waitNote}` : `Працює. Остання: ${s.last ? new Date(s.last).toLocaleTimeString('uk') : 'ще не було'}.${waitNote}`)
    : 'Місце в серії, історія, озвучка й списки будуть спільні з проектором.');
  const connect = async (url) => {
    state.textContent = 'Підключаюся…';
    S = await api.connect(url);
    if (settingsToken !== myToken || !d.open) return;
    settings();
    drawNav();
    draw();
  };
  const syncNow = async () => {
    state.textContent = 'Синхронізую…';
    S = await api.sync();
    if (settingsToken !== myToken || !d.open) return;
    settings();
    drawNav();
    toast(S.sync.error ? S.sync.error : 'Синхронізовано');
  };
  const number = (k, def, min, max, label) => el('label', { class: 'row' }, label, el('input', {
    type: 'number', min, max, value: setting(k, def),
    onchange: (e) => { const v = Math.min(max, Math.max(min, Number(e.target.value) || def)); e.target.value = v; S.settings[k] = v; api.setting(k, v); }
  }));
  const backupMsg = el('p', { class: 'muted', style: 'margin:0' });
  d.replaceChildren(
    el('h2', {}, 'Синхронізація з проектором'), state,
    el('div', { class: 'row' }, address, el('button', { class: 'main', onclick: () => address.value.trim() && connect(address.value) }, 'Підключити')),
    el('div', { class: 'row' },
      el('div', { class: 'btns' },
        el('button', {
          onclick: async () => {
            state.textContent = 'Шукаю сервер у мережі…';
            const u = await api.discover();
            if (settingsToken !== myToken || !d.open) return;
            if (u) connect(u); else state.textContent = 'Сервер не знайдено. Введи його адресу вручну.';
          }
        }, 'Знайти сервер'),
        s.url ? el('button', { onclick: syncNow }, 'Синхронізувати') : null),
      s.url ? el('button', { onclick: () => connect('') }, 'Вимкнути') : null),
    el('h2', { style: 'margin-top:22px' }, 'Перегляд'),
    el('label', { class: 'row' }, 'Вмикати наступну серію самостійно', el('input', { type: 'checkbox', checked: setting('autoNext', true), onchange: (e) => { S.settings.autoNext = e.target.checked; api.setting('autoNext', e.target.checked); } })),
    el('label', { class: 'row' }, 'Власний плеєр без реклами для Ashdi', el('input', { type: 'checkbox', checked: setting('own', true), onchange: (e) => { S.settings.own = e.target.checked; api.setting('own', e.target.checked); } })),
    number('skip', 85, 10, 300, 'Довжина опенінгу, с'), number('step', 10, 1, 120, 'Крок перемотки, с'),
    el('h2', { style: 'margin-top:22px' }, 'Резервна копія'),
    el('div', { class: 'row' },
      el('div', { class: 'btns' },
        el('button', {
          onclick: async () => {
            try {
              const r = await api.backup();
              if (r?.ok) { backupMsg.textContent = 'Збережено резервну копію.'; toast('Копію збережено'); }
            } catch (e) { backupMsg.textContent = 'Помилка експорту: ' + fail(e); }
          }
        }, 'Експорт JSON'),
        el('button', {
          onclick: async () => {
            try {
              const r = await api.restore();
              if (r?.ok) {
                await reload();
                drawNav();
                draw();
                const c = r.counts || {};
                backupMsg.textContent = `Імпортовано: історія ${c.history || 0}, списки ${c.list || 0}, прогрес ${c.progress || 0}.`;
                toast('Дані імпортовано');
              }
            } catch (e) { backupMsg.textContent = 'Помилка імпорту: ' + fail(e); }
          }
        }, 'Імпорт JSON')),
      backupMsg),
    el('h2', { style: 'margin-top:22px' }, 'Гарячі клавіші'),
    el('div', { class: 'keys' },
      el('span', {}, el('kbd', {}, 'Пробіл'), ' Пауза / старт'),
      el('span', {}, el('kbd', {}, '← / →'), ' Перемотка'),
      el('span', {}, el('kbd', {}, '↑ / ↓'), ' Гучність'),
      el('span', {}, el('kbd', {}, 'M'), ' Без звуку'),
      el('span', {}, el('kbd', {}, 'S'), ' Пропустити опенінг'),
      el('span', {}, el('kbd', {}, 'N / P'), ' Наст. / попер. серія'),
      el('span', {}, el('kbd', {}, '< / >'), ' Швидкість'),
      el('span', {}, el('kbd', {}, 'F'), ' На весь екран')),
    el('div', { class: 'end' }, el('span', { class: 'ver' }, `AniTube PC ${APP_VERSION}`), el('button', { onclick: () => d.close() }, 'Готово')));
  d.onclose = () => { settingsToken++; };
  if (!d.open) d.showModal();
}

// ---------------------------------------------------------------- start

const reload = async () => { S = await api.store(); };
let BASE = '';

document.addEventListener('keydown', (e) => {
  if (!$('#menu').hidden) {
    const b = [...$('#menu').children], i = b.indexOf(document.activeElement);
    if (e.key === 'Escape') { closeMenu(); e.preventDefault(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { b[(i + (e.key === 'ArrowDown' ? 1 : b.length - 1)) % b.length].focus(); e.preventDefault(); }
    return;
  }
  if ($('#dialog').open) return;
  if (P) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.target.closest?.('select')) return;
    if (e.key === 'Tab' || e.key === 'Enter') return;
    e.preventDefault();
    return playerKey(e.key);
  }
  if ((e.ctrlKey && e.code === 'KeyF') || (e.key === '/' && e.target.tagName !== 'INPUT')) { e.preventDefault(); $('#search').select(); }
  else if (e.altKey && e.key === 'ArrowLeft') back();
  else if (e.key === 'Escape') { if (e.target === $('#search')) view.focus(); else back(); }
});
document.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); back(); } });
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#menu')) closeMenu(); });
addEventListener('blur', closeMenu);
$('#back').onclick = back;
$('#syncState').onclick = settings;
$('#searchForm').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#search').value.trim();
  if (q.length < 2) return;
  view.focus();
  go({ name: 'search', q }, here.name !== 'search' || here.q !== q);
};

(async () => {
  BASE = await api.base();
  Site.init(BASE, (p, form, ajax) => api.page(p, form, ajax));
  await reload();
  api.on('key', playerKey);
  api.on('fullscreen', (on) => { document.body.classList.toggle('fs', on); if (on) peek(); });
  api.on('flush', async () => {
    try { await saveNow(); } catch (_) {}
    api.flushed();
  });
  api.on('store', (s) => {
    // something came from the projector
    S = s;
    drawNav();
    if (P) {
      // avoid closing an open dubbing dropdown when background sync arrives
      if (document.activeElement?.closest?.('.rail select')) return;
      return drawRail();
    }
    if ((here.name === 'continue' || PAGE_OF[here.name])) { here.scroll = view.scrollTop; draw(); }
    else here.render?.();
  });
  if (!S.history.length) here = { name: 'new' };
  draw();
})();
