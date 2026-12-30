// Friends: lists of other people, as the site shows them to anybody who is logged in.
'use strict';
let F = {}; // {name: {t, ts, items: [{id, title, url, poster, status}]}}
let friendsOf = new Map(); // anime id -> [{name, status}]
let friendsNote = '';
let friendsRun = null;
const FRIEND_DOES = { 3: 'дивиться', 2: 'у планах', 4: 'переглянуто' };
const FACES = ['#8fc7ff', '#f2a6c4', '#9fdba6', '#d3b7ff', '#ffc27a', '#7fd8d3', '#f0a08c', '#cfd685'];

/** the picture of the site, or the first letter on a colour of its own */
function face(name, cls = '') {
  let n = 0;
  for (const c of name) n = (n * 31 + c.codePointAt(0)) >>> 0;
  const letter = el('i', { class: 'face ' + cls, style: `--face:${FACES[n % FACES.length]}` }, [...name][0].toUpperCase());
  const src = F[name]?.avatar;
  if (src) letter.append(el('img', { src, alt: '', onerror: (e) => e.target.remove() }));
  return letter;
}

function indexFriends() {
  friendsOf = new Map();
  for (const [name, f] of Object.entries(F)) for (const x of f.items) {
    if (!friendsOf.has(x.id)) friendsOf.set(x.id, []);
    friendsOf.get(x.id).push({ name, status: x.status });
  }
  // who is watching right now matters most
  for (const l of friendsOf.values()) l.sort((a, b) => [3, 4, 2].indexOf(a.status) - [3, 4, 2].indexOf(b.status));
}
async function loadFriends() { F = await api.friends(); indexFriends(); }

/** small faces in the corner of a poster. but: whose page it is, there the face would be on every poster */
function friendMarks(id, but) {
  const l = (friendsOf.get(id) || []).filter((x) => x.name !== but);
  if (!l.length) return null;
  return el('span', { class: 'frs', title: l.map((x) => `${x.name}: ${FRIEND_DOES[x.status]}`).join('\n') }, l.slice(0, 3).map((x) => face(x.name, 's' + x.status)));
}
const friendText = (id) => (friendsOf.get(id) || []).map((x) => `${x.name}: ${FRIEND_DOES[x.status]}`).join(', ');
/** planned by both */
const friendBoth = (name) => (F[name]?.items || []).filter((x) => x.status === WILL && statusOf(x.id) === WILL);

