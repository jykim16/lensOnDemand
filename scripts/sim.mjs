// Open the glasses app in the Even Hub simulator, with the automation API on :9898.
// Needs `pnpm dev` running (Vite on :5173 proxying to wrangler on :8787).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { lensUrl, root } from './lib.mjs';

const base = process.env.LENS_BASE ?? 'http://localhost:5173';
const url = lensUrl(base);
const bin = join(root, 'apps', 'lens', 'node_modules', '.bin', 'evenhub-simulator');
const extra = process.argv.slice(2); // e.g. --aid <device> to pick the laptop mic
console.log(`evenhub-simulator ${url} --automation-port 9898 ${extra.join(' ')}`);
spawn(bin, [url, '--automation-port', '9898', ...extra], { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 0));
