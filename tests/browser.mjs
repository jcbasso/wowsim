// Drives a headless Chrome or Edge over the DevTools protocol, and serves the project's files to it. No packages needed.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css' };

// A read-only static server on a free port, like GitHub Pages
export function serve() {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, name);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } })));
}

function browserPath() {
  const { PROGRAMFILES: a, 'PROGRAMFILES(X86)': b, LOCALAPPDATA: c } = process.env;
  const found = [process.env.BROWSER_PATH,
    ...[a, b, c].filter(Boolean).flatMap(d => [path.join(d, 'Google/Chrome/Application/chrome.exe'), path.join(d, 'Microsoft/Edge/Application/msedge.exe')]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'
  ].find(p => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome or Edge found. Set BROWSER_PATH to its executable.');
  return found;
}

export async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wowsim-check-'));
  const child = spawn(browserPath(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((done, fail) => {
    let text = '';
    const timer = setTimeout(() => fail(new Error('The browser did not start within 30 s')), 30000);
    child.stderr.on('data', d => { text += d; const m = text.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(timer); done(m[1]); } });
    child.on('exit', code => { clearTimeout(timer); fail(new Error('The browser exited with code ' + code)); });
  });
  const socket = new WebSocket(endpoint);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('Cannot reach the browser')); });
  const waiting = new Map(), listeners = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.fail(new Error(m.error.message)) : w.done(m.result); }
    else listeners.get(m.sessionId)?.(m.method, m.params);
  };
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => { waiting.set(++lastId, { done, fail }); socket.send(JSON.stringify({ id: lastId, method, params, sessionId })); });

  return {
    // A page of its own, with its own storage. `errors` collects everything the page logs as an error.
    async page({ width = 1440, height = 900, mobile = false } = {}) {
      const { browserContextId } = await send('Target.createBrowserContext');
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const call = (method, params) => send(method, params, sessionId);
      const errors = [], failed = [];
      listeners.set(sessionId, (method, p) => {
        if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') || p.exceptionDetails.text);
        if (method === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push('console.error: ' + p.args.map(a => a.value ?? a.description).join(' ').slice(0, 300));
        if (method === 'Network.responseReceived' && p.response.status >= 400) failed.push(`${p.response.status} ${p.response.url}`);
        if (method === 'Page.javascriptDialogOpening') { errors.push(`${p.type} box: ${p.message.slice(0, 200)}`); call('Page.handleJavaScriptDialog', { accept: true }); }
      });
      await Promise.all(['Runtime', 'Page', 'Network'].map(d => call(d + '.enable')));
      const size = (w, h, m = false) => call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: m });
      await size(width, height, mobile);
      // Returning visitors do not get the tour. The check for the tour itself removes this mark.
      // __soon holds the timers of up to 0.6 seconds that have not run yet: the page starts a simulation that way shortly after a change
      await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const soon = window.__soon = new Set(), set = window.setTimeout, clear = window.clearTimeout;
        window.setTimeout = (f, ms = 0, ...rest) => { const id = set(() => { soon.delete(id); if (typeof f === 'function') f(...rest); }, ms); if (ms <= 600) soon.add(id); return id; };
        window.clearTimeout = (id) => { soon.delete(id); clear(id); }; })()` });
      await call('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!sessionStorage.firstVisit) localStorage.setItem('wowsim_tour_seen_v1', '1'); } catch (e) {}` });
      const page = {
        errors, failed, size,
        // Runs an expression or a function in the page and returns its value
        async run(code, ...args) {
          const expression = typeof code === 'function' ? `(${code})(${args.map(a => JSON.stringify(a)).join(',')})` : code;
          const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
          return r.result.value;
        },
        async until(code, what, ms = 60000) {
          for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await page.run(code).catch(() => false)) return;
          throw new Error(`Timed out waiting for ${what}`);
        },
        async open(url) {
          await call('Page.navigate', { url });
          await page.until(`typeof isInitializing !== 'undefined' && !isInitializing && Object.keys(catalog || {}).length > 0 && !document.getElementById('btn-simulate').disabled`, 'the simulator to load');
        },
        // Leaves the page and removes everything it has stored
        async forget(url) {
          await page.run('sessionStorage.clear()').catch(() => {});
          await call('Page.navigate', { url: 'about:blank' });
          await call('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'local_storage,indexeddb,cache_storage' });
        },
        // A real mouse click in the middle of an element. Fails if something else covers it.
        async click(selector) {
          const at = await page.run((s) => {
            const el = document.querySelector(s);
            if (!el) return { why: 'is not on the page' };
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return { why: 'is not visible' };
            const x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
            if (!top || !(el.contains(top) || top.contains(el))) return { why: `is covered by ${top ? top.tagName.toLowerCase() + (top.id ? '#' + top.id : '.' + top.className) : 'nothing (off screen)'}` };
            return { x, y };
          }, selector);
          if (at.why) throw new Error(`${selector} ${at.why}`);
          for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
          await sleep(120);
        },
        // A finger on the middle of an element, for `ms` milliseconds
        async touch(at, ms = 60) {
          await call('Emulation.setTouchEmulationEnabled', { enabled: true });
          if (typeof at === 'string') at = await page.run((s) => { const el = document.querySelector(s); el.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, at);
          await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await sleep(ms);
          await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(350);
        },
        async key(key, code = key, windowsVirtualKeyCode = { Escape: 27, Tab: 9, Enter: 13 }[key]) {
          for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
          await sleep(80);
        },
        type: (text) => call('Input.insertText', { text }).then(() => sleep(250)),
        async screenshot(file) {
          const { data } = await call('Page.captureScreenshot', { format: 'png' });
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
        },
        close: () => send('Target.disposeBrowserContext', { browserContextId }).catch(() => {})
      };
      return page;
    },
    async close() {
      const gone = new Promise(r => child.once('exit', r));
      await Promise.race([send('Browser.close').catch(() => {}), sleep(3000)]);
      await Promise.race([gone, sleep(5000)]);
      child.kill();
      for (let i = 0; i < 5; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); } }
    }
  };
}
