// The wheel: several anime, points if wanted, one winner. At once or by knocking them out one by one.
'use strict';
const Wheel = (() => {
  const weight = (x, points) => (points ? Math.max(1, Number(x.points) || 1) : 1);

  /**
   * Sectors of the wheel: [{x, part}], the parts make 1.
   * Winner at once: the more points, the bigger the sector.
   * Knocking out: a sector is the chance to leave, so more points make it smaller. With (1 - w/all) / (n - 1)
   * the chance to be the last one stays exactly w/all, the same as in one spin.
   */
  function sectors(items, points, out) {
    const all = items.reduce((s, x) => s + weight(x, points), 0), n = items.length;
    return items.map((x) => ({ x, part: n < 2 ? 1 : out ? (1 - weight(x, points) / all) / (n - 1) : weight(x, points) / all }));
  }
  /** the chance to win, the same in both games */
  function chances(items, points) {
    const all = items.reduce((s, x) => s + weight(x, points), 0);
    return new Map(items.map((x) => [x.id, weight(x, points) / all]));
  }
  /** at: 0..1 around the wheel */
  function pick(list, at) {
    let sum = 0;
    for (const s of list) { sum += s.part; if (at < sum) return s; }
    return list[list.length - 1];
  }
  const random = () => { const a = crypto.getRandomValues(new Uint32Array(2)); return (a[0] * 2 ** 21 + (a[1] >>> 11)) / 2 ** 53; };
  return { sectors, chances, pick, random };
})();
if (typeof module !== 'undefined') module.exports = Wheel;

// ---------------------------------------------------------------- page

/* eight hues in a fixed order; an anime keeps its own when others leave */
const WHEEL_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
let wheel = null;    // {items: [{id, title, url, poster, points, c, out}], points, mode, sec, auto}
let wheelAngle = 0;  // it stays where it stopped
let wheelSpin = null;

function wheelData() {
  if (!wheel) wheel = { items: [], points: false, mode: 'out', sec: 6, auto: true, ...(S.settings.wheel || {}) };
  return wheel;
}
const saveWheel = () => { S.settings.wheel = wheel; api.wheel(wheel); };
const inWheel = (id) => wheelData().items.some((x) => x.id === id);
function wheelAdd(list) {
  const w = wheelData();
  let n = 0;
  for (const a of list) {
    if (w.items.length >= 100) { toast('На колесі вже 100, більше не влізе'); break; }
    if (!a.title || inWheel(a.id)) continue;
    // the least used colour, so that neighbours differ
    const used = WHEEL_COLORS.map((_, c) => w.items.filter((x) => x.c === c).length);
    w.items.push({ id: a.id, title: a.title, url: a.url || '', poster: a.poster || '', points: 1, c: used.indexOf(Math.min(...used)), out: 0 });
    n++;
  }
  if (n) { w.items.forEach((x) => { x.out = 0; }); saveWheel(); }
  return n;
}
function wheelRemove(id) {
  const w = wheelData();
  w.items = w.items.filter((x) => x.id !== id);
  saveWheel();
}

