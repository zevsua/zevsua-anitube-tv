const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { Store, hash, discover, normalize } = require('../src/store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-'));
const PORT = 18377;
const run = async (data) => {
  const p = spawn(process.execPath, [path.join(__dirname, '../../server/server.js')], { env: { ...process.env, PORT, DATA: data } });
  await new Promise((r) => p.stdout.once('data', r));
  return p;
};
// Windows has no soft kill: give the server time to write its file
const stop = async (p) => {
  if (process.platform === 'win32') await new Promise((r) => setTimeout(r, 1800));
  await new Promise((r) => { p.once('exit', r); p.kill('SIGTERM'); });
};
const a = (id) => ({ id, title: 'Аніме ' + id, url: `https://anitube.in.ua/${id}-x.html`, poster: '' });

test('назва серії збігається з проектором', () => {
  assert.equal(hash('https://ashdi.vip/vod/123'), String([...'https://ashdi.vip/vod/123'].reduce((h, c) => (BigInt.asIntN(32, h * 31n + BigInt(c.charCodeAt(0)))), 0n)));
  assert.equal(normalize('192.168.0.130'), 'http://192.168.0.130:8377');
  assert.equal(normalize('http://srv:99/'), 'http://srv:99');
});

test('два пристрої', async () => {
  const data = path.join(dir, 'srv.json');
  let srv = await run(data);
  const pc = new Store(path.join(dir, 'pc.json')), tv = new Store(path.join(dir, 'tv.json'));
  tv.setProgress('http://v/1', 60000, 1400000); tv.setList(a(1), 2); tv.setList(a(2), 4); tv.addHistory(a(1), '1 серія', 'http://v/1');
  const url = 'http://127.0.0.1:' + PORT;
  tv.connect(url); assert.equal(await tv.sync(), true);
  pc.connect(url); assert.equal(await pc.sync(), true);
  assert.equal(pc.data.progress[hash('http://v/1')].pos, 60000);
  assert.equal(pc.data.list[2].status, 4); assert.equal(pc.view().history[0].episode, '1 серія');
  // later change wins, whoever syncs first
  tv.setProgress('http://v/1', 100000, 1400000, Date.now() - 5000); pc.setProgress('http://v/1', 200000, 1400000);
  await pc.sync(); await tv.sync(); await pc.sync();
  assert.equal(tv.data.progress[hash('http://v/1')].pos, 200000); assert.equal(pc.data.progress[hash('http://v/1')].pos, 200000);
  // removing travels too
  pc.setList(a(1), 0); pc.removeHistory(a(1).url); await pc.sync(); await tv.sync();
  assert.equal(tv.data.list[1], undefined); assert.equal(tv.view().history.length, 0);
  // offline: kept and sent later
  await stop(srv);
  tv.setList(a(3), 2); assert.equal(await tv.sync(), false); assert.match(tv.view().sync.error, /не відповідає/); assert.equal(tv.view().sync.waiting, 1);
  srv = await run(data); assert.equal(await tv.sync(), true); await pc.sync(); assert.equal(pc.data.list[3].status, 2);
  // survives restart of the program
  pc.saveNow(); const again = new Store(path.join(dir, 'pc.json')); assert.equal(again.data.list[3].status, 2); assert.equal(again.data.sync.rev, pc.data.sync.rev);
  // server data lost: devices refill it
  await stop(srv); fs.rmSync(data, { force: true }); srv = await run(data);
  await pc.sync(); const fresh = new Store(path.join(dir, 'n.json')); fresh.connect(url); await fresh.sync();
  assert.equal(fresh.data.list[2].status, 4); assert.equal(fresh.data.progress[hash('http://v/1')].pos, 200000);
  // wrong clock on a device must not beat newer changes for ever
  const w = JSON.stringify({ now: Date.now() + 9e9, since: 0, items: [{ k: 's:7', t: Date.now() + 9e9, v: { src: 'x' } }] });
  await fetch(url + '/sync', { method: 'POST', headers: { 'X-Anitube-Sync': '1' }, body: w });
  await new Promise((r) => setTimeout(r, 20)); pc.setSource(7, '0_1'); await pc.sync(); await fresh.sync(); assert.equal(fresh.data.source[7].src, '0_1');
  // junk and foreign pages
  assert.equal((await fetch(url + '/sync', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await fetch(url + '/sync', { method: 'POST', headers: { 'X-Anitube-Sync': '1' }, body: '{' })).status, 400);
  await fetch(url + '/sync', { method: 'POST', headers: { 'X-Anitube-Sync': '1' }, body: JSON.stringify({ items: [{ k: '__proto__', v: {} }, { k: 'p:1', v: null }, null] }) });
  assert.match(await discover(PORT, 1500), new RegExp(':' + PORT + '$'));
  await stop(srv);
});

test('адреса відео на сторінці плеєра', () => {
  const { parse, HOSTS, MEDIA } = require('../src/streams');
  const page = (s) => `<script>var ashdi_ad_plan = {"preroll_1":[]}; player = new Playerjs({id:"videoplayer1", ${s}, preroll:"id:vast"});</script>`;
  assert.deepEqual(parse(page('file:"https://ashdi.vip/a/index.m3u8", subtitle:""')), { videos: [{ name: '', url: 'https://ashdi.vip/a/index.m3u8' }], subtitles: [] });
  assert.deepEqual(parse(page('"file":"[720p]https:\\/\\/x.y\\/7.mp4,[1080p]https://x.y/10.mp4 or https://z/10.mp4",subtitle:"[Укр]https://x.y/s.vtt"')),
    { videos: [{ name: '720p', url: 'https://x.y/7.mp4' }, { name: '1080p', url: 'https://x.y/10.mp4' }], subtitles: [{ name: 'Укр', url: 'https://x.y/s.vtt' }] });
  assert.equal(parse('<html>Not found</html>'), null);
  assert.equal(parse(page('file:"javascript:alert(1)"')), null);
  assert.ok(HOSTS.test('ashdi.vip') && !HOSTS.test('ashdi.vip.evil.com') && !HOSTS.test('notashdi.vip'));
  assert.ok(MEDIA.test('jk39.ashdi.vip') && !MEDIA.test('notashdi.vip') && !MEDIA.test('ashdi.vip.evil.com'));
});

test('відновлення копії однакове на всіх пристроях', async () => {
  const srv = await run(path.join(dir, 'bak.json'));
  const url = 'http://127.0.0.1:' + PORT, now = Date.now();
  const pc = new Store(path.join(dir, 'bpc.json')), tv = new Store(path.join(dir, 'btv.json'));
  pc.connect(url); tv.connect(url);
  pc.setList(a(7), 2, now - 9e6); pc.addHistory(a(7), '1 серія', 'u', now - 9e6); await pc.sync(); await tv.sync();
  const copy = JSON.parse(JSON.stringify(pc.exportSnapshot()));
  pc.setList(a(7), 0, now - 5e6); pc.removeHistory(a(7).url, now - 5e6); await pc.sync(); await tv.sync();
  assert.equal(tv.data.list[7], undefined);
  assert.deepEqual(pc.importSnapshot(copy), { progress: 0, history: 1, list: 1, source: 0 });
  await pc.sync(); await tv.sync();
  assert.equal(tv.data.list[7].status, 2); assert.equal(tv.data.list[7].added, now - 9e6); assert.equal(tv.view().history.length, 1);
  const n = pc.importSnapshot({ list: { 9: { id: 9, title: 'x', url: 'javascript:1', status: 2 }, 8: { ...a(8), status: 'z' }, 6: { ...a(5), status: 2 } }, history: { 'http://evil/1': { url: 'http://evil/1', title: 'x' } } });
  assert.deepEqual(n, { progress: 0, history: 0, list: 0, source: 0 });
  // openings travel too, old servers do not lose them
  pc.setOpening(7, { a: 90, b: 180 }); await pc.sync(); await tv.sync(); assert.deepEqual([tv.data.opening[7].a, tv.data.opening[7].b, tv.data.opening[7].auto], [90, 180, true]);
  tv.setOpening(7, null); await tv.sync(); await pc.sync(); assert.equal(pc.data.opening[7], undefined);
  const real = pc.fetch; pc.fetch = async (...x) => { const r = await real(...x); const b = await r.json(); delete b.v; return { ok: true, json: async () => b }; };
  pc.setOpening(8, { a: 1, b: 90 }); await pc.sync(); assert.equal(pc.view().sync.old, true); assert.ok(pc.data.sync.pending['o:8']);
  assert.match((await pc.cast({})).error, /Онови сервер/); pc.fetch = real; await pc.sync(); assert.equal(pc.data.sync.pending['o:8'], undefined);
  await stop(srv);
});

test('команда на проектор', async () => {
  const srv = await run(path.join(dir, 'cast.json'));
  const url = 'http://127.0.0.1:' + PORT, H = { method: 'POST', headers: { 'X-Anitube-Sync': '1' }, body: '{}' };
  const pc = new Store(path.join(dir, 'cpc.json')); pc.connect(url);
  const w = fetch(url + '/wait', H).then((r) => r.json()); await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await pc.cast({ x: 1 }), { ok: true }); assert.deepEqual((await w).cmd, { x: 1 });
  // the projector asks again a moment later
  const c = pc.cast({ x: 2 }); await new Promise((r) => setTimeout(r, 400)); assert.deepEqual((await (await fetch(url + '/wait', H)).json()).cmd, { x: 2 }); assert.deepEqual(await c, { ok: true });
  // nobody there
  const t = Date.now(); assert.deepEqual(await pc.cast({ x: 3 }), { ok: false }); assert.ok(Date.now() - t < 7000);
  // a projector that went away does not swallow the command
  const ac = new AbortController(); fetch(url + '/wait', { ...H, signal: ac.signal }).catch(() => {}); await new Promise((r) => setTimeout(r, 100)); ac.abort(); await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await pc.cast({ x: 4 }), { ok: false });
  await stop(srv);
});

