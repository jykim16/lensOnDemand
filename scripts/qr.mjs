// QR code for sideloading in the Even app's dev mode. Uses your LAN IP and Vite's port by
// default; pass a deployed base instead: `pnpm qr https://lens-on-demand.<you>.workers.dev`.
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { lensUrl, root } from './lib.mjs';

const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? 'localhost';
const base = process.argv[2] ?? `http://${lan}:5173`;
const url = lensUrl(base);
console.log(url);
const bin = join(root, 'apps', 'lens', 'node_modules', '.bin', 'evenhub');
spawn(bin, ['qr', '--url', url], { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 0));
