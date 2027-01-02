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
let APP_VERSION = '';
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
/** new episodes nobody has begun to watch yet, neither here nor on the projector */
const freshOf = (id) => (statusOf(id) === WATCH ? (S.fresh[id]?.eps || []).filter((e) => !e.h.some((h) => isSeen(h) || isStarted(h))) : []);
const isStarted = (h) => { const p = progressOf(h); return !!p && p.pos > 30000 && !isSeen(h); };

let toastTimer;
function toast(t) {
  const x = $('#toast');
  x.textContent = t;
  x.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => x.classList.remove('on'), 1400 + Math.max(0, t.length - 24) * 45); // longer texts need time to be read
}
const fail = (e) => {
  const m = String(e?.message || e).replace(/^Error invoking remote method '\w+': (\w*Error: )?/, '');
  return /[а-яі]/i.test(m) ? m : /HTTP (\d+)/.test(m) ? `Сайт відповів помилкою ${RegExp.$1}` : "Немає зв'язку із сайтом";
};

// ---------------------------------------------------------------- moving between pages

const past = [];
let here = { name: 'home' };
let ticket = 0; // answers for a page that is no longer open are dropped

function go(page, keep = true) {
  fpanel = null; // the panel of friends would lie over the new page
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
  hidePeek();
  view.replaceChildren();
  view.onscroll = null;
  $('#back').disabled = !past.length;
  if (here.name !== 'search') $('#search').value = '';
  drawNav();
  PAGES[here.name](here);
  if (here.scroll) requestAnimationFrame(() => { view.scrollTop = here.scroll; });
}

