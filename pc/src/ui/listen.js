// Finds the opening of an episode by its sound: the same music is heard in two episodes, wherever it begins in each.
// Pure arithmetic, no page needed: the same file runs in a worker and in the tests.
'use strict';
function listenCore() {
  const RATE = 11025, SIZE = 4096, HOP = 512, FPS = RATE / HOP; // a print every 46 ms, each hears 0.37 s
  const BANDS = 33, LOW = 300, HIGH = 2600;

  const cos = new Float32Array(SIZE / 2), sin = new Float32Array(SIZE / 2), win = new Float32Array(SIZE), rev = new Uint16Array(SIZE);
  for (let i = 0; i < SIZE / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / SIZE); sin[i] = Math.sin(2 * Math.PI * i / SIZE); }
  for (let i = 0; i < SIZE; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE); let r = 0; for (let b = 0; b < 12; b++) r |= ((i >> b) & 1) << (11 - b); rev[i] = r; }
  const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round(LOW * (HIGH / LOW) ** (i / BANDS) * SIZE / RATE));

  function fft(re, im) {
    for (let n = 2; n <= SIZE; n <<= 1) {
      const h = n >> 1, st = SIZE / n;
      for (let i = 0; i < SIZE; i += n) for (let j = 0, k = 0; j < h; j++, k += st) {
        const a = i + j, b = a + h, x = re[b] * cos[k] + im[b] * sin[k], y = im[b] * cos[k] - re[b] * sin[k];
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  }

  /** mono sound at RATE -> a 32-bit print per frame (is the energy between two neighbour bands growing); 0 = silence */
  function prints(pcm) {
    const n = Math.max(0, Math.floor((pcm.length - SIZE) / HOP) + 1), out = new Uint32Array(n);
    const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
    let was = new Float32Array(BANDS), now = new Float32Array(BANDS);
    for (let f = 0; f < n; f++) {
      const at = f * HOP;
      let loud = 0;
      for (let i = 0; i < SIZE; i++) { const v = pcm[at + i]; loud += v * v; re[rev[i]] = v * win[i]; }
      im.fill(0);
      fft(re, im);
      for (let b = 0; b < BANDS; b++) { let e = 0; for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k]; now[b] = e; }
      let p = 0;
      for (let b = 0; b < 32; b++) if (now[b] - now[b + 1] - (was[b] - was[b + 1]) > 0) p |= 1 << b;
      out[f] = f && loud / SIZE > 1e-7 ? p >>> 0 : 0;
      [was, now] = [now, was];
    }
    return out;
  }

  const bits = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };

  /** The long window above blurs the borders. The true ones: where "alike" (under 13 bits) outweighs "unlike" the most. */
  function edge(A, B, lag, from, to) {
    let best = 0, sum = 0, x = from, s = from, e = to;
    for (let i = from; i < to; i++) {
      const p = A[i], q = B[i + lag];
      sum += 13 - (p && q ? bits(p ^ q) : 13.5);
      if (sum <= 0) { sum = 0; x = i + 1; } else if (sum > best) { best = sum; s = x; e = i + 1; }
    }
    // a print hears a third of a second after its beginning
    return [s + 2, e + 5];
  }

  /**
   * The longest stretch heard in both. [{a, b, len, err}] in seconds (a: where in the first, b: in the second), the longest first.
   * Unrelated sounds differ in 16 bits of 32, the same music in 4 to 11 (other voices over it make it worse).
   */
  function common(A, B, { min = 20, near = 0 } = {}) {
    const W = Math.round(FPS * 3), LIMIT = 11.8 * W, found = [];
    for (let lag = -(A.length - W); lag < B.length - W; lag++) {
      const from = Math.max(0, -lag), to = Math.min(A.length, B.length - lag);
      if (to - from < min * FPS) continue;
      let sum = 0, start = -1, last = -1, total = 0, cnt = 0;
      const ring = new Uint8Array(W);
      const close = () => {
        if (start >= 0 && last - start >= min * FPS) {
          const [x, y] = edge(A, B, lag, start, last);
          if (y - x >= min * FPS) found.push({ a: x / FPS, b: (x + lag) / FPS, len: (y - x) / FPS, err: total / cnt });
        }
        start = -1; total = cnt = 0;
      };
      for (let i = from, n = 0; i < to; i++, n++) {
        const x = A[i], y = B[i + lag], d = x && y ? bits(x ^ y) : 16;
        const k = n % W;
        sum += d - ring[k]; ring[k] = d;
        if (n < W - 1) continue;
        if (sum < LIMIT) { if (start < 0) start = i - W + 1; last = i + 1; total += sum / W; cnt++; } else if (start >= 0 && i - last > FPS * 4) close();
      }
      close();
    }
    return found.sort((x, y) => y.len - x.len);
  }

  /** The opening among the common stretches: about a minute and a half long. What is a bit longer has the name of the episode behind it. */
  function pick(list) {
    const l = list.filter((x) => x.len >= 50 && x.len <= 150).sort((x, y) => Math.abs(x.len - 89) - Math.abs(y.len - 89))[0];
    return l ? { a: l.a, b: l.b, len: l.len > 90 && l.len <= 100 ? 90 : l.len } : null;
  }
  /** The place of an opening already known (its prints) in an episode, or null while less than nine tenths of it are heard. */
  function place(known, P) {
    const r = common(known, P, { min: known.length / FPS * 0.85 })[0];
    if (!r) return null;
    const from = r.b - r.a, len = known.length / FPS;
    return from > -2 && from + len <= P.length / FPS + 1 ? { from: Math.max(0, from), to: from + len } : null;
  }
  return { RATE, FPS, SIZE, HOP, prints, common, pick, place };
}
if (typeof module !== 'undefined') module.exports = listenCore();
