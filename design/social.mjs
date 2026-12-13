// Renders design/social.html to the repository's social preview (1280×640 PNG) with headless Chrome.
// Usage: node design/social.mjs [out.png]    CHROME=<path> overrides the Chrome binary.
//
// Chrome's own --screenshot sizes the window, not the viewport, so the page comes out scaled;
// the DevTools protocol sets the viewport exactly.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WIDTH = 1280;
const HEIGHT = 640;
const here = dirname(fileURLToPath(import.meta.url));
const page = pathToFileURL(join(here, 'social.html')).href;
const out = resolve(process.argv[2] ?? join(here, 'prowl-social.png'));
const binary = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const profile = mkdtempSync(join(tmpdir(), 'prowl-social-'));
const chrome = spawn(binary, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const timeout = setTimeout(() => {
  console.error('social.mjs: Chrome did not finish in 30 s');
  chrome.kill();
  process.exitCode = 1;
}, 30_000);

try {
  const endpoint = await new Promise((ok, fail) => {
    let stderr = '';
    chrome.stderr.on('data', (chunk) => {
      stderr += chunk;
      const m = stderr.match(/DevTools listening on (ws:\S+)/);
      if (m) ok(m[1]);
    });
    chrome.on('error', fail);
    chrome.on('exit', (code) => fail(new Error(`Chrome exited with ${code} before DevTools started`)));
  });
  const targets = await (await fetch(`http://127.0.0.1:${new URL(endpoint).port}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });

  let nextId = 0;
  const replies = new Map();
  let loaded;
  const load = new Promise((ok) => { loaded = ok; });
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Page.loadEventFired') loaded();
    replies.get(msg.id)?.(msg);
  };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++nextId;
    replies.set(id, (msg) => (msg.error ? fail(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: page });
  await load;
  await send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true });
  const shot = await send('Page.captureScreenshot',
    { format: 'png', clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT, scale: 1 } });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  ws.close();
  console.log(`wrote ${out}`);
} finally {
  clearTimeout(timeout);
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((ok) => chrome.once('exit', ok));
    chrome.kill();
    await exited;
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