const NAV = [
  ['home', 'Головна', 'M4 11l8-7 8 7v8a1.500 1.500 0 0 1-1.500 1.500H15v-6H9v6H5.500A1.500 1.500 0 0 1 4 19z'],
  ['new', 'Новинки', 'M12 3l2.600 5.600 6 .8-4.400 4.200 1.100 6L12 16.700 6.700 19.600l1.100-6L3.400 9.400l6-.8z'],
  ['season', 'Сезони', 'M5 6h14a1.500 1.500 0 0 1 1.500 1.500v11A1.500 1.500 0 0 1 19 20H5a1.500 1.500 0 0 1-1.500-1.500v-11A1.500 1.500 0 0 1 5 6zM3.500 10.500h17M8 3.500V7M16 3.500V7'],
  ['pick', 'Що подивитися', 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM15.500 8.500l-2 5-5 2 2-5z'],
  ['wheel', 'Колесо', 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM12 3.500v17M4.600 7.700l14.800 8.600M19.400 7.700L4.600 16.300'],
  ['stats', 'Статистика', 'M5 20v-7M12 20V4M19 20v-10']
];
/** a drawing of thin lines, 24 by 24 */
function lines(d, size = 20) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, class: 'lines', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}
function drawNav() {
  const count = (st) => Object.values(S.list).filter((x) => x.status === st).length;
  const fresh = Object.keys(S.fresh).reduce((n, id) => n + freshOf(id).length, 0);
  const item = (n, t, mark, ...more) => el('button', { 'aria-current': here.name === n || (n === 'home' && here.name === 'continue') ? 'page' : null, onclick: () => { if (here.name !== n) go({ name: n }); } }, mark, el('span', {}, t), ...more);
  $('#nav').replaceChildren(...NAV.map(([n, t, d]) => item(n, t, lines(d))),
    el('h2', {}, 'Мої списки'),
    ...STATUSES.map((st) => item(Object.keys(PAGE_OF).find((k) => PAGE_OF[k] === st), LIST[st], el('i', { class: 'dot s' + st }), el('small', {}, st === WATCH && fresh ? el('b', { title: 'Нові серії' }, `+${fresh}`) : null, count(st)))));
  const b = $('#syncState');
  // the dot on the gear: green, the account and (if turned on) the projector are both fine; orange, one of them is not; no dot, neither is used
  // the projector is an extra: it counts only for those who turned it on
  const tv = withProjector();
  const tvBad = tv && (S.sync.url ? S.sync.error : 'Ще не підключено'), me = S.site.name, siteBad = me ? siteError : tv && 'Не підключено';
  const bad = tvBad || siteBad, on = me;
  b.className = 'gear' + (bad ? ' bad' : on ? ' on' : '');
  b.title = ['Налаштування', `Акаунт anitube: ${me ? siteBad || me : 'не підключено'}`, tv && `Проектор: ${tvBad || 'синхронізовано'}`].filter(Boolean).join('\n');
  b.setAttribute('aria-label', b.title);
  drawFriends();
}
const withProjector = () => setting('projector', !!S.sync.url);

// ---------------------------------------------------------------- cards

function card(a, opt = {}) {
  const st = statusOf(a.id);
  const p = opt.p && progressOf(opt.p);
  const fresh = freshOf(a.id).length;
  return el('button', {
    class: 'card', title: a.title,
    onclick: () => go({ name: 'anime', a, play: opt.p }),
    oncontextmenu: (e) => { e.preventDefault(); cardMenu(e, a, opt); }
  },
  el('span', { class: 'pic' },
    a.poster ? el('img', { src: a.poster, alt: '', loading: 'lazy' }) : null,
    st && !opt.plain ? el('span', { class: 'tag' }, LIST[st]) : null,
    a.rating ? el('span', { class: 'tag r' }, a.rating.toFixed(1).replace('.', ',')) : null,
    fresh ? el('span', { class: 'tag new' }, `+${series(fresh)}`) : null,
    friendMarks(a.id, opt.friend),
    p && p.dur ? el('span', { class: 'pbar' }, el('i', { style: `width:${Math.min(100, p.pos / p.dur * 100)}%` })) : null),
  el('span', { class: 'name' }, a.title),
  opt.sub ? el('span', { class: 'sub' }, opt.sub) : null);
}

function cardMenu(e, a, opt) {
  const st = statusOf(a.id);
  const items = [['Відкрити', () => go({ name: 'anime', a, play: opt.p })]];
  for (const s of STATUSES) if (st !== s) items.push([`Додати в «${LIST[s]}»`, () => setList(a, s)]);
  if (st) items.push([`Прибрати з «${LIST[st]}»`, () => setList(a, 0)]);
  items.push(inWheel(a.id) ? ['Прибрати з колеса', () => { wheelRemove(a.id); toast('Прибрано з колеса'); }]
    : ['Додати в колесо', () => { if (wheelAdd([{ id: a.id, title: a.title, url: a.url, poster: a.poster }])) toast('Додано в колесо'); }]);
  if (opt.history) items.push(['Прибрати з «Продовжити»', async () => { await api.unhistory(a.url); await reload(); draw(); }]);
  if (freshOf(a.id).length) items.push(['Прибрати позначку нових серій', async () => { await api.freshClear(a.id); await reload(); here.scroll = view.scrollTop; draw(); }]);
  openMenu(e.clientX, e.clientY, items);
}

// ---- a quick look at an anime: big poster and what it is about, while the mouse is over its name
let peekWait = null, peekOf = null;
function hidePeek() { clearTimeout(peekWait); peekOf = null; $('#peek').hidden = true; }
function withPeek(node, a) {
  if (!a.url) return node;
  const on = () => { clearTimeout(peekWait); peekWait = setTimeout(() => { if (node.isConnected) showPeek(node, a); }, 160); };
  node.addEventListener('mouseenter', on);
  node.addEventListener('focusin', on);
  node.addEventListener('mouseleave', hidePeek);
  node.addEventListener('focusout', hidePeek);
  return node;
}
function showPeek(node, a) {
  const box = $('#peek');
  peekOf = a;
  const fill = (b, wait) => {
    const facts = b && [b.year, b.episodes && b.episodes + ' серій', b.genres].filter(Boolean).join(' · ');
    const st = statusOf(a.id);
    box.replaceChildren(a.poster || b?.poster ? el('img', { src: a.poster || b.poster, alt: '' }) : el('i', {}), el('div', {},
      el('b', {}, a.title),
      b?.rating || st ? el('span', { class: 'gold' }, [b?.rating ? '★ ' + b.rating.toFixed(1).replace('.', ',') : '', LIST[st]].filter(Boolean).join(' · ')) : null,
      facts ? el('span', { class: 'facts' }, facts) : null,
      friendText(a.id) ? el('span', { class: 'gold' }, friendText(a.id)) : null,
      el('p', {}, wait ? 'Завантажую…' : b?.description || 'Опису на сайті немає.')));
    box.hidden = false;
    // beside the list, so that it does not cover the other names; if there is no room, over or under the line
    const r = (node.closest('.witem') || node).getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    const side = r.left - w - 14 >= 8;
    const top = side ? r.top + r.height / 2 - h / 2 : r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : r.top - h - 8;
    box.style.left = Math.max(8, side ? r.left - w - 14 : Math.min(r.left, innerWidth - w - 8)) + 'px';
    box.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px';
  };
  const known = cache.get('b' + a.url);
  fill(known?.v, !known);
  if (!known) cached('b' + a.url, () => Source.brief(a)).then((b) => { if (peekOf === a) fill(b); }).catch(() => { if (peekOf === a) fill({ description: 'Не вдалося завантажити опис.' }); });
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
  sitePush();
  toast(st ? `Додано в «${LIST[st]}»` : 'Прибрано зі списку');
  here.scroll = view.scrollTop;
  draw();
}

const heading = (t, ...right) => el('div', { class: 'bar' }, el('h1', {}, t), right.length ? el('div', { class: 'chips' }, ...right) : null);
const note = (t, again) => el('div', { class: 'note' }, t, again ? el('button', { onclick: async () => { await api.siteAgain(); again(); } }, 'Спробувати ще раз') : null);

async function fillGrid(load, empty, into = view) {
  const mine = ticket;
  const wait = el('div', { class: 'more' }, 'Завантажую…');
  into.append(wait);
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

const leftOf = (h) => {
  const p = progressOf(h);
  return !p ? '' : isSeen(h) ? ', переглянуто' : p.pos > 30000 ? `, лишилося ${Math.max(1, Math.round((p.dur - p.pos) / 60000))} хв` : '';
};
/** Mikai asks to be named */
const credit = () => (Source.primary() === 'mikai' ? el('p', { class: 'credit' }, 'Дані: ', el('a', { href: 'https://mikai.me', target: '_blank' }, 'mikai.me')) : '');

// ---- wide pictures of what is being watched: the address is remembered, so it is asked once
const wide = (() => { try { return JSON.parse(localStorage.wide || '{}'); } catch (_) { return {}; } })();
function keepWide(id, url) {
  if (wide[id] === url) return;
  wide[id] = url;
  const k = Object.keys(wide);
  if (k.length > 300) delete wide[k[0]];
  try { localStorage.wide = JSON.stringify(wide); } catch (_) {}
}
function wideCard(a) {
  const p = progressOf(a.p), img = el('img', { src: wide[a.id] || a.poster || '', alt: '', class: wide[a.id] ? '' : 'tall' });
  if (wide[a.id] === undefined && Source.primary() === 'mikai') cached('b' + a.url, () => Source.brief(a)).then((b) => { keepWide(a.id, b.banner || ''); if (b.banner) { img.src = b.banner; img.className = ''; } }).catch(() => {});
  return el('button', { class: 'card wide', title: a.title, onclick: () => go({ name: 'anime', a, play: a.p }), oncontextmenu: (e) => { e.preventDefault(); cardMenu(e, a, { p: a.p, history: true }); } },
    el('span', { class: 'pic' }, img, el('span', { class: 'play' }, lines('M8 5.200v13.600L19 12z', 24)), friendMarks(a.id),
      p?.dur ? el('span', { class: 'pbar' }, el('i', { style: `width:${Math.min(100, p.pos / p.dur * 100)}%` })) : null),
    el('span', { class: 'name' }, a.title), el('span', { class: 'sub' }, a.episode + leftOf(a.p)));
}

const PAGES = {
  home(h) {
    if (S.history.length) {
      view.append(el('section', { class: 'part0' }, heading('Продовжити', S.history.length > 3 ? el('button', { onclick: () => go({ name: 'continue' }) }, 'Усе почате') : null),
        el('div', { class: 'wides' }, S.history.slice(0, 3).map(wideCard))));
    } else view.append(el('section', { class: 'part0' }, heading('Почни дивитися'), note('Вибери щось нижче або знайди через пошук. Тут з\'явиться те, що ти почав, і програма пам\'ятатиме хвилину.')));
    const fresh = el('section', { class: 'part0' }, el('div', { class: 'bar' }, el('h2', { class: 'h' }, 'Нові серії'), el('div', { class: 'chips' }, el('button', { onclick: () => go({ name: 'new' }) }, 'Усі новинки'))));
    view.append(fresh, credit());
    fillGrid(() => cached('home', () => Source.fresh(18)), 'Жодного аніме не прийшло.', fresh);
  },

  continue() {
    view.append(heading('Продовжити'));
    if (!S.history.length) return view.append(note('Тут з\'явиться те, що ти почав дивитися на ПК або на проекторі.'));
    view.append(el('div', { class: 'grid' }, S.history.map((a) => card(a, { p: a.p, history: true, sub: a.episode + leftOf(a.p) }))));
  },

  new(h) {
    view.append(heading('Новинки'));
    infiniteGrid(h, (n) => Source.latest(n), 'Жодного аніме не прийшло.');
  },

  season(h) {
    const all = Site.seasons();
    h.tag ||= all[0];
    h.sort ||= 'rating';
    const pick = el('select', { 'aria-label': 'Сезон', onchange: (e) => { h.tag = e.target.value; h.scroll = 0; draw(); } }, all.map((s) => el('option', { selected: s === h.tag }, s)));
    view.append(el('div', { class: 'bar' }, el('h1', {}, h.tag), el('div', { class: 'chips' }, pick,
      [['rating', 'За рейтингом'], ['news_read', 'За переглядами']].map(([k, t]) => el('button', { 'aria-pressed': h.sort === k, onclick: () => { h.sort = k; h.scroll = 0; draw(); } }, t)))));
    fillGrid(() => cached(h.tag + h.sort, () => Source.season(h.tag, h.sort)), 'За цей сезон поки нічого немає.');
  },

  pick: pickPage,
  wheel: wheelPage,
  friends: friendsPage,
  stats: statsPage,
  watch: (h) => listPage(h, WATCH),
  will: (h) => listPage(h, WILL),
  seen: (h) => listPage(h, SEEN),

  search(h) {
    view.append(heading(`Пошук: ${h.q}`));
    $('#search').value = h.q;
    infiniteGrid(h, (n) => cached(`?${h.q}#${n}`, () => Source.search(h.q, n)), 'Нічого не знайдено. Спробуй іншу назву, українською або англійською.', 10);
  },

  match: matchPage,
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
  if (st === WATCH) {
    items.sort((a, b) => !!freshOf(b.id).length - !!freshOf(a.id).length); // the rest keeps its order
    if (items.length) view.append(el('div', { class: 'bar' }, el('span', { class: 'sub', id: 'freshState' }, freshText()), el('button', { id: 'freshNow', disabled: !!freshRun, onclick: () => checkFresh(true) }, 'Перевірити нові серії')));
  }
  if (S.site.name) view.append(el('div', { class: 'bar' }, el('span', { class: 'sub', id: 'siteState' }, siteBusy ? 'Оновлюю списки…' : accountText()), el('button', { id: 'siteNow', disabled: siteBusy, onclick: refreshSite }, 'Оновити з сайту')));
  // the lists once came from the site, but nobody is signed in there now: say it instead of hiding the button
  else if (Object.values(S.list).some((x) => x.id > 0 && !x.added)) view.append(el('div', { class: 'bar' }, el('span', { class: 'sub warn', id: 'siteState' }, 'Акаунт anitube не підключено, тому списки із сайту не оновлюються.'), el('button', { id: 'siteNow', onclick: settings }, 'Підключити')));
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
  const poster = (src) => (src ? el('img', { class: 'poster', src, alt: '' }) : el('div', { class: 'poster' }));
  const page = el('article', { class: 'anime' }, el('div', { class: 'top' }, poster(a.poster), el('div', { class: 'info' }, el('h1', {}, a.title), el('div', { class: 'more' }, 'Завантажую серії…'))));
  view.append(page);
  let d;
  try {
    d = await cached('a' + a.url, () => Source.details(a));
  } catch (e) {
    if (mine === ticket) {
      const box = note(fail(e) + '.', draw);
      if (a.id > 0 && !Source.linked(a.id) && Source.primary() === 'mikai') {
        box.firstChild.after(' Це аніме не зв\'язане з Mikai: можливо, там воно зветься інакше.');
        box.append(el('button', { class: 'main', onclick: () => go({ name: 'match', a }) }, 'Знайти в Mikai'));
      }
      $('.more', page).replaceWith(box);
    }
    return;
  }
  if (mine !== ticket) return;
  joinPlayers(d);
  const item = { id: a.id || d.id, title: a.title || d.title, url: a.url, poster: a.poster || d.poster };
  if (d.banner) keepWide(item.id, d.banner);
  h.d = d;

  const pickSource = () => chosen(d, item.id);
  const render = () => {
    const cur = pickSource();
    const src = d.sources[cur];
    const st = statusOf(item.id);
    const lists = STATUSES.map((s) => el('button', { 'aria-pressed': st === s, onclick: async () => { await api.list(item, st === s ? 0 : s); await reload(); sitePush(); drawNav(); render(); } }, el('i', { class: 'dot s' + s }), LIST[s]));
    const n = src ? nextIndex(src.episodes) : 0, e = src?.episodes[n], p = e && progressOf(e.h);
    const facts = [d.year, d.count?.total ? (d.count.have && d.count.have < d.count.total ? `${d.count.have} з ${d.count.total} серій` : series(d.count.total)) : '', d.rating ? 'оцінка ' + d.rating.toFixed(1).replace('.', ',') : ''].filter(Boolean).join(', ');
    const head = el('div', { class: 'info' }, el('h1', {}, item.title),
      facts || d.genres ? el('p', { class: 'facts' }, [facts, d.genres].filter(Boolean).join('. ')) : null,
      el('div', { class: 'actions' },
        src ? el('button', { class: 'main', onclick: () => openPlayer(item, d, cur, n) }, lines('M8 5.200v13.600L19 12z', 20), isStarted(e.h) ? `Продовжити ${epName(e)} з ${clock(p.pos / 1000)}` : `Дивитися ${epName(e)}`) : null,
        ...lists,
        src && S.sync.url ? el('button', { title: 'Відкрити цю серію на проекторі', onclick: () => cast(item, src, e, p && isStarted(e.h) ? p.pos : 0) }, 'На проектор') : null));
    const out = [];
    if (friendText(item.id)) out.push(el('p', { class: 'gold' }, friendText(item.id)));
    if (d.description) out.push(el('p', { class: 'text' + (h.whole ? '' : ' clip'), onclick: (ev) => { h.whole = !h.whole; ev.currentTarget.classList.toggle('clip', !h.whole); } }, d.description));
    if (d.license) out.push(el('p', { class: 'text' }, 'Легально це аніме є на ', el('a', { href: d.license.link, target: '_blank' }, d.license.by || new URL(d.license.link).host), '.'));
    if (!src) out.push(note(item.id < 0 || d.license ? 'Серій тут немає.' : 'Серій поки немає, або сайт показує їх лише після входу.'));
    else out.push(episodes(d, item, cur, n, render));
    if (d.series.length) out.push(el('div', { class: 'block' }, el('h2', { class: 'h' }, d.from === 'mikai' ? 'Пов\'язані аніме' : `Усі частини, ${d.series.length}`), el('div', { class: 'parts' }, d.series.map((x) => el('button', {
      class: 'part', 'aria-current': x.cur ? 'true' : null, title: x.title,
      onclick: () => { if (!x.cur) go({ name: 'anime', a: { id: x.id, title: x.title, url: x.url, poster: x.poster } }); },
      oncontextmenu: (ev) => { ev.preventDefault(); if (!x.cur) cardMenu(ev, { id: x.id, title: x.title, url: x.url, poster: x.poster }, {}); }
    },
    x.poster ? el('img', { src: x.poster, alt: '', loading: 'lazy' }) : el('i', {}),
    el('span', {}, el('b', {}, x.title), el('small', {}, x.meta), el('small', { class: 'st' }, [x.cur ? 'Ця частина' : '', LIST[statusOf(x.id)] || ''].filter(Boolean).join(', '))))))));
    if (d.similar.length) out.push(el('div', { class: 'block' }, el('h2', { class: 'h' }, 'Схожі'), el('div', { class: 'grid small' }, d.similar.map((x) => card(x)))));
    out.push(el('p', { class: 'credit' }, d.from === 'mikai' ? ['Дані: ', el('a', { href: 'https://mikai.me', target: '_blank' }, 'mikai.me')] : 'Серії із сайту anitube',
      item.id > 0 && Source.primary() === 'mikai' ? el('button', { class: 'link', onclick: () => go({ name: 'match', a: item }) }, Source.linked(item.id) ? 'Це не те аніме' : 'Знайти в Mikai') : null));
    page.replaceChildren(d.banner ? el('img', { class: 'banner', src: d.banner, alt: '' }) : '', el('div', { class: 'top' }, poster(d.from === 'mikai' && d.poster ? d.poster : item.poster), head), ...out);
    page.classList.toggle('has', !!d.banner);
  };
  h.render = render;
  render();
  if (here.scroll) view.scrollTop = here.scroll;
}

/** the dubs and the episodes of the chosen one */
function episodes(d, item, cur, n, render) {
  const src = d.sources[cur], news = freshOf(item.id), fresh = new Set(news.flatMap((x) => x.h));
  // a new episode that this player does not have yet
  const away = news.find((x) => !src.episodes.some((y) => x.h.includes(y.h)));
  const where = away ? d.sources.findIndex((s) => s.episodes.some((y) => away.h.includes(y.h))) : -1;
  const small = src.episodes.length > 60;
  return el('div', { class: 'block' }, el('h2', { class: 'h' }, `Серії, ${src.episodes.length}`),
    sourceChips(d.sources, cur, async (i) => { await keepDub(item.id, d, i); await reload(); render(); }),
    where >= 0 ? el('div', { class: 'actions' }, el('button', { onclick: () => openPlayer(item, d, where, d.sources[where].episodes.findIndex((y) => away.h.includes(y.h))) }, `Нова ${/^\d/.test(away.s) ? away.s + ' серія' : away.s} поки лише в плеєрі ${d.sources[where].player || d.sources[where].studio}`)) : null,
    el('div', { class: 'eps' + (small ? ' many' : '') }, src.episodes.map((x, i) => {
      const s = Site.short(x.name), pr = progressOf(x.h), seen = isSeen(x.h), started = isStarted(x.h);
      const state = seen ? 'Подивився' : started ? `Лишилося ${Math.max(1, Math.round((pr.dur - pr.pos) / 60000))} хв` : fresh.has(x.h) ? 'Нова' + (x.other ? ', ' + x.player : '') : x.other ? 'Плеєр ' + x.player : '';
      return el('button', {
        class: [fresh.has(x.h) ? 'fresh' : '', s.length > 5 ? 'wide' : '', seen ? 'seen' : '', i === n ? 'next' : ''].join(' ').trim(),
        title: x.name + (x.other ? `, у плеєрі ${x.player}` : '') + (fresh.has(x.h) ? ', нова' : '') + (seen ? ', переглянуто' : started ? `, зупинка на ${clock(pr.pos / 1000)}` : ''),
        onclick: () => openPlayer(item, d, cur, i),
        oncontextmenu: (ev) => {
          ev.preventDefault();
          const mark = (pos) => async () => { await api.progress(x.iframe, pos, pr?.dur || 1440000, true); await reload(); render(); };
          openMenu(ev.clientX, ev.clientY, [seen ? ['Позначити непереглянутою', mark(0)] : ['Позначити переглянутою', mark(pr?.dur || 1440000)]]);
        }
      }, small ? (seen ? '✓ ' : '') + s : el('b', {}, /^\d/.test(s) ? s + ' серія' : s), small ? null : el('small', {}, state),
      seen || started ? el('span', { class: 'pbar' }, el('i', { style: `width:${seen ? 100 : pr.pos / pr.dur * 100}%` })) : null);
    })));
}

/** Which anime of Mikai is it? One title, or everything the program was not sure about. */
/** Which title of Mikai is it? Without h.a: all that need an answer. h.queue: several in a row, h.at is the place among them. */
function matchPage(h) {
  if (!h.a) {
    const parts = [
      ['Є кілька схожих', Source.doubts(), 'Відкрий і вибери правильне.'],
      ['Не знайшлися', Source.lost(), 'У Mikai вони звуться інакше, або їх там немає. Тоді програма бере їх з anitube.']
    ].filter(([, l]) => l.length);
    view.append(heading('Що це в Mikai'));
    if (!parts.length) return view.append(note('Усе зіставлено, питань немає.'));
    for (const [name, list, text] of parts) {
      const queue = list.map((x) => x.id), open = (at) => go({ name: 'match', a: S.list[queue[at]] || list[at], queue, at });
      view.append(heading(`${name}, ${list.length}`, el('button', { class: 'main', onclick: () => open(0) }, 'Вибрати всі підряд')), el('p', { class: 'sub' }, text),
        el('div', { class: 'parts' }, list.map((x, i) => el('button', { class: 'part', onclick: () => open(i) }, S.list[x.id]?.poster ? el('img', { src: S.list[x.id].poster, alt: '' }) : el('i'), el('span', {}, el('b', {}, x.title), el('small', {}, LIST[statusOf(x.id)] || ''))))));
    }
    return;
  }
  const a = h.a, l = S.links[a.id], mine = ticket;
  const step = (by) => {
    const at = h.at + by, id = h.queue[at], x = S.list[id] || S.history.find((v) => v.id === id);
    if (x) go({ name: 'match', a: x, queue: h.queue, at }, false);
    else { past.pop(); go({ name: 'match' }, false); }
  };
  const set = async (m, p) => {
    if (mine !== ticket) return;
    await api.link({ [a.id]: { m, by: 'hand', orig: l?.orig, p } });
    cache.clear();
    delete wide[a.id];
    await reload();
    Source.forget();
    if (mine !== ticket) return;
    toast(m ? 'Запам\'ятав' : 'Добре, серії братиму з anitube');
    if (h.queue) return step(1);
    past.pop();
    go({ name: 'anime', a }, false);
  };
  const box = el('div', {}), input = el('input', { type: 'search', value: h.q ?? '', placeholder: 'Назва українською або англійською', 'aria-label': 'Назва в Mikai' });
  const show = async () => {
    box.replaceChildren(el('div', { class: 'more' }, 'Шукаю…'));
    try {
      const q = input.value.trim(), got = q ? { q, list: await Mikai.search(q) } : await Source.guess(a);
      if (mine !== ticket) return;
      if (!q && document.activeElement !== input) input.value = got.q;
      box.replaceChildren(got.list.length ? el('div', { class: 'grid' }, got.list.map((x) => el('button', { class: 'card', title: x.orig, 'aria-current': l?.m === x.mikai ? 'true' : null, onclick: () => set(x.mikai, x.poster) }, el('span', { class: 'pic' }, x.poster ? el('img', { src: x.poster, alt: '' }) : null), el('span', { class: 'name' }, x.title), el('span', { class: 'sub' }, [x.year, x.episodes].filter(Boolean).join(', ')))))
        : note('Нічого не знайдено. Спробуй іншу назву або одне слово з неї.'));
    } catch (e) { if (mine === ticket) box.replaceChildren(note(fail(e) + '.', show)); }
  };
  view.append(heading('Яке це аніме в Mikai?',
    h.queue ? el('span', { class: 'muted', id: 'matchAt' }, `${h.at + 1} з ${h.queue.length}`) : null,
    h.queue && h.at > 0 ? el('button', { onclick: () => step(-1) }, 'Попереднє') : null,
    h.queue ? el('button', { onclick: () => step(1) }, 'Пропустити') : null,
    el('button', { onclick: () => set(0) }, 'Немає серед цих')),
  el('div', { class: 'part self' }, a.poster ? el('img', { src: a.poster, alt: '' }) : el('i'), el('span', {}, el('b', {}, a.title), l?.orig ? el('small', {}, l.orig) : null)),
  el('form', { class: 'ask', onsubmit: (e) => { e.preventDefault(); h.q = input.value.trim(); show(); } }, input, el('button', { class: 'main', type: 'submit' }, 'Шукати')), box);
  show();
}

const dubName = (s) => `${s.kind}|${s.studio}|${s.player}`;
/**
 * One dub lies in several players, and each of them may lack some episodes. Every source gets all the episodes of its dub:
 * those its player does not have are taken from another one. The place in an episode is one for all its players.
 */
function joinPlayers(d) {
  if (d.joined) return;
  d.joined = true;
  const RANK = ['ashdi', 'tortuga', 'fenix', 'moon'], rank = (s) => { const i = RANK.indexOf(String(s.player).toLowerCase()); return i < 0 ? 9 : i; };
  const groups = new Map();
  for (const s of d.sources) { const k = plainKind(s.kind) + s.studio; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  for (const g of groups.values()) {
    const film = g.every((s) => s.episodes.length === 1);
    const num = (e) => (film ? 1 : /^\d+(\.\d+)?$/.test(Site.short(e.name)) ? Number(Site.short(e.name)) : NaN);
    // where the episodes are not simply numbered nothing is guessed
    const has = g.map((s) => [s, new Map(s.episodes.map((e) => [num(e), e]))]).filter(([s, m]) => m.size === s.episodes.length && !m.has(NaN));
    const best = [...has].sort(([a], [b]) => rank(a) - rank(b)), all = [...new Set(has.flatMap(([, m]) => [...m.keys()]))].sort((a, b) => a - b);
    for (const [s, m] of has) {
      s.have = m.size;
      s.episodes = all.map((n) => {
        const from = m.has(n) ? [s, m] : best.find(([, x]) => x.has(n));
        return { ...from[1].get(n), player: from[0].player, other: from[0] !== s, alts: best.filter(([, x]) => x.has(n)).map(([q, x]) => ({ iframe: x.get(n).iframe, player: q.player })) };
      });
    }
  }
  for (const s of d.sources) for (const e of s.episodes) {
    const own = hash(e.iframe), ids = (e.alts || []).map((x) => hash(x.iframe));
    // the player it was watched in last
    Object.defineProperty(e, 'h', { configurable: true, enumerable: true, get: () => ids.reduce((b, h) => ((progressOf(h)?.t || 0) > (progressOf(b)?.t || 0) ? h : b), own) });
  }
}
const plainKind = (k) => (/^суб/i.test(k) ? 's' : 'v');
/** Which of the sources to show: the one chosen before (its name is the same in Mikai and on the site), else the one being watched. */
function chosen(d, id) {
  const [kind, studio, player] = (S.dub[id] || '').split('|'), low = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (studio) {
    const same = d.sources.map((s, i) => [s, i]).filter(([s]) => plainKind(s.kind) === plainKind(kind) && low(s.studio) === low(studio));
    const one = same.find(([s]) => low(s.player) === low(player)) || same[0];
    if (one) return one[1];
  }
  if (d.from !== 'mikai') { const i = d.sources.findIndex((s) => s.id === S.source[id]?.src); if (i >= 0) return i; }
  let best = 0, last = 0;
  d.sources.forEach((s, i) => s.episodes.forEach((e) => { const t = progressOf(hash(e.iframe))?.t || 0; if (t > last) { last = t; best = i; } }));
  return best;
}
async function keepDub(id, d, i) {
  if (!id) return;
  await api.dub(id, dubName(d.sources[i]));
  await api.source(id, d.from === 'mikai' ? dubName(d.sources[i]) : d.sources[i].id); // for the projector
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
      const same = ids.find((i) => /^ashdi$/i.test(sources[i].player)) ?? ids.find((i) => sources[i].player === now.player) ?? ids[0]; // Ashdi goes in our own player
      return el('button', { 'aria-pressed': ids === mine, onclick: () => { if (ids !== mine) pick(same); } }, s.studio, el('small', {}, `${s.kind ? s.kind.toLowerCase() + ', ' : ''}${Math.max(...ids.map((i) => sources[i].episodes.length))}`));
    })),
    mine.length > 1 ? el('div', { class: 'chips' }, mine.map((i) => el('button', { 'aria-pressed': i === cur, onclick: () => { if (i !== cur) pick(i); } }, 'Плеєр ' + (sources[i].player || i + 1), sources[i].have < sources[i].episodes.length ? el('small', {}, `${sources[i].have} з ${sources[i].episodes.length}`) : null))) : null);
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
      el('span', { class: 'pair' }, btn('Опенінг', 'Пропустити опенінг (S)', skip), btn('▾', 'Позначити, де він починається й закінчується (O)', openingMenu, { 'aria-label': 'Позначки опенінгу' })),
      S.sync.url ? btn('На проектор', 'Продовжити цю серію на проекторі', castNow) : null,
      el('button', { id: 'pRate', class: 'dup', title: 'Швидкість ( < і > )', onclick: (e) => rateMenu(e) }, String(setting('rate', 1)).replace('.', ',') + '×'),
      btn('Мініплеєр', 'Відео в маленькому вікні поверх інших', () => command('pip')),
      btn('Серії', 'Показати або сховати список', () => { const r = $('.rail'); r.hidden = !r.hidden; api.setting('rail', !r.hidden); S.settings.rail = !r.hidden; }),
      btn('На весь екран', 'F', () => api.fullscreen(), { class: 'dup' })),
    el('div', { class: 'pbody' }, el('div', { class: 'stage' }), el('div', { class: 'rail', hidden: !setting('rail', true) })));
  await play(source, index);
}