function wheelPage(h) {
  const w = wheelData();
  const mine = ticket;
  const canvas = el('canvas', { role: 'img', 'aria-label': 'Колесо' });
  const under = el('div', { class: 'under', 'aria-live': 'polite' });
  const prize = el('div', { class: 'prize', hidden: true });
  const main = el('button', { class: 'main go', onclick: () => (wheelSpin ? stop() : start()) });
  const list = el('div', { class: 'wlist' }), opts = el('div', { class: 'wopts' }), found = el('div', { class: 'found', hidden: true });
  const alive = () => w.items.filter((x) => !x.out);
  const parts = () => Wheel.sectors(alive(), w.points, w.mode === 'out');
  let now = null; // what is under the arrow

  // ---- drawing
  const W = 560;
  function paint() {
    const k = devicePixelRatio || 1, c = canvas.getContext('2d'), r = W / 2 - 14;
    if (canvas.width !== Math.round(W * k)) canvas.width = canvas.height = Math.round(W * k);
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, W, W);
    c.save();
    c.translate(W / 2, W / 2);
    c.rotate(wheelAngle);
    const p = parts();
    let a = 0;
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    for (const { x, part } of p) {
      const b = a + part * Math.PI * 2;
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, r, a, b);
      c.closePath();
      c.fillStyle = WHEEL_COLORS[x.c % WHEEL_COLORS.length];
      c.fill();
      if (p.length > 1) { c.strokeStyle = '#14161c'; c.lineWidth = 2; c.stroke(); }
      // the name goes from the rim to the middle; a sector that is too thin stays without one, the arrow tells it anyway
      let high = Math.min(20, (b - a) * r * 0.62);
      if (high >= 9) {
        c.save();
        c.rotate((a + b) / 2);
        const font = () => { c.font = `650 ${high}px "Segoe UI", sans-serif`; };
        font();
        c.fillStyle = '#fff';
        c.shadowColor = 'rgba(0, 0, 0, .75)';
        c.shadowBlur = 4;
        let t = x.title.split(' / ')[0];
        // up to the hub, or to where the sector gets thinner than the letters
        const room = r - 16 - Math.max(42, b - a < 1 ? high * 0.95 / (b - a) : 0);
        const wide = c.measureText(t).width;
        if (wide > room && high > 14) { high = Math.max(14, high * room / wide); font(); }
        if (c.measureText(t).width > room) { while (t.length > 1 && c.measureText(t + '…').width > room) t = t.slice(0, -1); t = t.trimEnd() + '…'; }
        c.fillText(t, r - 16, 0);
        c.restore();
      }
      a = b;
    }
    if (!p.length) { c.beginPath(); c.arc(0, 0, r, 0, 7); c.fillStyle = '#20242e'; c.fill(); }
    c.restore();
    // hub and arrow
    c.beginPath(); c.arc(W / 2, W / 2, 34, 0, 7); c.fillStyle = '#14161c'; c.fill();
    c.beginPath(); c.arc(W / 2, W / 2, 9, 0, 7); c.fillStyle = '#ffaa28'; c.fill();
    c.beginPath(); c.moveTo(W / 2 - 17, 1); c.lineTo(W / 2 + 17, 1); c.lineTo(W / 2, 37); c.closePath();
    c.fillStyle = '#ffaa28'; c.fill(); c.strokeStyle = '#14161c'; c.lineWidth = 3; c.stroke();
    const s = p.length ? Wheel.pick(p, atArrow()) : null;
    if (now !== s?.x) { now = s?.x || null; under.textContent = now ? now.title : ''; }
    return s;
  }
  /** the arrow is at the top; where it points on the wheel itself, 0..1 */
  const atArrow = () => { const x = (-Math.PI / 2 - wheelAngle) / (Math.PI * 2); return x - Math.floor(x); };

  // ---- one spin
  function spin() {
    return new Promise((done) => {
      const target = Wheel.random(); // every point of the rim is equally likely, so the size of a sector is its chance
      const quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const ms = quick ? 300 : w.sec * 1000, from = wheelAngle % (Math.PI * 2);
      let to = -Math.PI / 2 - target * Math.PI * 2;
      while (to < from) to += Math.PI * 2;
      if (!quick) to += Math.PI * 2 * Math.max(2, Math.round(w.sec * 1.3));
      const t0 = performance.now(), me = wheelSpin;
      const frame = (t) => {
        if (wheelSpin !== me || mine !== ticket) return done(null);
        const k = Math.min(1, Math.max(0, (t - t0) / ms));
        wheelAngle = from + (to - from) * (1 - (1 - k) ** 4);
        const s = paint();
        if (k < 1) requestAnimationFrame(frame); else done(s.x);
      };
      requestAnimationFrame(frame);
    });
  }
  async function start() {
    if (alive().length < 2) { if (w.items.length >= 2) back0(); else return toast('Додай хоча б два аніме'); }
    const me = wheelSpin = {};
    prize.hidden = true;
    controls();
    let winner = null;
    if (w.mode === 'once') winner = await spin();
    else {
      do {
        const x = await spin();
        if (!x || wheelSpin !== me) return;
        x.out = Math.max(0, ...w.items.map((y) => y.out)) + 1;
        saveWheel();
        under.textContent = `Вибуває: ${x.title}`;
        rows();
        await pause(alive().length > 1 && w.auto ? 1300 : 700);
        if (wheelSpin !== me || mine !== ticket) return;
        now = null;
        paint();
      } while (alive().length > 1 && w.auto);
      if (alive().length === 1) winner = alive()[0];
    }
    if (wheelSpin !== me) return;
    wheelSpin = null;
    if (mine !== ticket) return;
    controls();
    if (winner) crown(winner);
  }
  function stop() { wheelSpin = null; controls(); }
  function back0() { w.items.forEach((x) => { x.out = 0; }); saveWheel(); prize.hidden = true; now = null; rows(); paint(); }

  function crown(x) {
    under.textContent = '';
    prize.replaceChildren(x.poster ? el('img', { src: x.poster, alt: '' }) : '', el('div', {}, el('span', {}, 'Дивимося'), el('h2', {}, x.title),
      el('div', { class: 'actions' }, x.url ? el('button', { class: 'main', onclick: () => go({ name: 'anime', a: x }) }, 'Відкрити') : null, el('button', { onclick: () => { prize.hidden = true; if (w.mode === 'out') back0(); paint(); } }, 'Закрити'))));
    prize.hidden = false;
    prize.querySelector('button').focus();
  }

  // ---- the list
  function rows() {
    const ch = Wheel.chances(alive(), w.points), busy = !!wheelSpin;
    const order = [...w.items].sort((a, b) => (a.out ? 1 : 0) - (b.out ? 1 : 0) || b.out - a.out); // who left last stands higher
    list.replaceChildren(...order.map((x) => el('div', { class: 'witem' + (x.out ? ' gone' : '') },
      el('i', { style: `background:${WHEEL_COLORS[x.c % WHEEL_COLORS.length]}` }),
      x.url ? withPeek(el('button', { class: 'wt', disabled: busy, onclick: () => go({ name: 'anime', a: x }) }, x.title), x) : el('span', { class: 'wt', title: x.title }, x.title),
      el('small', { title: x.out ? 'Вибуло' : 'Шанс перемогти' }, x.out ? 'вибуло' : percent(ch.get(x.id))),
      w.points ? el('input', { type: 'number', min: 1, max: 100000, value: x.points, disabled: busy, 'aria-label': `Очки: ${x.title}`,
        onchange: (e) => { x.points = Math.min(100000, Math.max(1, Math.round(Number(e.target.value)) || 1)); saveWheel(); now = null; rows(); paint(); } }) : null,
      el('button', { class: 'x', disabled: busy, title: 'Прибрати', 'aria-label': `Прибрати ${x.title}`, onclick: () => { wheelRemove(x.id); now = null; prize.hidden = true; rows(); controls(); paint(); } }, '×'))));
    if (!w.items.length) list.replaceChildren(el('p', { class: 'note' }, 'Поки порожньо. Знайди аніме вище, візьми весь список «Заплановано» або клацни правою кнопкою на будь-якому постері.'));
  }
  const percent = (x) => (x >= 0.0995 ? Math.round(x * 100) : (x * 100).toFixed(1).replace('.', ',')) + '%';

  function controls() {
    const busy = !!wheelSpin, n = alive().length, begun = w.items.some((x) => x.out);
    main.textContent = busy ? 'Зупинити' : w.mode === 'out' && begun && n > 1 ? 'Крутити далі' : 'Крутити';
    main.disabled = !busy && w.items.length < 2;
    const set = (o) => { Object.assign(w, o); saveWheel(); now = null; prize.hidden = true; rows(); controls(); paint(); };
    const mode = (m, t) => el('button', { 'aria-pressed': w.mode === m, disabled: busy, onclick: () => { w.items.forEach((x) => { x.out = 0; }); set({ mode: m }); } }, t);
    const planned = Object.values(S.list).filter((x) => x.status === WILL && !inWheel(x.id));
    opts.replaceChildren(
      el('div', { class: 'chips' }, mode('out', 'На вибування'), mode('once', 'Одразу результат')),
      el('p', { class: 'sub' }, w.mode === 'out' ? 'Хто випав, той вибуває. Останній переміг.' + (w.points ? ' Більше очок: менший сектор і менший шанс вилетіти.' : '') : 'Одне обертання, хто випав, той переміг.' + (w.points ? ' Більше очок: більший сектор.' : '')),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: w.points, disabled: busy, onchange: (e) => set({ points: e.target.checked }) }), 'З очками'),
      w.mode === 'out' ? el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: w.auto, disabled: busy, onchange: (e) => set({ auto: e.target.checked }) }), 'Крутити до переможця без зупинок') : '',
      el('label', { class: 'check' }, 'Обертання', el('select', { disabled: busy, onchange: (e) => set({ sec: Number(e.target.value) }) }, [3, 6, 10, 20].map((x) => el('option', { value: x, selected: x === w.sec }, `${x} с`)))),
      el('div', { class: 'chips' },
        planned.length ? el('button', { disabled: busy, onclick: () => { const k = wheelAdd(planned); toast(`Додано: ${k}`); now = null; rows(); controls(); paint(); } }, `Додати все із «Заплановано», ${planned.length}`) : null,
        Object.keys(F).map((name) => {
          const both = friendBoth(name).filter((x) => !inWheel(x.id));
          return both.length ? el('button', { disabled: busy, title: 'Те, що є в «Заплановано» і в тебе, і в друга', onclick: () => { toast(`Додано: ${wheelAdd(both)}`); now = null; rows(); controls(); paint(); } }, `Спільне з ${called(name)}, ${both.length}`) : null;
        }),
        begun ? el('button', { disabled: busy, onclick: () => { back0(); controls(); } }, 'Повернути всіх') : null,
        w.items.length ? el('button', { disabled: busy, onclick: () => { w.items = []; set({}); } }, 'Очистити') : null));
    rows();
  }

  // ---- adding
  let asked = 0, typing = null;
  const input = el('input', { type: 'text', placeholder: 'Назва аніме', 'aria-label': 'Додати аніме в колесо', spellcheck: 'false', autocomplete: 'off',
    oninput: () => { clearTimeout(typing); typing = setTimeout(look, 450); }, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); found.hidden = true; input.value = h.q = ''; } } });
  async function look() {
    clearTimeout(typing);
    const q = input.value.trim(), me = ++asked;
    h.q = q; // still there after a look at the page of an anime
    if (q.length < 2) { found.hidden = true; return; }
    const own = el('button', { type: 'button', class: 'add', onclick: () => put({ id: -Date.now(), title: q }) }, el('i', {}), el('span', {}, `Додати просто як текст: «${q}»`));
    found.hidden = false;
    found.replaceChildren(el('p', { class: 'sub' }, 'Шукаю…'), own);
    let items = [], bad = '';
    try { items = (await cached(`?${q}#1`, () => Source.search(q, 1))).slice(0, 30); } catch (e) { bad = fail(e) + '.'; }
    if (me !== asked || mine !== ticket) return;
    found.replaceChildren(...items.map((a) => withPeek(el('div', { class: 'fitem' },
      el('button', { type: 'button', class: 'add' + (inWheel(a.id) ? ' has' : ''), onclick: (e) => { put(a); e.currentTarget.classList.add('has'); } }, a.poster ? el('img', { src: a.poster, alt: '', loading: 'lazy' }) : el('i', {}), el('span', {}, a.title)),
      el('button', { type: 'button', class: 'link', onclick: () => { if (!wheelSpin) go({ name: 'anime', a }); } }, 'Сторінка')), a)),
      items.length ? '' : el('p', { class: 'sub' }, bad || 'На сайті не знайшлося.'), own);
  }
  function put(a) {
    if (wheelSpin) return;
    if (!wheelAdd([a])) { if (inWheel(a.id)) toast('Уже на колесі'); return; }
    if (a.id < 0) { input.value = h.q = ''; found.hidden = true; }
    prize.hidden = true; now = null;
    controls(); paint();
  }

  wheelSpin = null;
  view.append(heading('Колесо'), el('div', { class: 'wheel' },
    el('div', { class: 'wleft' }, el('div', { class: 'wbox' }, canvas, prize), under, main),
    el('div', { class: 'wright' }, opts, el('form', { class: 'wadd', onsubmit: (e) => { e.preventDefault(); look(); } }, input, found), list)));
  controls();
  paint();
  if (h.q) { input.value = h.q; look(); }
}
