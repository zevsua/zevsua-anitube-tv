// The opening is found by its sound: at different places of two episodes, with other talk around, louder or quieter, with noise.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/ui/listen.js');

let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
/** something like music: chords that change every quarter of a second or so */
function music(sec, s) {
  seed = s;
  const out = new Float32Array(sec * L.RATE);
  for (let i = 0; i < out.length;) {
    const n = Math.floor((0.15 + rnd() * 0.3) * L.RATE), f = Array.from({ length: 5 }, () => 250 + rnd() * 2400), a = f.map(() => rnd() * 0.15);
    for (let k = 0; k < n && i < out.length; k++, i++) for (let j = 0; j < 5; j++) out[i] += a[j] * Math.sin(2 * Math.PI * f[j] * k / L.RATE);
  }
  return out;
}
function episode(s, before, op, loud = 1) {
  const x = music(before, s), y = music(60, s + 500), out = new Float32Array(x.length + op.length + y.length);
  out.set(x); out.set(op.map((v) => v * loud), x.length); out.set(y, x.length + op.length);
  seed = s + 9;
  for (let i = 0; i < out.length; i++) out[i] += (rnd() - 0.5) * 0.02;
  return L.prints(out);
}

test('опенінг за звуком', () => {
  const op = music(89, 77), A = episode(11, 20, op), B = episode(22, 73.4, op, 0.6), C = episode(33, 0, op), none = episode(44, 60, music(89, 5));
  const r = L.pick(L.common(A, B, { min: 45 }));
  assert.ok(r && Math.abs(r.a - 20) < 1 && Math.abs(r.b - 73.4) < 1 && Math.abs(r.len - 89) < 1.5, JSON.stringify(r));
  assert.equal(L.pick(L.common(A, none, { min: 45 })), null);
  const known = A.slice(Math.round(r.a * L.FPS), Math.round((r.a + r.len) * L.FPS));
  const c = L.place(known, C);
  assert.ok(c && c.from < 1 && Math.abs(c.to - 89) < 1.5, JSON.stringify(c));
  assert.equal(L.place(known, none), null);
  // only a half of it has been heard so far: not yet
  assert.equal(L.place(known, B.slice(0, Math.round(110 * L.FPS))), null);
});