/** the episode on the screen; P.alt = its player did not work, and it is played in another one */
const cur = () => { const e = P.d.sources[P.source].episodes[P.index]; return P.alt ? { ...e, iframe: P.alt.iframe, player: P.alt.player } : e; };

/** at: seconds to continue from; by default the saved place */
async function play(source, index, at, alt) {
  await saveNow();
  if (!P) return;
  P.source = source;
  P.index = index;
  const base = P.d.sources[source].episodes[index];
  P.alt = alt || (P.bad?.has(base.player) && base.alts?.find((x) => !P.bad.has(x.player))) || null;
  P.last = null;
  P.ready = false;
  P.ended = false;
  P.settle = 0;
  P.opened0 = 0;
  P.nudges = 0;
  P.opened = Date.now();
  P.skipped = false;
  P.markFrom = null;
  P.op = null; // the opening of this very episode, found by the sound
  P.heard = false; // the search is over
  P.ahead = false;
  clearTimeout(P.listen);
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
        play(source, index, P.last?.pos > 5 ? P.last.pos : P.at || undefined, P.alt);
      }
    });
  } else {
    const w = document.createElement('webview');
    w.setAttribute('partition', 'persist:player');
    w.setAttribute('httpreferrer', BASE + '/');
    w.setAttribute('src', e.iframe);
    $('.stage').replaceChildren(w);
  }
  $('.stage').append(el('button', { class: 'skipOp', hidden: true, onclick: (ev) => { ev.currentTarget.blur(); if (ev.currentTarget.dataset.back) backToOpening(); else skip(); } }));
  if (P.own && setting('findOp', 'auto') !== 'off') P.listen = setTimeout(() => { if (P === now && P.token === token) listen(index); }, 3000); // the video itself comes first
  P.opened = Date.now();
  await keepDub(P.item.id, P.d, source);
  await api.history(P.item, e.name, e.iframe);
  await reload();
  drawRail();
  clearInterval(P.timer);
  P.timer = setInterval(tick, 1000);
}

