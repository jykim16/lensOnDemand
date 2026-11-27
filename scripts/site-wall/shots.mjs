#!/usr/bin/env node
/**
 * The wall's browser pass: opens the landing page at both widths, fails when any tile's
 * text overflows the region it was given, and writes the PNGs.
 *
 *   pnpm site:wall:check            # writes /tmp/site-wall/*.png
 *   pnpm site:wall:check --out dir  # writes dir/*.png
 *
 * Needs a chromium binary (CHROME=…, or the usual locations). The page is served from
 * apps/backend/public on a local port, so the pass never touches the network.
 *
 * A value column used to be placed with the renderer's space padding, which only lands
 * if the browser's space is the glass's space: on `who is free` the values ran past the
 * tile's edge and the marker clipped them. `scrollWidth > clientWidth` is the assertion
 * that catches that class of bug, and a downscaled render cannot.
 *
 * The pass emulates `prefers-reduced-motion: reduce`, which the page honours by never
 * starting the hero's rotation or its countdown. Without it a capture lands wherever the
 * four-second timer happened to be, sometimes mid-fade with every screen on top of every
 * other — a render nobody can compare against the next one.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const publicDir = join(root, 'apps/backend/public');
const outDir = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : '/tmp/site-wall';

const CHROME = process.env.CHROME ?? [
  '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome',
].find((path) => existsSync(path));

if (!CHROME) {
  console.error('site:wall:check needs chromium: set CHROME=/path/to/chromium');
  process.exit(2);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = createServer(async (req, res) => {
  const path = join(publicDir, (req.url ?? '/').split('?')[0].replace(/\/$/, '/index.html'));
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/index.html`;

const debugPort = 9300 + Math.floor(Math.random() * 400);
const chrome = spawn(CHROME, [
  '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${debugPort}`, `--user-data-dir=/tmp/site-wall-chrome`, 'about:blank',
], { stdio: 'ignore' });

async function target(timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find((entry) => entry.type === 'page');
      if (page) return page;
    } catch { /* the browser is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('chromium did not expose a page target');
}

const page = await target();
const socket = new WebSocket(page.webSocketDebuggerUrl);
let next = 0;
const pending = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
};
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++next;
  pending.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});

const WIDTHS = [{ width: 1400, height: 900 }, { width: 390, height: 844 }];
await mkdir(outDir, { recursive: true });
const failures = [];

await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

for (const { width, height } of WIDTHS) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await send('Page.navigate', { url: base });
  await new Promise((resolve) => setTimeout(resolve, 900));

  const measured = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const lensOf = (el) => el.closest('.lens').getBoundingClientRect();
      const tiles = [...document.querySelectorAll('.tile')];
      const spills = [];
      const text = (el) => el.textContent.replace(/ +/g, ' ').trim().slice(0, 60);
      for (const tile of tiles) {
        // Text lines never scroll: the renderer windows them, so anything past the box is a
        // layout bug. A list is a firmware list and clips what falls past it on purpose.
        for (const el of tile.querySelectorAll('.line')) {
          const clip = (el.closest('.lines') ?? tile.querySelector('.band.body')).getBoundingClientRect();
          const box = el.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth + 1 || box.right > clip.right + 1) spills.push('across: ' + text(el));
          if (box.bottom > clip.bottom + 1) spills.push('past its box: ' + text(el));
        }
        for (const el of tile.querySelectorAll('.row')) {
          const clip = (el.closest('.rows') ?? tile.querySelector('.band.body')).getBoundingClientRect();
          const box = el.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth + 1 || box.right > clip.right + 1) spills.push('across: ' + text(el));
        }
      }
      const hero = document.querySelector('.hero').getBoundingClientRect();
      return {
        spills, tiles: tiles.length,
        heroBottom: Math.round(hero.bottom),
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        marks: tiles.filter((tile) => tile.querySelectorAll('.line.sel, .row.sel').length === 1).length,
        heroScreensOn: document.querySelectorAll('#lens .screen.on').length,
      };
    })()`,
  });
  const value = measured.result.result.value;
  console.log(`${width}px: ${value.tiles} tiles, hero ends at ${value.heroBottom}, ${value.marks} bordered rows, ${value.spills.length} spills`);
  if (value.scrollWidth > width) failures.push(`${width}px: the page scrolls sideways (${value.scrollWidth})`);
  if (value.tiles !== 15) failures.push(`${width}px: expected 15 tiles, found ${value.tiles}`);
  // One hero screen on screen is the reduced-motion resting state; more means the shot
  // caught a rotation, and the PNG would be a different page every run.
  if (value.heroScreensOn !== 1) failures.push(`${width}px: the hero has ${value.heroScreensOn} screens on at once`);
  for (const spill of value.spills) failures.push(`${width}px: ${spill} overflows its region`);

  if (width === WIDTHS[0].width) {
    // The fold, at the viewport rather than the page: the hero still has to fit one screen.
    const fold = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(outDir, 'hero-1400.png');
    await writeFile(file, Buffer.from(fold.result.data, 'base64'));
    console.log(`  wrote ${file}`);
  }

  await send('Emulation.setDeviceMetricsOverride', { width, height: value.scrollHeight, deviceScaleFactor: 1, mobile: width < 500 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  const file = join(outDir, `wall-${width}.png`);
  await writeFile(file, Buffer.from(shot.result.data, 'base64'));
  console.log(`  wrote ${file}`);
}

socket.close();
chrome.kill();
server.close();

if (failures.length) {
  console.error(`\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('site:wall:check ok');
