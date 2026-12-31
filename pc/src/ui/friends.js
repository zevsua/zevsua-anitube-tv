// Friends: lists of other people, as the site shows them to anybody who is logged in.
'use strict';
let F = {}; // {name: {t, ts, items: [{id, title, url, poster, status}]}}
let friendsOf = new Map(); // anime id -> [{name, status}]
let friendsNote = '';
const FRIEND_DOES = { 3: 'дивиться', 2: 'у планах', 4: 'переглянуто' };
const FACES = ['#8fc7ff', '#f2a6c4', '#9fdba6', '#d3b7ff', '#ffc27a', '#7fd8d3', '#f0a08c', '#cfd685'];

/** Everything is looked up by the login: name in the code is always that. Shown is the name from the site's profile, or the one the owner gave instead of it. */
const siteName = (name) => F[name]?.real || name;
const called = (name) => F[name]?.alias || siteName(name);
/** the picture of the site, or the first letter on a colour of its own */
function face(name, cls = '') {
  let n = 0;
  for (const c of name) n = (n * 31 + c.codePointAt(0)) >>> 0;
  const letter = el('i', { class: 'face ' + cls, style: `--face:${FACES[n % FACES.length]}` }, [...called(name)][0].toUpperCase());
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
  return el('span', { class: 'frs', title: l.map((x) => `${called(x.name)}: ${FRIEND_DOES[x.status]}`).join('\n') }, l.slice(0, 3).map((x) => face(x.name, 's' + x.status)));
}
const friendText = (id) => (friendsOf.get(id) || []).map((x) => `${called(x.name)}: ${FRIEND_DOES[x.status]}`).join(', ');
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
  const got = await Site.lists(name, kinds);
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
const friendsBusy = new Set(); // whose picture or lists are on the way
const friendsSay = (t) => { friendsNote = t; for (const x of document.querySelectorAll('.friendsState')) x.textContent = t; };
let friendsQueue = Promise.resolve(); // one reading at a time

/** The picture alone: quick, so it does not wait for the long lists. */
async function refreshFace(name) {
  try {
    const p = await Site.profile(name);
    if (!p || !F[name]) return false;
    const was = called(name), same = F[name].avatar === p.avatar && F[name].visit === p.visit && F[name].real === p.real;
    Object.assign(F[name], { avatar: p.avatar, visit: p.visit, real: p.real });
    const renamed = called(name) !== was;
    if (!same) { await api.friendSave(name, F[name]); drawFriends(); if (renamed && here.name === 'friends') repaint(); }
    return true;
  } catch (_) { return false; }
}

async function refreshLists(name, kinds) {
  const f = F[name];
  let next = await takeFriend(name, kinds);
  // gone from the short lists: most likely it is among the seen now
  const left = new Set(next.items.map((x) => x.id));
  if (!kinds.includes('seen') && f.items.some((x) => !left.has(x.id))) next = { ...next, ...await takeFriend(name, ['watch', 'will', 'seen']) };
  if (!F[name]) return false; // removed meanwhile
  // all at once gone looks like a trouble of the site, not of the friend
  if (kinds.length === 3 && !next.items.length && f.items.length) return false;
  next = { ...next, avatar: F[name].avatar, visit: F[name].visit, real: F[name].real, alias: F[name].alias, at: F[name].visit, looked: F[name].looked, news: friendNews(f, next) };
  const changed = next.news.length !== (f.news || []).length || next.items.length !== f.items.length;
  F[name] = next;
  await api.friendSave(name, next);
  return changed;
}

/** Every three hours a look at the profile; the lists only if the friend has been on the site since then (or once in three days), the long "seen" once a day. only: this friend, now and everything; all: everybody now. */
function refreshFriends(all = false, only = '') {
  if (!S.site.name || !Object.keys(F).length) return Promise.resolve();
  const names = () => (only ? [only] : Object.keys(F)).filter((n) => F[n]);
  if (all || only) for (const n of names()) friendsBusy.add(n);
  // pictures first and at once: also those that were never taken
  const faces = names().filter((n) => all || only || !F[n].visit || !F[n].real).map((n) => refreshFace(n));
  drawFriends();
  const run = friendsQueue.then(async () => {
    let changed = false;
    try {
      await Promise.all(faces);
      let known = false;
      for (const name of names()) {
        const f = F[name], now = Date.now(), every = all || only;
        const kinds = [...(every || now - f.t > 3 * 3600e3 ? ['watch', 'will'] : []), ...(every || now - f.ts > 24 * 3600e3 ? ['seen'] : [])];
        if (!kinds.length) continue;
        if (!known) { if (!(await Site.whoAmI()).name) throw new Error('Вхід на сайті застарів, увійди ще раз'); known = true; }
        friendsSay(`Оновлюю списки: ${called(name)}…`);
        if (!every) {
          if (!await refreshFace(name)) continue;
          if (F[name]?.visit && F[name].visit === F[name].at && now - f.ts < 72 * 3600e3) { F[name].t = now; await api.friendSave(name, F[name]); continue; }
        }
        if (await refreshLists(name, kinds)) changed = true;
        friendsBusy.delete(name);
        indexFriends();
        drawFriends();
      }
      friendsSay('');
      if (only) toast(`${called(only)}: оновлено`);
    } catch (e) { friendsSay(fail(e) + '.'); } finally {
      for (const n of names()) friendsBusy.delete(n);
      indexFriends();
      if (changed) repaint(); else drawFriends();
    }
  });
  friendsQueue = run.catch(() => {});
  return run;
}