/** Look for the opening of an episode by its sound; the result of the one on the screen goes to P.op. */
async function listen(index) {
  const now = P, token = P.token, list = P.d.sources[P.source].episodes, here = index === P.index, e = here ? cur() : list[index];
  // only those in the same player: the sound of the others is not to be had
  const episodes = list.map((x, i) => (i === index ? e : x)).filter((x) => x && x.player === cur().player);
  if (episodes.length < 2 || !episodes.includes(e)) return;
  try {
    const o = await Openings.search(P.item.id || P.item.url, episodes, episodes.indexOf(e));
    if (here && P === now && P.token === token && !P.op) { P.op = o; P.heard = true; }
  } catch (_) {} // no sound: the marks made by hand stay in force
}
/** Where the opening is in this episode: {a, b, auto}. What was heard is truer than the marks, which are the same for all the episodes. */
function opening() {
  if (P.op) return { a: P.op.from, b: P.op.to, auto: setting('findOp', 'auto') === 'auto' };
  return P.heard ? null : S.opening[P.item.id];
}
function skipButton(text, back = false) {
  const b = $('.skipOp');
  if (!b) return;
  b.hidden = !text;
  if (text) { b.textContent = text; if (back) b.dataset.back = 1; else delete b.dataset.back; }
}
async function backToOpening() {
  P.backUntil = 0;
  skipButton('');
  const o = opening();
  if (o) { P.last = (await command('seekTo', o.a)) || P.last; P.settle = 0; }
}

