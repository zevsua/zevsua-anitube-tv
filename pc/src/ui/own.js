// Our own player: a <video> with controls. It answers video() and command() just like the player of the site,
// so the rest of the program does not care which of the two is on the screen.
'use strict';

/** opt: {at, volume, quality, subs, onChange(key, value), onMove(), onFail()} */
function ownPlayer(stage, stream, opt) {
  const video = el('video', { crossorigin: 'anonymous', playsinline: true });
  const spinner = el('div', { class: 'spin', 'aria-hidden': 'true' });
  const time = el('span', { class: 'time' }, '0:00');
  const total = el('span', { class: 'time' }, '0:00');
  const bar = el('input', { type: 'range', class: 'seek', min: 0, max: 1000, value: 0, step: 'any', 'aria-label': 'Перемотка' });
  const hint = el('div', { class: 'hint', hidden: true });
  const vol = el('input', { type: 'range', class: 'vol', min: 0, max: 1, step: 0.05, 'aria-label': 'Гучність' });
  const button = (icon, label, f, extra = {}) => el('button', { class: 'ico', title: label, 'aria-label': label, onclick: (e) => { f(e); e.currentTarget?.blur(); }, ...extra }, icon);
  const bPlay = button('', 'Пауза (пробіл)', () => toggle());
  const bMute = button('', 'Звук (M)', () => { video.muted = !video.muted; });
  const bSubs = button('Субтитри', 'Субтитри', (e) => subsMenu(e), { class: 'ico txt', hidden: true });
  const bQual = button('Якість', 'Якість', (e) => qualityMenu(e), { class: 'ico txt', hidden: true });
  const bFull = button('', 'На весь екран (F)', () => api.fullscreen());
  const controls = el('div', { class: 'controls' },
    el('div', { class: 'line' }, time, el('div', { class: 'seekBox' }, bar, hint), total),
    el('div', { class: 'line' }, bPlay, bMute, vol, el('span', { class: 'gap' }), bSubs, bQual, bFull));
  const box = el('div', { class: 'own' }, video, spinner, controls);
  stage.replaceChildren(box);

  // icons are drawn, not written: glyphs look different on every Windows
  const ICON = {
    play: 'M7 4v16l13-8z', pause: 'M6 4h4v16H6zM14 4h4v16h-4z', full: 'M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z',
    sound: 'M3 9v6h4l6 5V4L7 9zM16 8a5 5 0 0 1 0 8zM16 4a9 9 0 0 1 0 16v-2a7 7 0 0 0 0-12z', mute: 'M3 9v6h4l6 5V4L7 9zM15.500 9l1.400-1.400L19 9.700l2.100-2.100L22.500 9l-2.100 2.100 2.100 2.100-1.400 1.400L19 12.500l-2.100 2.100-1.400-1.400 2.100-2.100z'
  };
  const setIcon = (b, name) => {
    if (b.dataset.icon === name) return;
    b.dataset.icon = name;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICON[name]);
    svg.append(p); b.replaceChildren(svg);
  };
  setIcon(bFull, 'full');

  let hls = null;
  let dead = false;
  let dragging = false;
  let loaded = false; // the video has started at least once
  let tries = 0;
  let retry = null;
  let idle = null;
  let quality = opt.quality ?? 'max';
  const fail = () => { if (!dead) { destroy(); opt.onFail(); } };
  const dur = () => (Number.isFinite(video.duration) ? video.duration : 0);

  // ---- loading
  const direct = stream.videos.length > 1 || !/\.m3u8(\?|$)/i.test(stream.videos[0].url);
  const lines = (s) => Number((/\d{3,4}/.exec(s) || [])[0]) || 0;
  /** [{h, i}], the best first */
  function levels() {
    const all = direct ? stream.videos.map((v, i) => ({ h: lines(v.name), i }))
      : (hls?.levels || []).map((l, i) => ({ h: Math.max(l.height || 0, Math.round((l.width || 0) * 9 / 16)), i, b: l.bitrate }));
    return all.sort((a, b) => b.h - a.h || (b.b || 0) - (a.b || 0));
  }
  function wanted() {
    const all = levels();
    if (quality === 'max' || quality === 'auto' || !all.length) return all[0];
    return all.find((l) => l.h <= quality) || all[all.length - 1];
  }
  function openFile(at) {
    const l = wanted();
    video.src = stream.videos[l ? l.i : 0].url;
    if (at > 0) video.addEventListener('loadedmetadata', () => { video.currentTime = at; }, { once: true });
    video.play().catch(() => {});
  }
  function applyQuality(first) {
    if (direct) { if (!first) { const p = video.currentTime; openFile(p); } return; }
    if (quality === 'auto') { hls.nextLevel = -1; return; }
    const l = wanted();
    if (!l) return;
    if (first) hls.startLevel = l.i;
    hls.nextLevel = l.i;
  }
  const say = () => toast('Зв\'язок пропав, пробую ще раз…');
  /** the connection broke: keep the place and try again for about a minute */
  function again() {
    if (dead) return;
    if (!loaded && tries >= 1) return fail(); // never played: do not make the viewer wait, there is another player
    if (tries >= 12) return fail();
    tries++;
    if (loaded) say();
    clearTimeout(retry);
    retry = setTimeout(() => { if (dead) return; if (direct) openFile(last || opt.at); else if (hls.levels?.length) hls.startLoad(); else hls.loadSource(stream.videos[0].url); }, Math.min(5000, 1000 * tries));
  }
  let mediaErrors = 0;
  if (direct) {
    openFile(opt.at);
    video.addEventListener('error', () => { if (video.error?.code === 2) again(); else fail(); });
  } else {
    hls = new Hls({ startPosition: opt.at > 0 ? opt.at : 0, maxBufferLength: 60, maxMaxBufferLength: 120, backBufferLength: 60, capLevelToPlayerSize: false,
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 12000, timeoutRetry: null, errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 } } } });
    hls.on(Hls.Events.MANIFEST_PARSED, () => { applyQuality(true); showButtons(); video.play().catch(() => {}); });
    hls.on(Hls.Events.ERROR, (_e, d) => {
      if (!d.fatal) {
        // the library tries again by itself; say so if the picture has already stopped
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR && loaded && video.readyState < 3) say();
        return;
      }
      if (d.type === Hls.ErrorTypes.NETWORK_ERROR) again();
      else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaErrors++ < 3) hls.recoverMediaError();
      else fail();
    });
    hls.loadSource(stream.videos[0].url);
    hls.attachMedia(video);
  }

  // ---- subtitles
  let subsOn = opt.subs !== false;
  const track = () => video.textTracks[0];
  (async () => {
    const s = stream.subtitles.find((x) => /укр|uk/i.test(x.name)) || stream.subtitles[0];
    if (!s) return;
    try {
      let t = await (await fetch(s.url)).text();
      if (dead) return;
      if (!/^\uFEFF?WEBVTT/.test(t)) t = 'WEBVTT\n\n' + t.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2');
      const url = URL.createObjectURL(new Blob([t], { type: 'text/vtt' }));
      video.append(el('track', { kind: 'subtitles', src: url, srclang: 'uk', label: 'Українські' }));
      track().mode = subsOn ? 'showing' : 'hidden';
      bSubs.hidden = false;
    } catch (_) { /* the episode is fine without them */ }
  })();
  function subsMenu(e) {
    const b = e.currentTarget.getBoundingClientRect();
    const set = (on) => () => { subsOn = on; track().mode = on ? 'showing' : 'hidden'; opt.onChange('subs', on); };
    openMenu(b.left, b.top - 90, [[(subsOn ? '✓ ' : '') + 'Показувати', set(true)], [(subsOn ? '' : '✓ ') + 'Сховати', set(false)]]);
  }

  // ---- quality
  function showButtons() { bQual.hidden = levels().length < 2; }
  function qualityMenu(e) {
    const b = e.currentTarget.getBoundingClientRect();
    const hs = [...new Set(levels().map((l) => l.h))].filter(Boolean);
    const items = [['max', 'Найкраща'], ...(direct ? [] : [['auto', 'Авто']]), ...hs.map((h) => [h, h + 'p'])];
    openMenu(b.left - 60, b.top - 24 - items.length * 38, items.map(([q, t]) => [(q === quality ? '✓ ' : '') + t, () => { quality = q; opt.onChange('quality', q); applyQuality(false); }]));
  }
  if (direct) showButtons();

  // ---- controls
  const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
  video.volume = opt.volume ?? 1;
  function draw() {
    const d = dur();
    if (!dragging) { bar.value = d ? video.currentTime / d * 1000 : 0; time.textContent = clock(video.currentTime); }
    total.textContent = clock(d);
    const b = video.buffered, t = video.currentTime;
    let end = 0;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 1) end = b.end(i);
    bar.style.setProperty('--p', (Number(bar.value) / 10) + '%');
    bar.style.setProperty('--b', (d ? Math.max(Number(bar.value) / 10, end / d * 100) : 0) + '%');
    setIcon(bPlay, video.paused ? 'play' : 'pause');
    setIcon(bMute, video.muted || !video.volume ? 'mute' : 'sound');
    vol.value = video.muted ? 0 : video.volume;
    vol.style.setProperty('--p', vol.value * 100 + '%');
  }
  let last = 0;
  for (const n of ['timeupdate', 'progress', 'play', 'pause', 'durationchange', 'seeked', 'volumechange']) video.addEventListener(n, draw);
  video.addEventListener('timeupdate', () => { if (video.currentTime > 0) last = video.currentTime; });
  video.addEventListener('volumechange', () => { if (!video.muted) opt.onChange('volume', Math.round(video.volume * 100) / 100); });
  video.addEventListener('playing', () => { loaded = true; tries = 0; spinner.hidden = true; wake(); });
  for (const n of ['waiting', 'seeking']) video.addEventListener(n, () => { spinner.hidden = false; });
  for (const n of ['canplay', 'seeked']) video.addEventListener(n, () => { spinner.hidden = true; });
  video.addEventListener('pause', () => wake());
  bar.addEventListener('input', () => { dragging = true; time.textContent = clock(bar.value / 1000 * dur()); bar.style.setProperty('--p', bar.value / 10 + '%'); });
  bar.addEventListener('change', () => { dragging = false; if (dur()) video.currentTime = Math.min(bar.value / 1000 * dur(), dur() - 1); opt.onMove(); bar.blur(); });
  bar.addEventListener('mousemove', (e) => {
    const r = bar.getBoundingClientRect(), k = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    hint.hidden = !dur();
    hint.textContent = clock(k * dur());
    hint.style.left = k * 100 + '%';
  });
  bar.addEventListener('mouseleave', () => { hint.hidden = true; });
  vol.addEventListener('input', () => { video.muted = false; video.volume = Number(vol.value); });
  vol.addEventListener('change', () => vol.blur());
  // a click pauses; two quick clicks open the full screen and leave the pause alone
  let clicks = null;
  video.addEventListener('click', () => { if (clicks) return; clicks = setTimeout(() => { clicks = null; toggle(); }, 220); });
  video.addEventListener('dblclick', () => { clearTimeout(clicks); clicks = null; api.fullscreen(); });
  function wake() {
    box.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => { if (!video.paused && !dragging && $('#menu').hidden) box.classList.add('idle'); }, 2800);
  }
  box.addEventListener('mousemove', () => { wake(); if (document.body.classList.contains('fs')) peek(); });
  draw();
  wake();

  function destroy() {
    if (dead) return;
    dead = true;
    clearTimeout(retry); clearTimeout(idle); clearTimeout(clicks);
    for (const t of video.querySelectorAll('track')) URL.revokeObjectURL(t.src);
    hls?.destroy();
    video.removeAttribute('src');
    video.load();
  }

  return {
    destroy,
    video: async () => (dur() > 0 ? { pos: video.currentTime, dur: dur(), paused: video.paused, ended: video.ended, rate: video.playbackRate, h: video.videoHeight, w: video.videoWidth } : null),
    async command(name, x) {
      const d = dur();
      if (!d) return null;
      const seek = (t) => { video.currentTime = Math.min(Math.max(0, t), d - 1); };
      if (name === 'seekTo') seek(x);
      else if (name === 'seekBy') seek(video.currentTime + x);
      else if (name === 'toggle') toggle();
      else if (name === 'play') await video.play().catch(() => {});
      else if (name === 'pause') video.pause();
      else if (name === 'rate') video.playbackRate = x;
      else if (name === 'volume') { video.muted = false; video.volume = Math.min(1, Math.max(0, video.volume + x)); toast(`Гучність ${Math.round(video.volume * 100)}%`); }
      else if (name === 'mute') { video.muted = !video.muted; toast(video.muted ? 'Без звуку' : 'Звук увімкнено'); }
      else if (name === 'pip') { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await video.requestPictureInPicture().catch(() => {}); }
      wake();
      return this.video();
    }
  };
}