/** A nick or a link to a profile or a list. */
function friendName(s) {
  const m = /\/(?:user|mylists)\/([^/?#]+)/.exec(s);
  if (!m) return s.trim().replace(/^@/, '');
  try { return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim(); } catch (_) { return m[1]; }
}

async function takeFriend(name, kinds) {
  const old = F[name]?.items || [], now = Date.now();
  const got = await Site.lists(name, kinds, 200);
  const status = { watch: WATCH, will: WILL, seen: SEEN }, fresh = new Set(got.map((x) => x.id));
  const items = got.concat(old.filter((x) => !fresh.has(x.id) && !kinds.some((k) => status[k] === x.status)));
  return { ...F[name], t: now, ts: kinds.includes('seen') ? now : F[name]?.ts || 0, items };
}
/** What has changed in the lists of a friend since the last look: that is the news. */
function friendNews(old, next) {
  const was = new Map(old.items.map((x) => [x.id, x.status])), t = Date.now();
  const fresh = next.items.filter((x) => was.get(x.id) !== x.status).map((x) => ({ ...x, t }));
  return fresh.concat(old.news || []).slice(0, 60);
}
async function takeProfile(name, f) {
  const p = await Site.profile(name);
  return p ? { ...f, avatar: p.avatar, visit: p.visit } : f;
}

/** The short lists every hour, the long "seen" once a day. */
function refreshFriends(all = false) {
  if (!S.site.name || !Object.keys(F).length) return Promise.resolve();
  return friendsRun ||= (async () => {
    let changed = false;
    const say = (t) => { friendsNote = t; for (const x of document.querySelectorAll('.friendsState')) x.textContent = t; };
    try {
      let known = false;
      for (const name of Object.keys(F)) {
        const f = F[name], now = Date.now();
        const kinds = [...(all || now - f.t > 3600e3 ? ['watch', 'will'] : []), ...(all || now - f.ts > 24 * 3600e3 ? ['seen'] : [])];
        if (!kinds.length) continue;
        if (!known) { if (!(await Site.whoAmI()).name) throw new Error('Вхід на сайті застарів, увійди ще раз'); known = true; }
        say(`Оновлюю списки: ${name}…`);
        let next = await takeFriend(name, kinds);
        // gone from the short lists: most likely it is among the seen now
        const left = new Set(next.items.map((x) => x.id));
        if (!kinds.includes('seen') && f.items.some((x) => !left.has(x.id))) next = { ...next, ...await takeFriend(name, ['watch', 'will', 'seen']) };
        try { next = await takeProfile(name, next); } catch (_) { /* the old picture is fine */ }
        if (!F[name]) continue; // removed meanwhile
        // all at once gone looks like a trouble of the site, not of the friend
        if (kinds.length === 3 && !next.items.length && f.items.length) continue;
        next.news = friendNews(f, next);
        F[name] = next;
        changed = true;
        await api.friendSave(name, next);
      }
      say('');
    } catch (e) { say(fail(e) + '.'); } finally {
      friendsRun = null;
      indexFriends();
      if (changed) repaint(); else drawFriends();
    }
  })();
}

/** The form that adds a friend by the nick. done(name) */
function friendForm(state, done) {
  const input = el('input', { type: 'text', placeholder: 'Нік друга на anitube', 'aria-label': 'Нік друга', spellcheck: 'false', autocomplete: 'off' });
  const button = el('button', { type: 'submit' }, 'Додати');
  return el('form', { class: 'fadd', onsubmit: async (e) => {
    e.preventDefault();
    let name = friendName(input.value);
    if (!name) return;
    if (F[name]) return done(name);
    if (name.toLowerCase() === S.site.name.toLowerCase()) { state.textContent = 'Це ти, твої списки вже є в меню.'; return; }
    button.disabled = input.disabled = true;
    state.textContent = `Шукаю: ${name}…`;
    let bad = '';
    try {
      const p = await Site.profile(name);
      if (!p) bad = `На сайті немає користувача «${name}». Нік треба писати точно.`;
      else {
        name = p.name; // as the site writes it
        state.textContent = `Забираю списки: ${name}…`;
        const f = { ...await takeFriend(name, ['watch', 'will', 'seen']), avatar: p.avatar, visit: p.visit, news: [], looked: Date.now() };
        F[name] = f;
        await api.friendSave(name, f);
        indexFriends();
        repaint();
        state.textContent = '';
        if (!f.items.length) toast(`${name}: списків поки не видно`);
      }
    } catch (x) { bad = fail(x) + '.'; }
    button.disabled = input.disabled = false;
    if (!bad) return done(name);
    state.textContent = bad;
    input.focus();
  } }, input, button);
}

function friendsPage(h) {
  const mine = ticket;
  view.append(heading('Друзі'));
  if (!S.site.name) {
    return view.append(el('div', { class: 'note' }, 'Сайт показує списки інших людей лише тим, хто увійшов. Увійди в акаунт anitube, і тут можна буде додати друзів за ніком.', el('button', { onclick: settings }, 'Увійти в акаунт')));
  }
  const names = Object.keys(F);
  if (!F[h.who]) h.who = names[0];
  h.tab ||= WATCH;
  const state = el('span', { class: 'sub friendsState' }, friendsNote);
  const add = friendForm(state, (name) => { h.who = name; h.tab = WATCH; h.scroll = 0; if (mine === ticket) draw(); });
  view.append(el('div', { class: 'bar' }, el('div', { class: 'chips' }, names.map((n) => el('button', { 'aria-pressed': n === h.who, onclick: () => { h.who = n; h.scroll = 0; draw(); } }, face(n, 'mini'), n))), add));
  if (!names.length) { view.append(state, note('Введи нік друга так, як він написаний на сайті, або встав посилання на його профіль. Побачиш, що він дивиться, планує й уже подивився.')); return; }

  const f = F[h.who], both = friendBoth(h.who), of = (st) => (st === 'both' ? both : f.items.filter((x) => x.status === st));
  const time = new Date(f.t).toLocaleString('uk', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  if (!friendsNote) state.textContent = `Оновлено ${time}`;
  view.append(el('div', { class: 'bar' }, state, el('div', { class: 'chips' },
    el('button', { onclick: () => refreshFriends(true) }, 'Оновити'),
    el('button', { onclick: async () => {
      const gone = h.who;
      delete F[gone];
      await api.friendRemove(gone);
      indexFriends();
      toast(`${gone}: прибрано з друзів`);
      if (fpanel?.who === gone) fpanel = null;
      drawFriends();
      if (mine === ticket) draw();
    } }, 'Прибрати з друзів'))),
  el('div', { class: 'chips ftabs' }, [[WATCH, 'Переглядає'], [WILL, 'Заплановано'], [SEEN, 'Подивився'], ['both', 'Заплановано в обох']].map(([k, t]) =>
    el('button', { 'aria-pressed': h.tab === k, onclick: () => { h.tab = k; h.scroll = 0; draw(); } }, t, el('small', {}, of(k).length)))));
  const items = of(h.tab);
  view.append(items.length ? el('div', { class: 'grid' }, items.map((a) => card(a, { friend: h.who }))) : note(h.tab === 'both' ? 'Поки нема нічого, що запланували ви обоє.' : 'Тут порожньо.'));
}

// ---------------------------------------------------------------- the strip on the right and what opens from it

let fpanel = null; // {mode: 'news' | 'friend' | 'add', who}
const unseen = (f) => (f.news || []).filter((x) => x.t > (f.looked || 0)).length;
const upTo99 = (n) => (n > 99 ? '99+' : String(n));

/** the page under the panel, with the new marks on it */
function repaint() {
  if (!P && here.name !== 'wheel') { here.scroll = view.scrollTop; draw(); } else drawFriends();
}
function closeFriends() { fpanel = null; drawFriends(); view.focus(); }
function openFriends(mode, who) {
  const same = fpanel && fpanel.mode === mode && fpanel.who === who;
  fpanel = same ? null : { mode, who };
  if (!same) {
    // whoever looks at the news has seen it; the panel still shows what was new this time
    fpanel.new = new Set();
    for (const [name, f] of Object.entries(F)) if (mode === 'news' || name === who) {
      (f.news || []).filter((x) => x.t > (f.looked || 0)).forEach((x) => fpanel.new.add(name + x.id + x.t));
      if (unseen(f)) { f.looked = Date.now(); api.friendSave(name, f); }
    }
  }
  drawFriends();
  $('#fpanel').scrollTop = 0;
  if (mode === 'add' && fpanel) $('#fpanel input')?.focus();
}

function drawFriends() {
  const names = Object.keys(F), all = names.reduce((n, x) => n + unseen(F[x]), 0);
  const badge = (n) => (n ? el('b', {}, upTo99(n)) : null);
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M9 11.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c0-3.700 3-6.300 7-6.300s7 2.600 7 6.300M16 3.900a4 4 0 0 1 0 7.200M18.500 14.300c2.200.9 3.500 3 3.500 5.700');
  svg.append(path);
  $('#frail').replaceChildren(
    el('button', { class: 'fico', title: 'Новини друзів', 'aria-label': `Новини друзів${all ? ', нового: ' + all : ''}`, 'aria-pressed': fpanel?.mode === 'news', onclick: () => openFriends('news') }, svg, badge(all)),
    ...names.map((n) => el('button', { class: 'fface', title: n, 'aria-label': n + (unseen(F[n]) ? ', нового: ' + unseen(F[n]) : ''), 'aria-pressed': fpanel?.who === n, onclick: () => openFriends('friend', n),
      oncontextmenu: (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, [['Усі списки', () => go({ name: 'friends', who: n })], ['Оновити', () => refreshFriends(true)]]); } }, face(n), badge(unseen(F[n])))),
    el('button', { class: 'fplus', title: 'Додати друга', 'aria-label': 'Додати друга', 'aria-pressed': fpanel?.mode === 'add', onclick: () => openFriends('add') }, '+'));

  const box = $('#fpanel');
  if (fpanel?.who && !F[fpanel.who]) fpanel = null;
  document.body.classList.toggle('fopen', !!fpanel);
  if (!fpanel) { box.hidden = true; return box.replaceChildren(); }
  // somebody is typing a nick there
  if (fpanel.mode === 'add' && !box.hidden && $('.fadd', box) && S.site.name) return;
  const keep = box.scrollTop;
  box.hidden = false;
  const state = el('p', { class: 'sub friendsState' }, friendsNote);
  const cross = el('button', { class: 'cross', title: 'Згорнути (Esc)', 'aria-label': 'Згорнути', onclick: closeFriends }, '›');
  const login = !S.site.name && el('div', { class: 'note' }, 'Сайт показує списки інших людей лише тим, хто увійшов в акаунт anitube.', el('button', { onclick: settings }, 'Увійти в акаунт'));
  if (login && fpanel.mode !== 'friend') box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Друзі'), cross), login);
  else if (fpanel.mode === 'add') box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Додати друга'), cross), friendForm(state, (name) => openFriends('friend', name)), state,
    el('p', { class: 'sub' }, 'Пиши нік точно як на сайті або встав посилання на профіль.'));
  else if (fpanel.mode === 'news') newsPanel(box, cross, state, names);
  else friendPanel(box, cross, state, fpanel.who);
  box.scrollTop = keep;
}

const MINE = { 3: 'Ти теж дивишся', 2: 'У тебе в планах', 4: 'У тебе переглянуто' };
/** one line with a poster. note under the title: what about it on my side */
function friendRow(a, top, who, fresh) {
  const mine = MINE[statusOf(a.id)];
  return withPeek(el('button', { class: 'frow' + (fresh ? ' new' : ''), onclick: () => go({ name: 'anime', a }), oncontextmenu: (e) => { e.preventDefault(); hidePeek(); cardMenu(e, a, {}); } },
    el('span', { class: 'fpic' }, a.poster ? el('img', { src: a.poster, alt: '', loading: 'lazy' }) : null, who ? face(who, 'mini') : null),
    el('span', { class: 'ftext' }, top ? el('small', {}, top) : null, el('b', {}, a.title), mine ? el('small', { class: 'gold' }, mine) : null)), a);
}
const NEWS = { 3: 'тепер дивиться', 2: 'додано в «Заплановано»', 4: 'переглянуто' };
const isNew = (name, x) => fpanel.new?.has(name + x.id + x.t);

function newsPanel(box, cross, state, names) {
  const all = names.flatMap((n) => (F[n].news || []).map((x) => ({ ...x, n }))).sort((a, b) => b.t - a.t).slice(0, 40);
  const day = (t) => { const d = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return d === 0 ? 'Сьогодні' : d === 1 ? 'Учора' : new Date(t).toLocaleDateString('uk', { day: 'numeric', month: 'long' }); };
  const out = [];
  let last = '';
  for (const x of all) { if (day(x.t) !== last) out.push(el('h3', {}, last = day(x.t))); out.push(friendRow(x, `${x.n}: ${NEWS[x.status]}`, x.n, isNew(x.n, x))); }
  box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Що в друзів'), cross), state,
    ...(out.length ? out : [el('p', { class: 'sub' }, names.length ? 'Поки без новин. Тут з\'являтиметься, що друзі почали дивитися, запланували чи подивилися.' : 'Додай друга кнопкою «+», і тут з\'являться його новини.')]));
}