function drawRail() {
  if (!P) return;
  const rail = $('.rail');
  if (!rail) return;
  const src = P.d.sources[P.source];
  // the background sync redraws it every now and then: the place where the viewer scrolled to must stay
  const shown = P.source + ':' + P.index, same = rail.dataset.shown === shown, top = rail.scrollTop;
  rail.dataset.shown = shown;
  const label = (s) => [s.studio, s.kind.toLowerCase(), s.player].filter(Boolean).join(', ');
  rail.replaceChildren(
    el('select', { 'aria-label': 'Озвучка', onchange: (e) => switchSource(Number(e.target.value)) }, P.d.sources.map((s, i) => el('option', { value: i, selected: i === P.source }, label(s)))),
    ...src.episodes.map((e, i) => el('button', { class: i === P.index ? 'now' : isSeen(e.h) ? 'seen' : '', onclick: () => { if (i !== P.index) play(P.source, i); } },
      e.name, el('small', {}, i === P.index ? 'зараз' : isSeen(e.h) ? '✓' : isStarted(e.h) ? clock(progressOf(e.h).pos / 1000) : e.other ? e.player : ''))));
  if (same) rail.scrollTop = top; else $('.rail .now')?.scrollIntoView({ block: 'nearest' });
}

/** Another dub of the same episode, from the same second. */
function switchSource(i) {
  const n = Site.short(cur().name);
  const j = P.d.sources[i].episodes.findIndex((e) => Site.short(e.name) === n);
  if (j < 0) { toast('Тут ще немає цієї серії'); return drawRail(); }
  P.bad?.delete(P.d.sources[i].player); // chosen by hand: try it again
  play(i, j, P.last && P.last.pos > 5 ? P.last.pos : undefined);
}
/** This player is silent: the same episode in another one. false = there is none. */
function otherPlayer() {
  const e = cur(), bad = (P.bad ||= new Set());
  bad.add(e.player);
  const next = e.alts?.find((x) => !bad.has(x.player));
  if (!next) return false;
  toast(`${e.player} не відповідає, пробую ${next.player}`);
  play(P.source, P.index, P.at || undefined, next);
  return true;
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
      if (passed > 25 && P.nudges < 9) { P.nudges = 9; if (!otherPlayer()) $('#pInfo').textContent = 'Не йде? Вибери інший плеєр у списку справа'; }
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
    const o = opening();
    P.own?.mark(o?.a, o?.b);
    const inside = o && v.pos >= o.a && v.pos < o.b - 3;
    if (o?.auto && !P.skipped && P.markFrom == null && P.settle <= 0 && !v.paused && v.pos >= o.a && v.pos < o.b - 3 && v.dur > o.b + 60) {
      P.skipped = true; // once per episode: whoever goes back wants to see it
      P.last = (await command('seekTo', o.b)) || P.last;
      P.backUntil = Date.now() + 8000;
      skipButton('Повернути опенінг', true);
      return toast('Опенінг пропущено');
    }
    if (!(P.backUntil > Date.now())) skipButton(inside && P.markFrom == null ? 'Пропустити опенінг' : '');
    // the next one beforehand: its opening may be in the very first seconds
    if (P.heard && !P.ahead && v.pos > v.dur / 2) { P.ahead = true; listen(P.index + 1); }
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
  clearTimeout(p.listen);
  Openings.stop();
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
/** Inside the marked opening: to its end. Otherwise forward by its length. */
async function skip() {
  const o = opening() || S.opening[P.item.id], pos = P.last?.pos; // asked by hand: the marks made by hand are good too
  P.skipped = true;
  if (!o || !(pos >= o.a - 5 && pos < o.b - 1)) return jump(o ? o.b - o.a : setting('skip', 85));
  const v = await command('seekTo', o.b);
  if (v) { if (P) { P.last = v; P.settle = 0; } skipButton(''); toast('Опенінг пропущено'); }
}
async function setOpening(o) {
  if (!P?.item.id) return;
  await api.opening(P.item.id, o);
  await reload();
}
/** First press: the opening begins here, second: it ends here. */
async function markOpening() {
  const v = await command('state');
  if (!v || !P) return;
  if (!P.item.id) return toast('Для цього аніме позначити не вийде');
  const pos = Math.round(v.pos), a = P.markFrom;
  if (a == null || pos <= a) {
    P.markFrom = pos;
    return toast(`Початок опенінгу: ${clock(pos)}. Натисни O там, де він закінчиться`);
  }
  if (pos - a < 10) return toast('Закоротко. Натисни O в кінці опенінгу');
  if (pos - a > 300) { P.markFrom = pos; return toast(`Більше 5 хвилин, тож почав спочатку: ${clock(pos)}`); }
  P.markFrom = null;
  P.skipped = true;
  if (P.own) { P.op = { from: a, to: pos }; P.heard = true; Openings.tell(cur().iframe, a, pos); }
  await setOpening({ a, b: pos, auto: true });
  toast(`Запам'ятав: ${clock(a)}–${clock(pos)}. Далі пропускатиму сам`);
}
function openingMenu(e) {
  const b = e.currentTarget.getBoundingClientRect(), o = S.opening[P.item.id];
  const items = [];
  if (P.own && setting('findOp', 'auto') !== 'off' && P.d.sources[P.source].episodes.length > 1) {
    if (P.op) items.push([`У цій серії: ${clock(P.op.from)}–${clock(P.op.to)}. До початку`, () => { P.skipped = true; backToOpening(); }]);
    else items.push([P.heard ? 'За звуком у цій серії не знайдено' : 'Шукаю за звуком…', () => {}]);
  }
  if (P.markFrom != null) items.push([`Закінчується тут (почався о ${clock(P.markFrom)})`, markOpening], ['Скасувати позначку', () => { P.markFrom = null; }]);
  else items.push([o ? 'Позначити заново: починається тут' : 'Починається тут', markOpening]);
  if (o) {
    items.push([(o.auto ? '✓ ' : '') + `Пропускати самостійно ${clock(o.a)}–${clock(o.b)}`, () => setOpening({ ...o, auto: !o.auto })]);
    items.push(['Забути позначки', async () => { await setOpening(null); toast('Позначки прибрано'); }]);
  }
  openMenu(b.left, b.bottom + 4, items, b);
}

// ---- to the projector
async function cast(item, src, ep, pos) {
  toast('Відкриваю на проекторі…');
  const r = await api.cast({ id: item.id, title: item.title, url: item.url, poster: item.poster, m: Source.linked(item.id), src: /\|/.test(src.id) ? dubName(src) : src.id, episode: ep.name, iframe: ep.iframe, pos });
  toast(r.error || (r.ok ? 'Відкрито на проекторі' : 'Проектор не відповів. Відкрий на ньому AniTube і спробуй ще раз'));
  return !!r.ok;
}
async function castNow() {
  const now = P, v = P.last;
  await command('pause');
  await saveNow();
  if (await cast(now.item, now.d.sources[now.source], cur(), v ? v.pos * 1000 : P.at * 1000) && P === now) {
    P.last = null; // from here on the place is kept by the projector
    closePlayer();
  }
}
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
/** our player tells about it itself */
async function loudness(dir) {
  const v = await command('volume', dir);
  if (v && P && !P.own && v.vol != null) toast(Loud.text(v.vol));
}
let peekTimer;
function peek() {
  const b = $('.pbarTop');
  b?.classList.add('show');
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => b?.classList.remove('show'), 3000);
}

// the same physical keys work in the Ukrainian layout
const LAYOUT = { а: 'f', т: 'n', з: 'p', і: 's', ь: 'm', щ: 'o', б: '<', ю: '>', ',': '<', '.': '>' };
async function playerKey(key) {
  if (!P) return;
  let k = key.length === 1 ? key.toLowerCase() : key;
  k = LAYOUT[k] || k;
  const st = setting('step', 10);
  if (k === ' ') { const v = await command('toggle'); if (v) toast(v.paused ? 'Пауза' : 'Грає'); }
  else if (k === 'ArrowLeft') jump(-st);
  else if (k === 'ArrowRight') jump(st);
  else if (k === 'ArrowUp') loudness(1);
  else if (k === 'ArrowDown') loudness(-1);
  else if (k === 'f' || k === 'F11') api.fullscreen();
  else if (k === 'n') step(1);
  else if (k === 'p') step(-1);
  else if (k === 's') skip();
  else if (k === 'o') markOpening();
  else if (k === 'm') command('mute');
  else if (k === '<' || k === '>') {
    const now = P.last?.rate || 1, i = RATES.reduce((b, r, j) => (Math.abs(r - now) < Math.abs(RATES[b] - now) ? j : b), 0);
    rate(RATES[Math.min(RATES.length - 1, Math.max(0, i + (k === '>' ? 1 : -1)))]);
  } else if (k === 'Escape') { if (document.body.classList.contains('fs')) api.fullscreen(false); else closePlayer(); }
}

// ---------------------------------------------------------------- settings