test('списки акаунта', () => {
  const s = new Store(path.join(dir, 'acc.json')), now = Date.now(), r = (id, status) => ({ ...a(id), status });
  s.setList(a(1), 2, now - 5000); s.setList(a(3), 2, now - 5000); s.setList(a(5), 4, now - 5000);
  assert.deepEqual(s.sitePending(), []); // no account: nothing for the site
  s.siteLogin('Zevs');
  // 1: only here -> send; 3: seen on the site already -> take; 5: seen here, planned there -> send; 2: only there -> take without a date
  assert.deepEqual(s.siteMerge([r(2, 2), r(3, 4), r(5, 2)]).map((x) => [x.id, x.status]), [[1, 2], [5, 4]]);
  assert.equal(s.data.list[3].status, 4); assert.equal(s.data.list[2].added, 0); assert.equal(s.data.list[5].status, 4);
  s.siteSent(1, 2); s.siteSent(5, 4); assert.equal(s.view().site.waiting, 0);
  // removed here -> the site is told once
  s.setList(a(2), 0); assert.deepEqual(s.siteMerge([r(1, 2), r(2, 2), r(3, 4), r(5, 4)]).map((x) => [x.id, x.status]), [[2, 0]]); assert.equal(s.data.list[2], undefined); s.siteSent(2, 0);
  // later additions on the site have a date, an empty answer removes nothing
  s.siteMerge([r(6, 3)]); assert.ok(s.data.list[6].added > 0); s.siteMerge([]); assert.equal(Object.keys(s.data.list).length, 4);
  // the projector changes something -> goes to the site as well
  s.apply({ k: 'l:1', t: now, v: { ...a(1), status: 3, added: now } }); assert.deepEqual(s.sitePending().map((x) => [x.id, x.status]), [[1, 3]]);
  s.siteLogout(); s.setList(a(9), 2); assert.deepEqual(s.sitePending(), []);
});

