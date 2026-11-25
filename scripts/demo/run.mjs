// Scripted demo beat for the video and README: drives the simulator's automation API
// (start it with `pnpm sim`) and saves glasses screenshots to demo-out/.
//   pnpm demo            -> timer beat via the typed request endpoint
//   pnpm demo "show my grocery list"
//   API=https://lens-on-demand.jykim16.workers.dev pnpm demo   -> against the deployed Worker
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devToken, root } from '../lib.mjs';

const SIM = process.env.SIM ?? 'http://127.0.0.1:9898';
const API = process.env.API ?? 'http://localhost:8787';
const out = join(root, 'demo-out');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function input(action) {
  const r = await fetch(`${SIM}/api/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
  if (!r.ok) throw new Error(`input ${action}: ${r.status}`);
}
async function shot(name) {
  const r = await fetch(`${SIM}/api/screenshot/glasses`);
  writeFileSync(join(out, `${name}.png`), Buffer.from(await r.arrayBuffer()));
  console.log(`saved demo-out/${name}.png`);
}
async function ask(text) {
  // The typed fallback stands in for speech: same pipeline after speech-to-text.
  const r = await fetch(`${API}/api/lens/request`, {
    method: 'POST', headers: { authorization: `Bearer ${devToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!r.ok) throw new Error(`request: ${r.status} ${await r.text()}`);
}

const request = process.argv[2] ?? '12-minute pasta timer';
if ((await (await fetch(`${SIM}/api/ping`)).text()) !== 'pong') throw new Error('simulator automation API not reachable');
await shot('00-idle');
await ask(request);
await wait(1500);
await shot('01-widget');
await input('up');
await wait(800);
await shot('02-after-swipe-up');
await input('click');
await wait(800);
await shot('03-after-press');
const log = await (await fetch(`${SIM}/api/console`)).text();
writeFileSync(join(out, 'console.json'), log);
console.log('saved demo-out/console.json');