let settingsToken = 0;
const closeDefault = () => (S.settings.tray === false ? 'quit' : 'tray');
let draft = {}; // what was changed in the settings and is not saved yet
const wanted = (k, d) => (draft[k] === undefined ? setting(k, d) : draft[k]);
function change(k, v, d) {
  if (v === setting(k, d)) delete draft[k]; else draft[k] = v;
  const b = $('#done');
  if (b) { b.textContent = Object.keys(draft).length ? 'Зберегти' : 'Готово'; b.classList.toggle('main', Object.keys(draft).length > 0); }
}
function saveSettings() {
  const n = Object.keys(draft).length;
  for (const [k, v] of Object.entries(draft)) { S.settings[k] = v; api.setting(k, v); }
  draft = {};
  $('#dialog').close();
  if (n) toast('Збережено');
}
/** the cross, Esc and a click outside: closes at once if nothing was changed, otherwise asks */
function leaveSettings() {
  document.activeElement?.blur(); // a number that is still being typed counts too
  if (!Object.keys(draft).length) return $('#dialog').close();
  const q = $('#ask');
  const button = (t, f, extra = {}) => el('button', { onclick: () => { q.close(); f(); }, ...extra }, t);
  q.replaceChildren(el('h2', {}, 'Зберегти зміни?'), el('p', {}, 'У налаштуваннях є незбережені зміни.'),
    el('div', { class: 'btns' }, button('Зберегти', saveSettings, { class: 'main' }), button('Не зберігати', () => { draft = {}; $('#dialog').close(); }), button('Повернутися', () => {})));
  q.showModal();
}
for (const [id, leave] of [['#dialog', leaveSettings], ['#ask', () => $('#ask').close()]]) {
  const d = $(id);
  let from = null; // text that is being selected may end outside, that is not a click outside
  const outside = (e) => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  d.addEventListener('mousedown', (e) => { from = outside(e); });
  d.addEventListener('click', (e) => { if (from && outside(e)) leave(); from = null; });
  d.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
}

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
  /** acts at once, like the connection itself; the address is kept for the next time */
  const projector = async (on) => {
    S.settings.projector = on;
    await api.setting('projector', on);
    if (!on && S.sync.url) { S.settings.server = S.sync.url; await api.setting('server', S.sync.url); S = await api.connect(''); }
    else if (on && !S.sync.url && setting('server', '')) S = await api.connect(setting('server', ''));
    if (settingsToken !== myToken || !d.open) return;
    settings();
    drawNav();
  };
  const syncNow = async () => {
    state.textContent = 'Синхронізую…';
    S = await api.sync();
    if (settingsToken !== myToken || !d.open) return;
    settings();
    drawNav();
    toast(S.sync.error ? S.sync.error : 'Синхронізовано');
  };
  const number = (k, def, min, max, label) => {
    const good = (x) => Math.min(max, Math.max(min, Math.round(Number(x)) || def));
    return el('label', { class: 'row' }, label, el('input', {
      type: 'number', min, max, value: wanted(k, def),
      oninput: (e) => change(k, good(e.target.value), def), onchange: (e) => { e.target.value = good(e.target.value); }
    }));
  };
  const check = (k, def, ...label) => el('label', { class: 'row' }, ...label, el('input', { type: 'checkbox', checked: wanted(k, def), onchange: (e) => change(k, e.target.checked, def) }));
  const backupMsg = el('p', { class: 'muted', style: 'margin:0' });
  const scroll = d.open ? $('.dbody', d)?.scrollTop || 0 : 0;
  d.replaceChildren(el('div', { class: 'dhead' }, el('button', { class: 'cross', title: 'Закрити (Esc)', 'aria-label': 'Закрити', onclick: leaveSettings }, '×'), el('h1', {}, 'Налаштування')), el('div', { class: 'dbody' },
    ...accountBlock(myToken),
    el('h2', { style: 'margin-top:22px' }, 'Проектор'),
    el('label', { class: 'row' }, el('span', { style: 'flex:1' }, 'Синхронізувати з проектором', el('small', { class: 'muted', style: 'display:block' }, 'Лише якщо в тебе є проектор з AniTube і домашній сервер')),
      el('input', { type: 'checkbox', id: 'tv', checked: withProjector(), onchange: (e) => projector(e.target.checked) })),
    withProjector() ? el('div', {}, state,
    s.url && s.old ? el('p', { class: 'warn' }, 'На сервері стара версія. Позначки опенінгів і кнопка «На проектор» запрацюють, коли його оновиш.') : null,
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
        s.url ? el('button', { onclick: syncNow }, 'Синхронізувати') : null))) : '',
    el('h2', { style: 'margin-top:22px' }, 'Аніме та серії'),
    el('label', { class: 'row' }, el('span', { style: 'flex:1' }, 'Звідки брати', el('small', { class: 'muted', style: 'display:block' }, 'Якщо одне джерело мовчить, програма бере з другого')),
      el('select', { id: 'from', onchange: (e) => change('from', e.target.value, 'mikai') }, [['mikai', 'Mikai'], ['site', 'anitube']].map(([k, t]) => el('option', { value: k, selected: wanted('from', 'mikai') === k }, t)))),
    el('div', { class: 'row' }, el('span', { id: 'linkState', class: 'muted', style: 'flex:1' }, Source.linkText()),
      Source.doubts().length + Source.lost().length ? el('button', { onclick: () => { d.close(); go({ name: 'match' }); } }, Source.doubts().length ? `Перевірити непевні: ${Source.doubts().length}` : `Не знайшлися: ${Source.lost().length}`) : null),
    el('h2', { style: 'margin-top:22px' }, 'Перегляд'),
    check('autoNext', true, 'Вмикати наступну серію самостійно'),
    check('own', true, 'Власний плеєр без реклами для Ashdi'),
    el('label', { class: 'row' }, el('span', { style: 'flex:1' }, 'Опенінг', el('small', { class: 'muted', style: 'display:block' }, 'Програма порівнює звук двох серій. Лише у власному плеєрі')),
      el('select', { id: 'findOp', onchange: (e) => change('findOp', e.target.value, 'auto') }, [['auto', 'Пропускати самостійно'], ['button', 'Показувати кнопку'], ['off', 'Не шукати']]
        .map(([k, t]) => el('option', { value: k, selected: wanted('findOp', 'auto') === k }, t)))),
    number('skip', 85, 10, 300, 'Довжина опенінгу, с'), number('step', 10, 1, 120, 'Крок перемотки, с'),
    el('h2', { style: 'margin-top:22px' }, 'Нові серії'),
    check('notify', true, 'Сповіщати про нові серії з «Переглядаю»'),
    el('h2', { style: 'margin-top:22px' }, 'Програма'),
    el('label', { class: 'row' }, el('span', { style: 'flex:1' }, 'Хрестик вікна', el('small', { class: 'muted', style: 'display:block' }, 'Згорнута програма далі стежить за новими серіями')),
      el('select', { id: 'onClose', onchange: (e) => change('onClose', e.target.value, closeDefault()) }, [['tray', 'Згортає до годинника'], ['taskbar', 'Згортає в панель задач'], ['quit', 'Закриває програму']]
        .map(([k, t]) => el('option', { value: k, selected: wanted('onClose', closeDefault()) === k }, t)))),
    check('background', false, el('span', { style: 'flex:1' }, 'Запускати разом із Windows', el('small', { class: 'muted', style: 'display:block' }, 'Одразу згорнутою, без вікна'))),
    el('div', { class: 'row' }, 'Закрити програму зовсім', el('button', { onclick: () => api.quit() }, 'Вийти з програми')),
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
      el('span', {}, el('kbd', {}, 'O'), ' Початок / кінець опенінгу'),
      el('span', {}, el('kbd', {}, 'N / P'), ' Наст. / попер. серія'),
      el('span', {}, el('kbd', {}, '< / >'), ' Швидкість'),
      el('span', {}, el('kbd', {}, 'F'), ' На весь екран'))),
    el('div', { class: 'end' }, el('span', { class: 'ver' }, `AniTube PC ${APP_VERSION}`,
      el('button', { class: 'link', onclick: async (e) => {
        const b = e.currentTarget;
        b.textContent = 'Перевіряю…';
        const r = await api.checkUpdate();
        b.textContent = r.error || (r.version ? `Є версія ${r.version}, кнопка зліва внизу` : 'Це найновіша версія');
      } }, 'Перевірити оновлення')), el('button', { id: 'done', onclick: saveSettings }, 'Готово')));
  change('autoNext', wanted('autoNext', true), true); // the button may already have to say "save"
  d.onclose = () => { settingsToken++; draft = {}; };
  if (!d.open) d.showModal();
  $('.dbody', d).scrollTop = scroll;
}

// ---------------------------------------------------------------- account of the site

