'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Polite = require('../src/polite.js');

function world(opt) {
  const w = { t: 1e12, asked: [], status: 200 };
  w.p = new Polite({ ...opt, now: () => w.t, wait: async (ms) => { w.t += ms; } });
  w.go = (path) => w.p.run(path, async () => { w.asked.push(w.t); return { status: w.status }; });
  return w;
}

test('після відмови сайту програма мовчить, щоразу довше', async () => {
  const w = world();
  w.status = 403;
  await w.go('/a');
  await assert.rejects(w.go('/b'), /не пускає/); // the second in a row
  await assert.rejects(w.go('/c'), /не пускає/);
  assert.equal(w.asked.length, 2);
  w.t += 31 * 60e3;
  await assert.rejects(w.go('/c'), /не пускає/); // one try, refused again
  await assert.rejects(w.go('/d'), /не пускає/);
  w.t += 31 * 60e3;
  await assert.rejects(w.go('/d'), /не пускає/); // an hour now
  w.p.again();
  w.status = 200;
  await w.go('/d');
  await w.go('/e');
  assert.equal(w.asked.length, 5);
});

test('одна закрита сторінка не зупиняє програму', async () => {
  const w = world();
  w.status = 403; await w.go('/a');
  w.status = 200; await w.go('/b');
  w.status = 403; await w.go('/a');
  w.status = 404; await w.go('/x');
  w.status = 200; await w.go('/b');
  assert.equal(w.asked.length, 5);
});

test('списки читаються по одному з паузами, а разом не більше межі за хвилину', async () => {
  const w = world({ gap: 1000, most: 20 });
  await Promise.all(Array.from({ length: 5 }, (_, i) => w.go(`/mylists/kira/seen/page/${i + 1}/`)));
  for (let i = 1; i < 5; i++) assert.ok(w.asked[i] - w.asked[i - 1] >= 1000);
  const from = w.t;
  for (let i = 0; i < 40; i++) await w.go('/anime/page/' + i + '/');
  assert.ok(w.t - from >= 60e3);
});
