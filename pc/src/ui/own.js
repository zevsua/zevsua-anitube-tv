// Our own player: a <video> with controls. It answers video() and command() just like the player of the site,
// so the rest of the program does not care which of the two is on the screen.
'use strict';

/** opt: {at, volume, quality, subs, rate, step, onChange(key, value), onMove(), onFail(), onRate(e)} */
function ownPlayer(stage, stream, opt) {
  const video = el('video', { crossorigin: 'anonymous', playsinline: true });
  const spinner = el('div', { class: 'spin', 'aria-hidden': 'true' });
  const time = el('span', { class: 'time' }, '0:00');
  const total = el('span', { class: 'time' }, '0:00');
  const bar = el('input', { type: 'range', class: 'seek', min: 0, max: 1000, value: 0, step: 'any', 'aria-label': 'Перемотка' });
  const op = el('i', { class: 'opbar', hidden: true, title: 'Опенінг' }); // where the opening is
  const hint = el('div', { class: 'hint', hidden: true }, el('span'));
  const vol = el('input', { type: 'range', class: 'vol', min: 0, max: 1, step: 0.01, 'aria-label': 'Гучність' });
  const volText = el('span', { class: 'volText' });
  const button = (icon, label, f, extra = {}) => el('button', { class: 'ico', title: label, 'aria-label': label, onclick: (e) => { f(e); e.currentTarget?.blur(); }, ...extra }, icon);
  const bPlay = button('', 'Пауза (пробіл)', () => toggle());
  const bMute = button('', 'Звук (M)', () => { video.muted = !video.muted; });
  const bRate = button('1×', 'Швидкість (< і >)', (e) => opt.onRate?.(e), { class: 'ico txt' });
  const bSubs = button('Субтитри', 'Субтитри', (e) => subsMenu(e), { class: 'ico txt', hidden: true });
  const bQual = button('Якість', 'Якість', (e) => qualityMenu(e), { class: 'ico txt', hidden: true });
  const bFull = button('', 'На весь екран (F)', () => api.fullscreen());
  const controls = el('div', { class: 'controls' },
    el('div', { class: 'line' }, time, el('div', { class: 'seekBox' }, op, bar, hint), total),
    el('div', { class: 'line' }, bPlay, bMute, vol, volText, el('span', { class: 'gap' }), bRate, bSubs, bQual, bFull));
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

  const clampRate = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.min(3, Math.max(0.25, n)) : 1; };
  let hls = null;
  let dead = false;
  let dragging = false;
  let loaded = false; // the video has started at least once
  let tries = 0;
  let retry = null;
  let idle = null;
  let volTimer = null;
  let resumeAfterReload = 0;
  let quality = opt.quality ?? 'max';
  const fail = () => { if (!dead) { destroy(); opt.onFail(); } };
  const dur = () => (Number.isFinite(video.duration) ? video.duration : 0);
  const safeSeek = (t) => {
    const d = dur();
    if (!(d > 0)) return;
    const max = d > 1 ? d - 1 : d;
    video.currentTime = Math.max(0, Math.min(t, max));
  };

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
    if (at > 0) video.addEventListener('loadedmetadata', () => { safeSeek(at); }, { once: true });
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
    retry = setTimeout(() => {
      if (dead) return;
      const target = last || opt.at || 0;
      if (direct) openFile(target);
      else if (hls.levels?.length) hls.startLoad(target > 0 ? target : -1);
      else { resumeAfterReload = target; hls.loadSource(stream.videos[0].url); }
    }, Math.min(5000, 1000 * tries));
  }
  let mediaErrors = 0;
  if (direct) {
    openFile(opt.at);
    video.addEventListener('error', () => { if (video.error?.code === 2) again(); else fail(); });
  } else {
    hls = new Hls({
      startPosition: opt.at > 0 ? opt.at : 0, maxBufferLength: 60, maxMaxBufferLength: 120, backBufferLength: 60, capLevelToPlayerSize: false,
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 12000, timeoutRetry: null, errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 } } }
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      applyQuality(true);
      showButtons();
      if (resumeAfterReload > 0) { const pos = resumeAfterReload; resumeAfterReload = 0; safeSeek(pos); }
      video.play().catch(() => {});
    });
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

  // ---- subtitles (multi-track, fetched via main process to avoid CORS)
  const subTracks = []; // [{label, el}]
  let subsActive = opt.subs === false ? -1 : -2; // -2 = default auto-pick
  const toVtt = (t) => (/^\uFEFF?WEBVTT/.test(t) ? t : 'WEBVTT\n\n' + t.replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2'));
  function applySubTrack(idx) {
    subsActive = idx;
    subTracks.forEach((tr, i) => { tr.trackEl.track.mode = i === idx ? 'showing' : 'hidden'; });
  }
  async function loadSubText(url) {
    if (typeof api.sub === 'function') {
      const viaMain = await api.sub(url);
      if (viaMain) return viaMain;
    }
    const r = await fetch(url);
    return r.ok ? r.text() : '';
  }
  (async () => {
    const list = Array.isArray(stream.subtitles) ? stream.subtitles : [];
    if (!list.length) return;
    const loadedSubs = await Promise.all(list.map(async (s, i) => {
      try {
        const raw = await loadSubText(s.url);
        if (!raw || dead) return null;
        const label = s.name || (list.length > 1 ? `Субтитри ${i + 1}` : 'Українські');
        const blobUrl = URL.createObjectURL(new Blob([toVtt(raw)], { type: 'text/vtt' }));
        return { label, blobUrl, lang: /укр|uk/i.test(label) ? 'uk' : '' };
      } catch (_) { return null; }
    }));
    if (dead) { loadedSubs.forEach((x) => x && URL.revokeObjectURL(x.blobUrl)); return; }
    const valid = loadedSubs.filter(Boolean);
    if (!valid.length) return;
    valid.forEach((s) => {
      const trackEl = el('track', { kind: 'subtitles', src: s.blobUrl, srclang: s.lang || 'uk', label: s.label });
      video.append(trackEl);
      subTracks.push({ label: s.label, trackEl });
    });
    if (subsActive === -1) applySubTrack(-1);
    else {
      let chosen = -1;
      if (typeof opt.subs === 'string') chosen = subTracks.findIndex((t) => t.label === opt.subs);
      if (chosen < 0) chosen = subTracks.findIndex((t) => /укр|uk/i.test(t.label));
      if (chosen < 0) chosen = 0;
      applySubTrack(chosen);
    }
    bSubs.hidden = false;
  })();
  function subsMenu(e) {
    const b = e.currentTarget.getBoundingClientRect();
    const items = [
      ...subTracks.map((t, i) => [(subsActive === i ? '✓ ' : '') + t.label, () => { applySubTrack(i); opt.onChange('subs', subTracks.length > 1 ? t.label : true); }]),
      [(subsActive === -1 ? '✓ ' : '') + 'Вимкнути', () => { applySubTrack(-1); opt.onChange('subs', false); }]
    ];
    openMenu(b.left, b.top, items, b);
  }

  // ---- quality
  function showButtons() { bQual.hidden = levels().length < 2; }
  function qualityMenu(e) {
    const b = e.currentTarget.getBoundingClientRect();
    const hs = [...new Set(levels().map((l) => l.h))].filter(Boolean);
    const items = [['max', 'Найкраща'], ...(direct ? [] : [['auto', 'Авто']]), ...hs.map((h) => [h, h + 'p'])];
    openMenu(b.left, b.top, items.map(([q, t]) => [(q === quality ? '✓ ' : '') + t, () => { quality = q; opt.onChange('quality', q); applyQuality(false); }]), b);
  }
  if (direct) showButtons();

  let hintAt = 0;
  /** the picture must not leave the screen at the ends of the bar */
  function placeHint() {
    const half = hint.offsetWidth / 2;
    hint.style.left = Math.min(bar.offsetWidth - half, Math.max(half, hintAt)) + 'px';
  }

  // ---- frames over the seek bar: a second small video in the worst quality, opened at the first need
  const preview = (() => {
    const EVERY = 10; // one frame for so many seconds
    const frames = new Map();
    let v = null, h = null, want = -1, busy = -1, wait = null, stuck = null;
    const show = (c) => { const old = hint.querySelector('canvas'); if (old === c) return; old?.remove(); if (c) hint.prepend(c); placeHint(); };
    function open() {
      v = document.createElement('video');
      v.crossOrigin = 'anonymous';
      v.muted = true;
      v.preload = 'auto';
      v.addEventListener('seeked', take);
      if (direct) { const all = levels(); v.src = stream.videos[all.length ? all[all.length - 1].i : 0].url; return; }
      h = new Hls({ startLevel: 0, autoStartLoad: false, maxBufferLength: 1, maxMaxBufferLength: 2, backBufferLength: 0 });
      h.on(Hls.Events.MANIFEST_PARSED, () => {
        h.loadLevel = h.levels.reduce((b, l, i) => (l.bitrate < h.levels[b].bitrate ? i : b), 0);
        next();
      });
      h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) close(); });
      h.loadSource(stream.videos[0].url);
      h.attachMedia(v);
    }
    function next() {
      if (!v || busy >= 0 || want < 0 || frames.has(want) || (h && !h.levels?.length)) return;
      busy = want;
      const t = Math.min(busy * EVERY, Math.max(0, dur() - 1)) + 0.1;
      h?.startLoad(t);
      const go = () => { if (v) v.currentTime = t; };
      if (v.readyState) go(); else v.addEventListener('loadedmetadata', go, { once: true });
      clearTimeout(stuck);
      stuck = setTimeout(() => { busy = -1; }, 6000);
    }
    function take() {
      if (busy < 0) return;
      const at = busy;
      const draw = () => {
        if (!v || !v.videoWidth || busy !== at) return;
        const c = document.createElement('canvas');
        c.width = 320;
        c.height = Math.round(320 * v.videoHeight / v.videoWidth);
        try { c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); } catch (_) { return; }
        frames.set(at, c);
        if (frames.size > 160) frames.delete(frames.keys().next().value);
        h?.stopLoad();
        busy = -1;
        if (at === want) show(c); else next();
      };
      if (v.readyState >= 2) draw(); else v.addEventListener('loadeddata', draw, { once: true });
    }
    function close() {
      clearTimeout(wait); clearTimeout(stuck);
      h?.destroy(); h = null;
      if (v) { v.removeAttribute('src'); v.load(); v = null; }
      busy = -1;
    }
    return {
      at(sec) {
        const n = Math.floor(sec / EVERY);
        if (n === want) return;
        want = n;
        show(frames.get(n) || null);
        clearTimeout(wait);
        // not for every pixel the mouse runs over
        if (!frames.has(n)) wait = setTimeout(() => { if (dead) return; if (!v) open(); next(); }, 120);
      },
      stop() { want = -1; clearTimeout(wait); },
      close
    };
  })();

  // ---- controls
  const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
  video.volume = opt.volume ?? 1;
  if (opt.rate && opt.rate !== 1) video.playbackRate = clampRate(opt.rate);
  const saveVolume = () => {
    clearTimeout(volTimer);
    volTimer = null;
    if (!video.muted) opt.onChange('volume', Math.round(video.volume * 1e5) / 1e5);
  };
  function draw() {
    const d = dur();
    if (!dragging) { bar.value = d ? video.currentTime / d * 1000 : 0; time.textContent = clock(video.currentTime); }
    total.textContent = clock(d);
    const b = video.buffered, t = video.currentTime;
    let end = 0;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 1) end = b.end(i);
    bar.style.setProperty('--p', (Number(bar.value) / 10) + '%');
    bar.style.setProperty('--b', (d ? Math.max(Number(bar.value) / 10, end / d * 100) : 0) + '%');
    const playLabel = video.paused ? 'Дивитися (пробіл)' : 'Пауза (пробіл)';
    setIcon(bPlay, video.paused ? 'play' : 'pause');
    bPlay.title = playLabel;
    bPlay.setAttribute('aria-label', playLabel);
    setIcon(bMute, video.muted || !video.volume ? 'mute' : 'sound');
    bRate.textContent = String(video.playbackRate).replace('.', ',') + '×';
    vol.value = video.muted ? 0 : Loud.at(video.volume);
    volText.textContent = Math.round(vol.value * 100) + '%';
    vol.style.setProperty('--p', vol.value * 100 + '%');
  }
  let last = 0;
  for (const n of ['timeupdate', 'progress', 'play', 'pause', 'durationchange', 'seeked', 'volumechange', 'ratechange']) video.addEventListener(n, draw);
  video.addEventListener('timeupdate', () => { if (video.currentTime > 0) last = video.currentTime; });
  video.addEventListener('volumechange', () => {
    if (video.muted) return;
    clearTimeout(volTimer);
    volTimer = setTimeout(saveVolume, 250);
  });
  video.addEventListener('playing', () => { loaded = true; tries = 0; spinner.hidden = true; wake(); });
  for (const n of ['waiting', 'seeking']) video.addEventListener(n, () => { spinner.hidden = false; });
  for (const n of ['canplay', 'seeked']) video.addEventListener(n, () => { spinner.hidden = true; });
  video.addEventListener('pause', () => wake());
  bar.addEventListener('input', () => { dragging = true; time.textContent = clock(bar.value / 1000 * dur()); bar.style.setProperty('--p', bar.value / 10 + '%'); });
  bar.addEventListener('change', () => { dragging = false; if (dur()) safeSeek(bar.value / 1000 * dur()); opt.onMove(); bar.blur(); });
  bar.addEventListener('mousemove', (e) => {
    const r = bar.getBoundingClientRect(), k = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    hint.hidden = !dur();
    hint.lastChild.textContent = clock(k * dur());
    hintAt = k * r.width;
    placeHint();
    if (dur()) preview.at(k * dur());
  });
  bar.addEventListener('mouseleave', () => { hint.hidden = true; preview.stop(); });
  vol.addEventListener('input', () => { video.muted = false; video.volume = Loud.volume(Number(vol.value)); });
  vol.addEventListener('change', () => { saveVolume(); vol.blur(); });

  // the wheel changes the volume
  box.addEventListener('wheel', (e) => {
    if (e.target.closest('.controls')) return;
    e.preventDefault();
    video.muted = false;
    video.volume = Loud.step(video.volume, e.deltaY < 0 ? 1 : -1);
    toast(Loud.text(video.volume));
    wake();
  }, { passive: false });

  // single click pauses; double click on left/right seeks, center toggles fullscreen
  let clicks = null;
  video.addEventListener('click', () => { if (clicks) return; clicks = setTimeout(() => { clicks = null; toggle(); }, 220); });
  video.addEventListener('dblclick', (e) => {
    clearTimeout(clicks);
    clicks = null;
    const r = video.getBoundingClientRect();
    const rel = (e.clientX - r.left) / Math.max(1, r.width);
    const stepSec = opt.step || 10;
    if (rel < 0.3 && dur() > 0) {
      safeSeek(video.currentTime - stepSec);
      opt.onMove();
      toast(`−${stepSec} с, ${clock(video.currentTime)}`);
    } else if (rel > 0.7 && dur() > 0) {
      safeSeek(video.currentTime + stepSec);
      opt.onMove();
      toast(`+${stepSec} с, ${clock(video.currentTime)}`);
    } else {
      api.fullscreen();
    }
  });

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
    clearTimeout(retry); clearTimeout(idle); clearTimeout(clicks); clearTimeout(volTimer);
    for (const t of video.querySelectorAll('track')) URL.revokeObjectURL(t.src);
    preview.close();
    hls?.destroy();
    video.removeAttribute('src');
    video.load();
  }

  return {
    destroy,
    /** shows the opening on the bar, in seconds */
    mark(a, b) {
      const d = dur();
      op.hidden = !(d > 0 && b > a);
      if (!op.hidden) { op.style.left = a / d * 100 + '%'; op.style.width = Math.min(100, (b - a) / d * 100) + '%'; }
    },
    video: async () => (dur() > 0 ? { pos: video.currentTime, dur: dur(), paused: video.paused, ended: video.ended, rate: video.playbackRate, h: video.videoHeight, w: video.videoWidth } : null),
    async command(name, x) {
      const d = dur();
      if (!d) return null;
      if (name === 'seekTo') safeSeek(x);
      else if (name === 'seekBy') safeSeek(video.currentTime + x);
      else if (name === 'toggle') toggle();
      else if (name === 'play') await video.play().catch(() => {});
      else if (name === 'pause') video.pause();
      else if (name === 'rate') video.playbackRate = clampRate(x);
      else if (name === 'volume') { video.muted = false; video.volume = Loud.step(video.volume, x); toast(Loud.text(video.volume)); }
      else if (name === 'mute') { video.muted = !video.muted; toast(video.muted ? 'Без звуку' : 'Звук увімкнено'); }
      else if (name === 'pip') { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await video.requestPictureInPicture().catch(() => {}); }
      wake();
      return this.video();
    }
  };
}