let siteError = '';
let siteQueue = Promise.resolve(); // one thing at a time, so that an old answer never undoes a fresh change
const inTurn = (f) => { const r = siteQueue.then(f); siteQueue = r.catch(() => {}); return r; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function pushPending() {
  for (const x of await api.sitePending()) {
    await Site.send(x.id, x.status);
    await api.siteSent(x.id, x.status);
    await pause(250);
  }
}
const siteDone = async (e) => {
  siteError = e ? fail(e) : '';
  await reload();
  drawNav();
  if (S.site.name) $('#accOn')?.replaceWith(accountMark());
  const x = $('#accState');
  if (x) x.textContent = accountText();
};
/** passes the changes on; a failure is not lost, the next try takes it */
const sitePush = () => S.site.name && inTurn(async () => {
  if (!S.site.name) return;
  try { await pushPending(); await siteDone(); } catch (e) {
    // the site answered, but would not take the change: perhaps it does not know us any more, and says so in its own words
    if (!/HTTP|не пускає|fetch|network|time/i.test(e.message) && await Site.whoAmI().then((x) => !x.name, () => false)) e = new Error('Вхід на сайті застарів, увійди ще раз');
    await siteDone(e);
  }
});
/** the lists from the site and back. first = right after logging in */
const nowhere = new Set(); // in the lists by number, but the site does not show them: do not look for them every time
/** One page says the numbers and the statuses of everything; the lists themselves are read only for the titles we have not met yet. */
async function myLists(me, map) {
  if (!map) return Site.lists(me);
  const known = (id) => S.list[id]?.title && S.list[id].url;
  const miss = map.filter((x) => !known(x.id) && !nowhere.has(x.id));
  const kinds = Object.entries({ watch: WATCH, will: WILL, seen: SEEN }).filter(([, v]) => miss.some((x) => x.status === v)).map(([k]) => k);
  const got = miss.length ? await Site.lists(me, kinds, new Set(miss.map((x) => x.id))) : [];
  if (miss.length && !got.length) throw new Error(`На сайті у списках ${map.length} аніме, але він їх не віддав`);
  const status = new Map(map.map((x) => [x.id, x.status])), read = new Set(got.map((x) => x.id));
  for (const x of miss) if (!read.has(x.id)) nowhere.add(x.id);
  return [...got.filter((x) => status.has(x.id)).map((x) => ({ ...x, status: status.get(x.id) })),
    ...map.filter((x) => !read.has(x.id) && known(x.id)).map((x) => ({ id: x.id, title: S.list[x.id].title, url: S.list[x.id].url, poster: S.list[x.id].poster || '', status: x.status }))];
}
const siteSync = (first = '') => (S.site.name || first) && inTurn(async () => {
  try {
    const name = first || S.site.name;
    const { name: me, map } = await Site.whoAmI();
    if (!me) throw new Error('Вхід на сайті застарів, увійди ще раз');
    const remote = await myLists(me, map);
    if (!first && S.site.name !== name) return;
    await api.siteMerge(me, remote, !!first);
    await reload();
    await pushPending();
    await siteDone();
    Source.adoptAll().catch(() => {});
  } catch (e) {
    await siteDone(e);
    if (first) throw e;
  }
  if (first) repaint(); else if (!P && PAGE_OF[here.name]) { here.scroll = view.scrollTop; draw(); }
});
let siteBusy = false;
/** the button near the lists: ask the site right now, whatever the timetable says */
async function refreshSite() {
  if (siteBusy) return;
  siteBusy = true;
  const b = $('#siteNow'), t = $('#siteState');
  if (b) b.disabled = true;
  if (t) t.textContent = 'Оновлюю списки…';
  try { await api.siteAgain(); await siteSync(); } finally { siteBusy = false; }
  toast(siteError ? siteError : 'Списки оновлено');
  if (!P && PAGE_OF[here.name]) { here.scroll = view.scrollTop; draw(); }
}
const accountText = () => (siteError ? `${siteError}.${S.site.waiting ? ` Чекає змін: ${S.site.waiting}, передам пізніше.` : ''}`
  : `Списки однакові з сайтом${S.site.last ? ', перевірено о ' + new Date(S.site.last).toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit' }) : ''}.`);

const signedOut = () => /застарів/.test(siteError); // the site has forgotten us: the form again, with the login already there
/** a line that says at a glance whether the account works */
function accountMark() {
  const me = S.site.name, ok = me && !siteError;
  return el('div', { class: 'row state ' + (ok ? 'ok' : 'no'), id: 'accOn' }, el('i'),
    el('b', {}, ok ? `Підключено: ${me}` : !me ? 'Не підключено' : signedOut() ? `${me}: треба увійти ще раз` : `${me}: немає зв'язку`));
}

function accountBlock(token) {
  const still = () => settingsToken === token && $('#dialog').open;
  const title = el('h2', {}, 'Акаунт anitube.in.ua');
  const out = el('button', { onclick: async () => { S = await api.logout(); siteError = ''; cache.clear(); drawNav(); if (still()) settings(); if (here.name === 'friends') draw(); } }, 'Вийти');
  if (S.site.name && !signedOut()) {
    const state = el('p', { id: 'accState' }, accountText());
    return [title, accountMark(), state, el('div', { class: 'row' }, el('div', { class: 'btns' },
      el('button', { onclick: async () => { state.textContent = 'Оновлюю списки…'; await api.siteAgain(); await siteSync(); if (still()) settings(); } }, 'Оновити списки'), out))];
  }
  const state = el('p', { id: 'accState' }, S.site.name ? accountText() : 'Після входу «Переглядаю», «Заплановано» і «Подивився» будуть однакові тут і на сайті.');
  const name = el('input', { type: 'text', value: S.site.name || '', placeholder: 'Логін', 'aria-label': 'Логін', autocomplete: 'off', spellcheck: 'false' });
  const pass = el('input', { type: 'password', placeholder: 'Пароль', 'aria-label': 'Пароль', autocomplete: 'off' });
  const button = el('button', { class: 'main', type: 'submit' }, 'Увійти');
  return [title, accountMark(), state, el('form', {
    class: 'row',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim() || !pass.value) return;
      const user = name.value.trim(), secret = pass.value;
      pass.value = '';
      button.disabled = true;
      state.textContent = 'Входжу…';
      try {
        const me = Site.userName(await api.login(user, secret)) || user;
        cache.clear();
        state.textContent = 'Увійшов. Забираю списки із сайту…';
        await siteSync(me);
        toast('Списки об\'єднано');
        if (still()) settings();
      } catch (x) {
        button.disabled = false;
        state.textContent = fail(x) + '.';
      }
    }
  }, name, pass, button, S.site.name ? out : null),
  el('p', { class: 'muted' }, 'Пароль іде тільки на сайт, програма його не зберігає. Якщо ти входив через Google, спершу ',
    el('a', { href: BASE + '/index.php?do=lostpassword', target: '_blank' }, 'задай пароль на сайті'), '.')];
}

// ---------------------------------------------------------------- new episodes

let freshRun = null;
let freshNote = '';
const freshText = () => {
  if (freshNote) return freshNote;
  const t = Math.max(0, ...Object.values(S.fresh).map((f) => f.t));
  return t ? 'Нові серії перевірено о ' + new Date(t).toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit' }) : 'Нові серії ще не перевірялися';
};
function drawFresh() {
  if ($('#freshState')) $('#freshState').textContent = freshText();
  if ($('#freshNow')) $('#freshNow').disabled = !!freshRun;
}
/** Looks at every anime being watched, one by one and without hurry. In the dub that the viewer has chosen. */
function checkFresh(all = false) {
  return freshRun ||= (async () => {
    const news = [];
    let failed = 0, i = 0;
    try {
      const due = [...new Set([...await Source.hot(), ...await api.freshDue(all)])];
      for (const id of due) {
        const a = S.list[id];
        if (!a) continue;
        if (due.length > 1 || all) freshNote = `Перевіряю ${++i} з ${due.length}…`;
        drawFresh();
        try {
          const d = await Source.details(a);
          cache.set('a' + a.url, { v: d, t: Date.now() });
          const src = d.sources[chosen(d, id)];
          if (src) {
            // the same dub in all its players: an episode often comes to one of them first
            const eps = new Map();
            for (const s of d.sources) if (s.kind === src.kind && s.studio === src.studio) for (const e of s.episodes) {
              const n = Site.short(e.name);
              if (!eps.has(n)) eps.set(n, { s: n, h: [] });
              eps.get(n).h.push(hash(e.iframe));
            }
            const added = await api.freshCheck(id, src.kind + '|' + src.studio, [...eps.values()].sort((x, y) => (parseFloat(x.s) || 1e9) - (parseFloat(y.s) || 1e9)));
            if (added.length) news.push({ id, title: a.title, eps: added.map((e) => e.s) });
          }
          failed = 0;
        } catch (_) { if (++failed >= 3) { freshNote = "Немає зв'язку із сайтом"; break; } }
        await pause(all ? 1500 : 3000);
      }
      if (failed < 3) freshNote = '';
      if (news.length) await api.notify(news);
    } finally {
      freshRun = null;
      await reload();
      drawNav();
      const open = ['watch', 'continue', 'home'].includes(here.name) || (here.name === 'anime' && news.some((x) => x.id === here.a.id));
      if (news.length && !P && open) { here.scroll = view.scrollTop; draw(); }
      drawFresh();
      if (all) toast(news.length ? 'Є нові серії' : freshNote || 'Нових серій немає');
    }
  })();
}

// ---------------------------------------------------------------- what to watch

function pickPage(h) {
  const planned = Object.values(S.list).filter((x) => x.status === WILL);
  h.genres ||= [];
  h.sort ||= 'rating';
  if (h.pick && !planned.some((x) => x.id === h.pick)) h.pick = 0;
  const box = el('div', { class: 'lucky' });
  const another = () => {
    const rest = planned.filter((x) => x.id !== h.pick);
    h.pick = (rest.length ? rest : planned)[Math.floor(Math.random() * (rest.length || planned.length))].id;
    show();
  };
  const show = () => {
    const a = S.list[h.pick];
    if (!a) {
      box.replaceChildren(el('div', {}, el('h2', {}, 'Випадкове із «Заплановано»'),
        el('p', { class: 'sub' }, planned.length ? `У списку ${planned.length}. Програма вибере за тебе.` : 'Список «Заплановано» порожній. Додай туди аніме, і програма вибиратиме за тебе.')),
      planned.length ? el('button', { class: 'main', onclick: another }, 'Вибрати') : '');
      return;
    }
    const about = el('p', { class: 'sub' });
    box.replaceChildren(a.poster ? el('img', { src: a.poster, alt: '' }) : '', el('div', {},
      el('h2', {}, a.title), about,
      el('div', { class: 'actions' }, el('button', { class: 'main', onclick: () => go({ name: 'anime', a }) }, 'Відкрити'), planned.length > 1 ? el('button', { onclick: another }, 'Інше') : null)));
    cached('a' + a.url, () => Source.details(a)).then((d) => { if (h.pick === a.id) about.textContent = d.description; }).catch(() => {});
  };
  show();

  const set = (o) => { Object.assign(h, o, { items: null, page: 0, end: false, scroll: view.scrollTop }); draw(); };
  const now = new Date().getFullYear();
  const years = (k, label) => el('select', { 'aria-label': label, onchange: (e) => {
    const y = Number(e.target.value) || 0;
    const o = { [k]: y };
    // "from 2024 to 2010" would find nothing
    if (k === 'from' && y && h.to && h.to < y) o.to = y;
    if (k === 'to' && y && h.from && h.from > y) o.from = y;
    set(o);
  } }, el('option', { value: 0 }, label), Array.from({ length: now - 1969 }, (_, i) => now - i).map((y) => el('option', { value: y, selected: h[k] === y }, y)));
  view.append(heading('Що подивитися'), box,
    el('div', { class: 'bar' }, el('h2', {}, 'За жанром і роком'), el('div', { class: 'chips' }, years('from', 'Від року'), years('to', 'До року'),
      [['rating', 'За рейтингом'], ['views', 'За переглядами'], ['year', 'За роком']].map(([k, t]) => el('button', { 'aria-pressed': h.sort === k, onclick: () => set({ sort: k }) }, t)))),
    el('div', { class: 'chips genres' }, Source.GENRES().map((g) => el('button', { 'aria-pressed': h.genres.includes(g), onclick: () => set({ genres: h.genres.includes(g) ? h.genres.filter((x) => x !== g) : [...h.genres, g] }) }, g)),
      h.genres.length || h.from || h.to ? el('button', { class: 'link', onclick: () => set({ genres: [], from: 0, to: 0 }) }, 'Скинути') : null));
  const o = { genres: h.genres, from: h.from, to: h.to, sort: h.sort };
  infiniteGrid(h, (n) => cached('f' + JSON.stringify([o, n]), () => Source.browse(o, n)), h.genres.length > 1 ? 'Аніме, де є всі ці жанри разом, не знайшлося. Прибери один із них.' : 'За такими умовами нічого не знайшлося.');
}