/** The form that adds a friend by the nick. done(name) */
function friendForm(state, done) {
  const input = el('input', { type: 'text', placeholder: 'Логін друга на anitube', 'aria-label': 'Логін друга', spellcheck: 'false', autocomplete: 'off' });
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
      if (!p) bad = `На сайті немає користувача з логіном «${name}».`;
      else {
        name = p.name; // the nick, with the letters as the site writes them
        if (F[name]) return done(name, button.disabled = input.disabled = false);
        state.textContent = `Забираю списки: ${name}…`;
        const f = { ...await takeFriend(name, ['watch', 'will', 'seen']), avatar: p.avatar, visit: p.visit, at: p.visit, real: p.real, news: [], looked: Date.now() };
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
  view.append(el('div', { class: 'bar' }, el('div', { class: 'chips' }, names.map((n) => el('button', { 'aria-pressed': n === h.who, title: 'Логін: ' + n, onclick: () => { h.who = n; h.scroll = 0; draw(); } }, face(n, 'mini'), called(n)))), add));
  if (!names.length) { view.append(state, note('Введи логін друга або встав посилання на його профіль. Побачиш, що він дивиться, планує й уже подивився.')); return; }

  const f = F[h.who], both = friendBoth(h.who), of = (st) => (st === 'both' ? both : f.items.filter((x) => x.status === st));
  const time = new Date(f.t).toLocaleString('uk', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  if (!friendsNote) state.textContent = `Оновлено ${time}`;
  view.append(el('div', { class: 'bar' }, state, el('div', { class: 'chips' },
    el('button', { onclick: () => refreshFriends(true, h.who) }, 'Оновити'),
    el('button', { onclick: async () => {
      const gone = h.who, label = called(gone);
      delete F[gone];
      await api.friendRemove(gone);
      indexFriends();
      toast(`${label}: прибрано з друзів`);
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
const friendHint = (n) => (called(n) === n ? n : `${called(n)} (${n})`);
function renameFriend(n) {
  if (fpanel?.who !== n) openFriends('friend', n);
  fpanel.rename = true;
  drawFriends();
  $('#fpanel .fname input')?.select();
}
async function setAlias(n, text) {
  const t = text.trim().slice(0, 40);
  F[n].alias = t === siteName(n) ? '' : t; // empty: back to the name from the site
  if (fpanel) fpanel.rename = false;
  await api.friendSave(n, F[n]);
  repaint();
}
function closeFriends() { fpanel = null; drawFriends(); view.focus({ preventScroll: true }); }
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
  if (mode === 'add' && fpanel) $('#fpanel input')?.focus({ preventScroll: true });
}

let fdrawn = ''; // what is on the screen: drawing the same again would only make the pictures blink
function drawFriends() {
  const key = JSON.stringify([fpanel?.mode, fpanel?.who, fpanel?.rename, S.site.name, [...friendsBusy], Object.entries(F).map(([n, f]) => [n, f.t, f.avatar, f.visit, f.real, f.alias, unseen(f), f.items.length]), Object.values(S.list).map((x) => x.id + '/' + x.status).join()]);
  if (key === fdrawn) return;
  fdrawn = key;
  const names = Object.keys(F), all = names.reduce((n, x) => n + unseen(F[x]), 0);
  const badge = (n) => (n ? el('b', {}, upTo99(n)) : null);
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M9 11.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c0-3.700 3-6.300 7-6.300s7 2.600 7 6.300M16 3.900a4 4 0 0 1 0 7.200M18.500 14.300c2.200.9 3.500 3 3.500 5.700');
  svg.append(path);
  $('#frail').replaceChildren(
    el('button', { class: 'fico', title: 'Новини друзів', 'aria-label': `Новини друзів${all ? ', нового: ' + all : ''}`, 'aria-pressed': fpanel?.mode === 'news', onclick: () => openFriends('news') }, svg, badge(all)),
    ...names.map((n) => el('button', { class: 'fface' + (friendsBusy.has(n) ? ' busy' : ''), title: friendHint(n), 'aria-label': called(n) + (unseen(F[n]) ? ', нового: ' + unseen(F[n]) : ''), 'aria-pressed': fpanel?.who === n, onclick: () => openFriends('friend', n),
      oncontextmenu: (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, [['Усі списки', () => go({ name: 'friends', who: n })], ['Змінити ім\'я', () => renameFriend(n)], ['Оновити', () => refreshFriends(true, n)]]); } }, face(n), badge(unseen(F[n])))),
    el('button', { class: 'fplus', title: 'Додати друга', 'aria-label': 'Додати друга', 'aria-pressed': fpanel?.mode === 'add', onclick: () => openFriends('add') }, '+'));

  const box = $('#fpanel');
  if (fpanel?.who && !F[fpanel.who]) fpanel = null;
  // it lies over the page and slides out from behind the strip, so nothing on the page moves
  const was = box.classList.contains('open');
  box.classList.toggle('open', !!fpanel);
  box.inert = !fpanel;
  if (!fpanel) return; // what was there leaves together with the panel
  // somebody is typing a nick there
  if (fpanel.mode === 'add' && was && $('.fadd', box) && S.site.name) return;
  if (fpanel.rename && was && $('.fname input', box)) return;
  const keep = box.scrollTop;
  const state = el('p', { class: 'sub friendsState' }, friendsNote);
  const cross = el('button', { class: 'cross', title: 'Згорнути (Esc)', 'aria-label': 'Згорнути', onclick: closeFriends }, '›');
  const login = !S.site.name && el('div', { class: 'note' }, 'Сайт показує списки інших людей лише тим, хто увійшов в акаунт anitube.', el('button', { onclick: settings }, 'Увійти в акаунт'));
  if (login && fpanel.mode !== 'friend') box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Друзі'), cross), login);
  else if (fpanel.mode === 'add') box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Додати друга'), cross), friendForm(state, (name) => openFriends('friend', name)), state,
    el('p', { class: 'sub' }, 'Потрібен логін, а не ім\'я. Він є вгорі сторінки профілю: «Профіль користувача …». Можна просто вставити посилання на профіль.'));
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
  for (const x of all) { if (day(x.t) !== last) out.push(el('h3', {}, last = day(x.t))); out.push(friendRow(x, `${called(x.n)}: ${NEWS[x.status]}`, x.n, isNew(x.n, x))); }
  box.replaceChildren(el('div', { class: 'fhead' }, el('h2', {}, 'Що в друзів'), cross), names.length ? el('button', { onclick: () => go({ name: 'friends' }) }, 'Усі друзі на весь екран') : '', state,
    ...(out.length ? out : [el('p', { class: 'sub' }, names.length ? 'Поки без новин. Тут з\'являтиметься, що друзі почали дивитися, запланували чи подивилися.' : 'Додай друга кнопкою «+», і тут з\'являться його новини.')]));
}

function friendPanel(box, cross, state, name) {
  const f = F[name], of = (st) => f.items.filter((x) => x.status === st), watch = of(WATCH), both = friendBoth(name), news = (f.news || []).slice(0, 5);
  const full = (tab) => () => go({ name: 'friends', who: name, tab });
  const input = fpanel.rename && el('input', { type: 'text', value: called(name), maxlength: 40, placeholder: siteName(name), 'aria-label': 'Ім\'я в програмі', spellcheck: 'false',
    onkeydown: (e) => { if (e.key !== 'Escape') return; e.stopPropagation(); fpanel.rename = false; e.target.remove(); drawFriends(); } });
  const title = input ? el('form', { class: 'fname', onsubmit: (e) => { e.preventDefault(); setAlias(name, input.value); } }, input, el('button', { class: 'main', type: 'submit' }, 'ОК'))
    : el('button', { class: 'fname', title: 'Змінити ім\'я в програмі', onclick: () => renameFriend(name) }, el('h2', {}, called(name)), el('span', { 'aria-hidden': 'true' }, '✎'));
  box.replaceChildren(
    el('div', { class: 'fhead' }, face(name, 'big'), el('div', {}, title, called(name) === name ? null : el('small', {}, name), el('small', { class: 'sub' }, `Переглянуто ${of(SEEN).length}, у планах ${of(WILL).length}`), f.visit ? el('small', { class: 'sub' }, 'На сайті ' + f.visit.replace(` ${new Date().getFullYear()}`, ',')) : null), cross),
    state,
    ...(news.length ? [el('h3', {}, 'Нове'), ...news.map((x) => friendRow(x, NEWS[x.status], null, isNew(name, x)))] : []),
    el('h3', {}, 'Зараз дивиться'), ...(watch.length ? watch.slice(0, 6).map((x) => friendRow(x)) : [el('p', { class: 'sub' }, 'Зараз нічого.')]),
    watch.length > 6 ? el('button', { onclick: full(WATCH) }, `Ще ${watch.length - 6}`) : '',
    ...(both.length ? [el('h3', {}, `Запланували ви обоє, ${both.length}`),
      el('div', { class: 'fboth' }, both.slice(0, 8).map((x) => withPeek(el('button', { 'aria-label': x.title, onclick: () => go({ name: 'anime', a: x }) }, x.poster ? el('img', { src: x.poster, alt: '', loading: 'lazy' }) : x.title), x))),
      el('button', { class: 'main', onclick: () => { const k = wheelAdd(both); if (here.name === 'wheel') draw(); else go({ name: 'wheel' }); closeFriends(); toast(k ? `На колесі додалося: ${k}` : 'Усе це вже на колесі'); } }, 'Кинути на колесо')] : []),
    el('button', { onclick: full(WATCH) }, 'Усі списки на весь екран'));
}
