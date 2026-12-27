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
