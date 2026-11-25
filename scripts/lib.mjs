import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The deployed Worker. */
export const LIVE_BASE = 'https://lens-on-demand.jykim16.workers.dev';

/** DEVICE_TOKEN from apps/backend/.dev.vars, or the environment. */
export function devToken() {
  if (process.env.DEVICE_TOKEN) return process.env.DEVICE_TOKEN;
  const file = join(root, 'apps', 'backend', '.dev.vars');
  if (!existsSync(file)) return '';
  const m = readFileSync(file, 'utf8').match(/^DEVICE_TOKEN=(.*)$/m);
  return m?.[1]?.trim() ?? '';
}

export function lensUrl(base) {
  const t = devToken();
  if (!t) console.warn('No DEVICE_TOKEN in apps/backend/.dev.vars yet: run `pnpm token` and paste it there.');
  return `${base.replace(/\/$/, '')}/lens/?t=${encodeURIComponent(t)}`;
}