test('статистика', () => {
  const Stats = require('../src/ui/stats'), now = new Date(2026, 11, 29, 20).getTime(), d = 864e5, e = (t, pos = 1400000, x = {}) => ({ pos, dur: 1440000, t, ...x });
  const s = Stats.make({ 1: e(now - 1000), 2: e(now - 6 * d), 3: e(now - 20 * d), 4: e(now - 200 * d), 5: e(now - 1000, 600000), 6: e(now, 1440000, { m: 1 }), 7: e(5), 8: e(now, 10000) }, now);
  assert.deepEqual([s.week.episodes, s.month.episodes, s.year.episodes, s.all.episodes], [2, 3, 4, 4]);
  assert.equal(s.week.ms, 2 * 1440000 + 600000); assert.equal(s.days.length, 30); assert.equal(s.days[29].episodes, 1); assert.equal(s.days[23].episodes, 1);
  assert.equal(s.months[11].episodes, 3); assert.equal(s.months.reduce((q, m) => q + m.episodes, 0), 4);
});

test('нові серії', () => {
  const s = new Store(path.join(dir, 'fresh.json')), now = Date.now(), H = 3600e3, e = (n, x = 'u') => Array.from({ length: n }, (_, i) => ({ s: String(i + 1), h: [x + i] }));
  s.setList(a(1), 3); s.setList(a(2), 3); s.setList(a(3), 2);
  assert.deepEqual(s.freshDue(now), [1, 2]); // only what is being watched
  assert.deepEqual(s.freshCheck(1, 'A', e(5), now), []); // the first look is not news
  assert.deepEqual(s.freshDue(now + 60e3), [2]);
  assert.deepEqual(s.freshCheck(1, 'A', e(7), now + H).map((x) => x.s), ['6', '7']);
  assert.deepEqual(s.freshCheck(1, 'A', e(7), now + 2 * H), []); // told once
  assert.deepEqual(s.freshCheck(1, 'A', e(4), now + 3 * H), []); assert.deepEqual(s.freshCheck(1, 'A', e(7), now + 4 * H), []); // the site was half-loaded
  assert.equal(s.view().fresh[1].eps.length, 2);
  assert.deepEqual(s.freshDue(now + 5 * H), [1, 2]); assert.deepEqual(s.freshDue(now + 40 * 24 * H, false).includes(1), true);
  s.freshCheck(1, 'A', e(7), now + 40 * 24 * H); assert.ok(!s.freshDue(now + 40 * 24 * H + 2 * H).includes(1)); assert.ok(s.freshDue(now + 40 * 24 * H + 13 * H).includes(1)); // long silent: rarely
  assert.deepEqual(s.freshCheck(1, 'B', e(3, 'w'), now + 6 * H), []); assert.equal(s.view().fresh[1].eps.length, 0); // another dub
  // a gap is filled later; the same episode in one more player is not news
  s.freshCheck(2, 'A', [e(5)[0], e(5)[4]], now); assert.deepEqual(s.freshCheck(2, 'A', [e(5)[0], e(5)[2], e(5)[4]], now + H).map((x) => x.s), ['3']);
  assert.deepEqual(s.freshCheck(2, 'A', [e(5)[0], { s: '3', h: ['u2', 'moon3'] }, e(5)[4]], now + 2 * H), []); assert.deepEqual(s.data.fresh[2].eps, [{ s: '3', h: ['u2', 'moon3'] }]);
  s.setList(a(1), 4); s.freshDue(now); assert.equal(s.data.fresh[1], undefined);
});

