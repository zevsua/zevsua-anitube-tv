// Runs on Windows in GitHub Actions: the installed program must update itself with its own button.
// node test/update.js <folder with the newer build> <newer version> [where it is installed]
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), { spawn, execFileSync } = require('child_process');
const [dir, version, place] = process.argv.slice(2);
const home = place || path.join(process.env.LOCALAPPDATA, 'Programs', 'anitube-pc');
const exe = path.join(home, 'AniTube.exe');
let older = '98.0.0';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const installed = () => { try { return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`]).toString().trim(); } catch (_) { return ''; } };

http.createServer((q, r) => {
  const f = path.join(dir, path.basename(decodeURIComponent(q.url.split('?')[0])));
  if (older && f.endsWith('.yml')) return r.end(fs.readFileSync(f, 'utf8').split(version).join(older)); // the button first sees a version that will not be the last
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const size = fs.statSync(f).size, m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || '');
  const a = m ? Number(m[1]) : 0, b = m && m[2] ? Number(m[2]) : size - 1;
  r.writeHead(m ? 206 : 200, { 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${a}-${b}/${size}` } : {}) });
  fs.createReadStream(f, { start: a, end: b }).pipe(r);
}).listen(9999);

async function ask(expression) {
  const page = (await (await fetch('http://127.0.0.1:9222/json')).json()).find((x) => x.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const answer = new Promise((r) => { ws.onmessage = (e) => r(JSON.parse(e.data)); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const v = (await answer).result?.result?.value;
  ws.close();
  return v;
}

(async () => {
  console.log('installed', installed());
  const yml = path.join(home, 'resources', 'app-update.yml');
  console.log(fs.readFileSync(yml, 'utf8'));
  fs.writeFileSync(yml, 'provider: generic\nurl: http://127.0.0.1:9999/\nupdaterCacheDirName: anitube-pc-updater\n');
  spawn(exe, ['--remote-debugging-port=9222'], { detached: true, stdio: 'ignore' }).unref();
  let text = '';
  for (let i = 0; i < 40 && !text.includes(older); i++) { await wait(1000); text = await ask("document.querySelector('#update').hidden ? '' : document.querySelector('#update').textContent").catch(() => '') || ''; }
  console.log('button:', text);
  if (!text.includes(older)) console.log('state', JSON.stringify(await ask('Promise.all([api.updateState(), api.checkUpdate()])').catch(String)));
  if (!text.includes(older)) throw new Error('the program does not see the newer version');
  older = '';
  await ask("document.querySelector('#update').click()");
  for (let i = 0; i < 90; i++) {
    await wait(2000);
    if (installed().startsWith(version)) {
      await wait(8000);
      const n = execFileSync('powershell', ['-NoProfile', '-Command', "@(Get-Process AniTube -ErrorAction SilentlyContinue | Where-Object MainWindowTitle).Count"]).toString().trim();
      console.log('updated to', installed(), 'windows open:', n);
      if (n === '0') throw new Error('did not open again');
      process.exit(0);
    }
  }
  throw new Error('not updated, still ' + installed());
})().catch((e) => { console.error(e); process.exit(1); });
