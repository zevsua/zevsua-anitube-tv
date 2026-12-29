// Friends: lists of other people, as the site shows them to anybody who is logged in.
'use strict';
let F = {}; // {name: {t, ts, items: [{id, title, url, poster, status}]}}
let friendsOf = new Map(); // anime id -> [{name, status}]
let friendsNote = '';
let friendsRun = null;
const FRIEND_DOES = { 3: 'дивиться', 2: 'планує', 4: 'подивився' };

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

/** small letters in the corner of a poster. but: whose page it is, there the letter would be on every poster */
function friendMarks(id, but) {
  const l = (friendsOf.get(id) || []).filter((x) => x.name !== but);
  if (!l.length) return null;
  return el('span', { class: 'frs', title: l.map((x) => `${x.name}: ${FRIEND_DOES[x.status]}`).join('\n') }, l.slice(0, 3).map((x) => el('i', { class: 's' + x.status }, [...x.name][0].toUpperCase())));
}
const friendText = (id) => (friendsOf.get(id) || []).map((x) => `${x.name} ${FRIEND_DOES[x.status]}`).join(', ');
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
  return { t: now, ts: kinds.includes('seen') ? now : F[name]?.ts || 0, items };
}

/** The short lists every hour, the long "seen" once a day. */
function refreshFriends(all = false) {
  if (!S.site.name || !Object.keys(F).length) return Promise.resolve();
  return friendsRun ||= (async () => {
    let changed = false;
    const say = (t) => { friendsNote = t; if ($('#friendsState')) $('#friendsState').textContent = t; };
    try {
      let known = false;
      for (const name of Object.keys(F)) {
        const f = F[name], now = Date.now();
        const kinds = [...(all || now - f.t > 3600e3 ? ['watch', 'will'] : []), ...(all || now - f.ts > 24 * 3600e3 ? ['seen'] : [])];
        if (!kinds.length) continue;
        if (!known) { if (!(await Site.whoAmI()).name) throw new Error('Вхід на сайті застарів, увійди ще раз'); known = true; }
        say(`Оновлюю списки: ${name}…`);
        const next = await takeFriend(name, kinds);
        if (!F[name]) continue; // removed meanwhile
        // all at once gone looks like a trouble of the site, not of the friend
        if (kinds.length === 3 && !next.items.length && f.items.length) continue;
        F[name] = next;
        changed = true;
        await api.friendSave(name, next);
      }
      say('');
    } catch (e) { say(fail(e) + '.'); } finally {
      friendsRun = null;
      indexFriends();
      if (changed && here.name === 'friends' && !P) { here.scroll = view.scrollTop; draw(); }
    }
  })();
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
  const state = el('span', { class: 'sub', id: 'friendsState' }, friendsNote);
  const input = el('input', { type: 'text', placeholder: 'Нік друга на anitube', 'aria-label': 'Нік друга', spellcheck: 'false', autocomplete: 'off' });
  const button = el('button', { type: 'submit' }, 'Додати');
  const add = el('form', { class: 'fadd', onsubmit: async (e) => {
    e.preventDefault();
    const name = friendName(input.value);
    if (!name) return;
    if (F[name]) { h.who = name; return draw(); }
    if (name.toLowerCase() === S.site.name.toLowerCase()) { state.textContent = 'Це ти сам, твої списки вже є в меню.'; return; }
    button.disabled = input.disabled = true;
    state.textContent = `Забираю списки: ${name}…`;
    let bad = '';
    try {
      const f = await takeFriend(name, ['watch', 'will', 'seen']);
      if (f.items.length) { F[name] = f; await api.friendSave(name, f); indexFriends(); } else bad = `Списків «${name}» не видно. Перевір, чи нік написаний точно як на сайті, і чи людина веде там списки.`;
    } catch (x) { bad = fail(x) + '.'; }
    if (mine !== ticket) return;
    if (!bad) { h.who = name; h.tab = WATCH; return draw(); }
    state.textContent = bad;
    button.disabled = input.disabled = false;
    input.focus();
  } }, input, button);
  view.append(el('div', { class: 'bar' }, el('div', { class: 'chips' }, names.map((n) => el('button', { 'aria-pressed': n === h.who, onclick: () => { h.who = n; h.scroll = 0; draw(); } }, n))), add));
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
      if (mine === ticket) draw();
    } }, 'Прибрати з друзів'))),
  el('div', { class: 'chips ftabs' }, [[WATCH, 'Переглядає'], [WILL, 'Заплановано'], [SEEN, 'Подивився'], ['both', 'Заплановано в обох']].map(([k, t]) =>
    el('button', { 'aria-pressed': h.tab === k, onclick: () => { h.tab = k; h.scroll = 0; draw(); } }, t, el('small', {}, of(k).length)))));
  const items = of(h.tab);
  view.append(items.length ? el('div', { class: 'grid' }, items.map((a) => card(a, { friend: h.who }))) : note(h.tab === 'both' ? 'Поки нема нічого, що запланували ви обоє.' : 'Тут порожньо.'));
}