// ---------------------------------------------------------------- statistics

const many = (n, one, few, lots) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a > 1 && a < 5 && (b < 12 || b > 14) ? few : lots; };
const series = (n) => `${n} ${many(n, 'серія', 'серії', 'серій')}`;
const spent = (ms) => { const m = Math.round(ms / 60000), hr = Math.floor(m / 60); return hr ? `${hr} год${m % 60 ? ` ${m % 60} хв` : ''}` : `${m} хв`; };

function statsPage(h) {
  h.by ||= 'days';
  const s = Stats.make(S.progress);
  view.append(heading('Статистика'));
  if (!s.all.ms) return view.append(note('Тут з\'явиться, скільки серій і годин ти подивився.'));
  view.append(el('div', { class: 'tiles' }, [['week', '7 днів'], ['month', '30 днів'], ['year', 'Рік'], ['all', 'Увесь час']].map(([k, t]) =>
    el('div', { class: 'tile' }, el('span', {}, t), el('b', {}, spent(s[k].ms)), el('span', {}, series(s[k].episodes))))));

  const data = s[h.by], days = h.by === 'days';
  const name = (x) => new Date(x.from).toLocaleDateString('uk', days ? { day: 'numeric', month: 'long' } : { month: 'long', year: 'numeric' }).replace(' р.', '');
  const short = (x) => (days ? new Date(x.from).toLocaleDateString('uk', { day: '2-digit', month: '2-digit' }) : new Date(x.from).toLocaleDateString('uk', { month: 'short' }).replace('.', ''));
  const top = Math.max(...data.map((x) => x.ms)) / 3600e3;
  const stepH = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((x) => top / x <= 4) || 500, max = Math.max(stepH, Math.ceil(top / stepH) * stepH);
  const lines = Array.from({ length: Math.round(max / stepH) + 1 }, (_, i) => i * stepH);
  const tip = el('div', { class: 'tip', hidden: true });
  const say = (x, i) => { tip.replaceChildren(el('b', {}, x.ms ? spent(x.ms) : 'Нічого'), el('span', {}, `${name(x)}${x.ms ? ', ' + series(x.episodes) : ''}`)); tip.hidden = false; tip.style.left = Math.min(90, Math.max(10, (i + .5) / data.length * 100)) + '%'; };
  view.append(el('div', { class: 'bar' }, el('h2', {}, days ? 'Години по днях' : 'Години по місяцях'), el('div', { class: 'chips' },
    [['days', '30 днів'], ['months', '12 місяців']].map(([k, t]) => el('button', { 'aria-pressed': h.by === k, onclick: () => { h.by = k; h.scroll = view.scrollTop; draw(); } }, t)))),
  el('div', { class: 'chart' },
    el('div', { class: 'plot', onmouseleave: () => { tip.hidden = true; } },
      lines.map((x) => el('div', { class: 'gl', style: `bottom:${x / max * 100}%` }, el('span', {}, x === max ? `${String(x).replace('.', ',')} год` : String(x).replace('.', ',')))),
      data.map((x, i) => el('div', { class: 'col', style: `left:${i / data.length * 100}%;width:${100 / data.length}%`, onmouseenter: () => say(x, i) }, x.ms ? el('i', { style: `height:${x.ms / 3600e3 / max * 100}%` }) : null)), tip),
    el('div', { class: 'ax' }, data.map((x, i) => el('span', {}, days && (data.length - 1 - i) % 5 ? '' : short(x))))),
  el('details', {}, el('summary', {}, 'Показати таблицею'), el('table', {}, el('tr', {}, el('th', {}, days ? 'День' : 'Місяць'), el('th', {}, 'Час'), el('th', {}, 'Серій')),
    [...data].reverse().filter((x) => x.ms).map((x) => el('tr', {}, el('td', {}, name(x)), el('td', {}, spent(x.ms)), el('td', {}, x.episodes))))),
  el('p', { class: 'muted' }, 'Рахується побачене на ПК і на проекторі. Кожна серія йде один раз, у день останнього перегляду. Позначені переглянутими вручну не рахуються.'));
}

// ---------------------------------------------------------------- update

function drawUpdate(u) {
  const b = $('#update');
  b.hidden = !u.version;
  b.disabled = u.percent != null;
  b.textContent = u.percent == null ? (u.error ? 'Не вийшло, ще раз' : `Оновити до ${u.version}`) : u.percent < 100 ? `Завантажую ${u.percent}%` : 'Встановлюю…';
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
  if ($('#dialog').open) return; // Esc comes there as "cancel"
  if (P) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.target.closest?.('select')) return;
    if (e.key === 'Tab' || e.key === 'Enter') return;
    e.preventDefault();
    return playerKey(e.key);
  }
  if ((e.ctrlKey && e.code === 'KeyF') || (e.key === '/' && e.target.tagName !== 'INPUT')) { e.preventDefault(); $('#search').select(); }
  else if (e.altKey && e.key === 'ArrowLeft') back();
  else if (e.key === 'Escape') { if (e.target === $('#search')) view.focus(); else if ($('#friends').contains(e.target)) closeFriends(); else back(); }
});
document.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); back(); } });
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#menu')) closeMenu();
  if (fpanel && e.button === 0 && e.target.closest('#right, #side')) { fpanel = null; drawFriends(); }
});
addEventListener('blur', closeMenu);
$('#back').onclick = back;
$('#syncState').onclick = settings;
$('#update').onclick = () => api.update();
$('#searchForm').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#search').value.trim();
  if (q.length < 2) return;
  view.focus();
  go({ name: 'search', q }, here.name !== 'search' || here.q !== q);
};

(async () => {
  BASE = await api.base();
  APP_VERSION = await api.version();
  Site.init(BASE, (p, form, ajax) => api.page(p, form, ajax));
  Mikai.init((p) => api.mikai(p));
  await reload();
  api.on('key', playerKey);
  api.on('fullscreen', (on) => { document.body.classList.toggle('fs', on); if (on) peek(); });
  api.on('update', drawUpdate);
  api.on('check', (all) => checkFresh(all));
  api.on('hide', () => closePlayer());
  api.on('open', async (id) => {
    if (P) await closePlayer();
    if ($('#dialog').open) $('#dialog').close();
    const a = S.list[id];
    go(a ? { name: 'anime', a } : { name: 'watch' });
  });
  drawUpdate(await api.updateState()); // the check may have been quicker than this window
  api.on('flush', async () => {
    try { await saveNow(); } catch (_) {}
    api.flushed();
  });
  api.on('store', (s) => {
    // something came from the projector
    S = s;
    drawNav();
    if (s.site.waiting && !siteError) sitePush();
    if (P) {
      // avoid closing an open dubbing dropdown when background sync arrives
      if (document.activeElement?.closest?.('.rail select')) return;
      return drawRail();
    }
    if ((['home', 'continue'].includes(here.name) || PAGE_OF[here.name])) { here.scroll = view.scrollTop; draw(); }
    else here.render?.();
  });
  draw();
  siteSync();
  setTimeout(() => checkFresh(), 15000);
  loadFriends().then(() => { if (!Object.keys(F).length) return; drawFriends(); if (['home', 'new', 'continue'].includes(here.name)) draw(); });
  setTimeout(() => refreshFriends(), 6000);
  // a poster of anitube did not come (the site may be closed): Mikai has one too
  document.addEventListener('error', (e) => {
    const src = e.target?.tagName === 'IMG' ? e.target.src : '';
    if (!src || /mikai\.me/.test(src)) return;
    const x = Object.values(S.list).find((v) => v.poster === src) || S.history.find((v) => v.poster === src), p = x && S.links[x.id]?.p;
    if (p) e.target.src = p;
  }, true);
  setTimeout(() => Source.linkAll(), 9000);
  setInterval(() => { if (Source.primary() === 'mikai') Source.linkAll(); }, 6 * 3600e3);
  setInterval(() => refreshFriends(), 30 * 60000);
  setInterval(() => siteSync(), 30 * 60000);
})();