test('колесо', () => {
  const W = require('../src/ui/wheel'), items = [{ id: 1, points: 1 }, { id: 2, points: 3 }, { id: 3, points: 6 }];
  const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ${b}`);
  W.sectors(items, true, false).forEach((s, i) => near(s.part, [0.1, 0.3, 0.6][i]));
  W.sectors(items, false, false).forEach((s) => near(s.part, 1 / 3));
  for (const pts of [true, false]) near(W.sectors(items, pts, true).reduce((s, x) => s + x.part, 0), 1);
  assert.deepEqual([0, 0.0999, 0.1001, 0.3999, 0.41, 0.99999].map((x) => W.pick(W.sectors(items, true, false), x).x.id), [1, 1, 2, 2, 3, 3]);
  // played to the end many times: the chance to survive is the one that is shown
  const wins = { 1: 0, 2: 0, 3: 0 }, N = 200000;
  for (let i = 0; i < N; i++) { let left = items; while (left.length > 1) { const x = W.pick(W.sectors(left, true, true), W.random()).x; left = left.filter((y) => y !== x); } wins[left[0].id]++; }
  for (const x of items) near(wins[x.id] / N, W.chances(items, true).get(x.id), 0.006);
});

test('гучність', () => {
  const { Loud } = require('../src/ui/hash'), pct = (v) => Math.round(Loud.at(v) * 100);
  let v = 1; const down = []; for (let i = 0; i < 40 && v > 0; i++) down.push(pct(v = Loud.step(v, -1)));
  assert.deepEqual(down.slice(0, 3), [95, 90, 85]); assert.deepEqual(down.slice(-12), [15, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]); assert.equal(v, 0);
  assert.deepEqual([0, 0.01, 0.09, 0.1, 0.12, 0.98].map((p) => pct(Loud.step(Loud.volume(p), 1))), [1, 2, 10, 15, 17, 100]);
  assert.ok(Loud.volume(0.05) < 0.003); // quiet is really quiet
});
