// Runs on Windows in GitHub Actions: what the cross of the window does. node test/close.js <AniTube.exe>
'use strict';
const { spawn, execFileSync } = require('child_process');
const exe = process.argv[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (c) => execFileSync('powershell', ['-NoProfile', '-Command', c]).toString().trim();
const running = () => Number(ps('@(Get-Process AniTube -ErrorAction SilentlyContinue).Count'));
const titled = () => Number(ps('@(Get-Process AniTube -ErrorAction SilentlyContinue | Where-Object MainWindowTitle).Count'));
const cross = () => ps('Get-Process AniTube | Where-Object MainWindowTitle | ForEach-Object { $_.CloseMainWindow() }');
async function ask(expression) {
  const page = (await (await fetch('http://127.0.0.1:9223/json')).json()).find((x) => x.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const answer = new Promise((r) => { ws.onmessage = (e) => r(JSON.parse(e.data)); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const v = (await answer).result?.result?.value;
  ws.close();
  return v;
}
const must = (ok, what) => { console.log(ok ? 'close ok:' : 'close BAD:', what); if (!ok) process.exit(1); };
(async () => {
  const open = async () => { spawn(exe, ['--remote-debugging-port=9223'], { detached: true, stdio: 'ignore' }).unref(); await wait(12000); };
  await open();
  must(titled() === 1, 'a window');
  await ask("api.setting('onClose','taskbar')");
  cross(); await wait(3000);
  must(running() > 0 && titled() === 1 && await ask('document.visibilityState') === 'hidden', 'down to the taskbar');
  cross(); await wait(9000);
  must(running() === 0, 'closed from the taskbar');
  await open();
  await ask("api.setting('onClose','tray')");
  cross(); await wait(3000);
  must(running() > 0 && titled() === 0, 'near the clock');
  await open(); // the second start only shows the window
  must(titled() === 1, 'shown again');
  await ask("api.setting('onClose','quit')");
  cross(); await wait(9000);
  must(running() === 0, 'closed');
})().catch((e) => { console.error(e); process.exit(1); });
