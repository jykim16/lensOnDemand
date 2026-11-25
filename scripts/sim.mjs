// Open the glasses app in the Even Hub simulator, with the automation API on :9898.
//   pnpm sim          -> local lens from `pnpm dev` or `pnpm dev:lens:live` (Vite on :5173)
//   pnpm sim:live     -> the lens the deployed Worker serves at /lens/
// LENS_BASE overrides the base URL. DEVICE_TOKEN in the environment wins over
// apps/backend/.dev.vars; for the deployed Worker it must be the Worker's secret.
// Other args pass through, e.g. --aid <device> to pick a mic.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { LIVE_BASE, lensUrl, root } from './lib.mjs';

const args = process.argv.slice(2);
const live = args.includes('--live');
const extra = args.filter((a) => a !== '--live');
const base = process.env.LENS_BASE ?? (live ? LIVE_BASE : 'http://localhost:5173');
const url = lensUrl(base);
const bin = join(root, 'apps', 'lens', 'node_modules', '.bin', 'evenhub-simulator');
console.log(`evenhub-simulator ${url.replace(/([?&]t=)[^&]*/, '$1<DEVICE_TOKEN>')} --automation-port 9898 ${extra.join(' ')}`);
spawn(bin, [url, '--automation-port', '9898', ...extra], { stdio: 'inherit' }).on('exit', (c) => {
  if (c === 127 && process.platform === 'linux') console.error('Missing system libraries? sudo apt-get install libwebkit2gtk-4.1-0');
  process.exit(c ?? 0);
});