function friendPanel(box, cross, state, name) {
  const f = F[name], of = (st) => f.items.filter((x) => x.status === st), watch = of(WATCH), both = friendBoth(name), news = (f.news || []).slice(0, 5);
  const full = (tab) => () => go({ name: 'friends', who: name, tab });
  box.replaceChildren(
    el('div', { class: 'fhead' }, face(name, 'big'), el('div', {}, el('h2', {}, name), el('small', { class: 'sub' }, `Переглянуто ${of(SEEN).length}, у планах ${of(WILL).length}`), f.visit ? el('small', { class: 'sub' }, 'На сайті ' + f.visit.replace(` ${new Date().getFullYear()}`, ',')) : null), cross),
    state,
    ...(news.length ? [el('h3', {}, 'Нове'), ...news.map((x) => friendRow(x, NEWS[x.status], null, isNew(name, x)))] : []),
    el('h3', {}, 'Зараз дивиться'), ...(watch.length ? watch.slice(0, 6).map((x) => friendRow(x)) : [el('p', { class: 'sub' }, 'Зараз нічого.')]),
    watch.length > 6 ? el('button', { onclick: full(WATCH) }, `Ще ${watch.length - 6}`) : '',
    ...(both.length ? [el('h3', {}, `Запланували ви обоє, ${both.length}`),
      el('div', { class: 'fboth' }, both.slice(0, 8).map((x) => withPeek(el('button', { 'aria-label': x.title, onclick: () => go({ name: 'anime', a: x }) }, x.poster ? el('img', { src: x.poster, alt: '', loading: 'lazy' }) : x.title), x))),
      el('button', { class: 'main', onclick: () => { const k = wheelAdd(both); if (here.name === 'wheel') draw(); else go({ name: 'wheel' }); toast(k ? `На колесі додалося: ${k}` : 'Усе це вже на колесі'); } }, 'Кинути на колесо')] : []),
    el('button', { onclick: full(WATCH) }, 'Усі списки на весь екран'));
}
