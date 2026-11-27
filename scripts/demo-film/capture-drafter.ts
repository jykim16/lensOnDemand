/**
 * The demo film's drafter capture: the three sentences the film says out loud, run once
 * each through the real drafter (`/studio/api/draft` on the Worker), saved as JSON.
 *
 *   pnpm demo:film:capture      # needs the local Worker (`pnpm --filter @lod/backend dev`)
 *
 * The film draws whatever comes back, so a sentence in the film and a widget on screen
 * are one event. Nothing here rewrites a widget: a capture that draws badly is a finding
 * for the report, not a reason to re-roll. Re-run it when the drafter changes and the film
 * will follow; the JSON's `capturedAt`/`commit`/`model` say which drafter drew it.
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signInitData } from '../../apps/backend/src/telegram.js';
import type { Widget } from '@lod/widget-spec';

const here = dirname(fileURLToPath(import.meta.url));
const outFile = join(here, 'captures', 'drafter.json');
const BASE = process.env.FILM_BASE ?? 'http://127.0.0.1:8787';

/** The film's three sentences, keyed by the beat that says them. */
export const SENTENCES = {
  timer: '12 minute pasta timer',
  /**
   * The storyboard's line was `show my grocery list`, and one run of it drew a
   * one-row checklist whose only row was the word "groceries" — a legal capture of a
   * thin sentence. Made specific to name the content, per the crew's re-capture rule,
   * and kept as it came back.
   */
  grocery: 'groceries: milk, eggs, bread and basil',
  flashcards: 'make math flashcards',
} as const;

export type DrafterCapture = {
  capturedAt: string;
  commit: string;
  model: string;
  sentences: typeof SENTENCES;
  widgets: Record<keyof typeof SENTENCES, Widget>;
};

export async function captureDrafter(): Promise<DrafterCapture> {
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  const owner = process.env.TELEGRAM_OWNER_ID;
  if (!bot || !owner) throw new Error('capture needs TELEGRAM_BOT_TOKEN and TELEGRAM_OWNER_ID');
  const initData = await signInitData({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(owner), first_name: 'J' }),
  }, bot);

  const health = await (await fetch(`${BASE}/api/health`)).json() as { model: string };
  const widgets = {} as DrafterCapture['widgets'];
  for (const [beat, description] of Object.entries(SENTENCES) as [keyof typeof SENTENCES, string][]) {
    const started = Date.now();
    const res = await fetch(`${BASE}/studio/api/draft`, {
      method: 'POST',
      headers: { authorization: `tma ${initData}`, 'content-type': 'application/json' },
      body: JSON.stringify({ description }),
    });
    const body = await res.json() as { widget?: Widget; error?: string };
    if (!res.ok || !body.widget) throw new Error(`${description}: HTTP ${res.status} ${body.error ?? ''}`);
    widgets[beat] = body.widget;
    console.log(`  "${description}" -> ${body.widget.type} "${body.widget.title}" in ${Date.now() - started} ms`);
  }

  const capture: DrafterCapture = {
    capturedAt: new Date().toISOString(),
    commit: execSync('git rev-parse --short HEAD', { cwd: here }).toString().trim(),
    model: health.model,
    sentences: SENTENCES,
    widgets,
  };
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(capture, null, 2)}\n`);
  console.log(`wrote ${outFile}`);
  return capture;
}

export function readDrafter(): DrafterCapture {
  if (!existsSync(outFile)) throw new Error(`no capture at ${outFile}: run the capture step first`);
  return JSON.parse(readFileSync(outFile, 'utf8')) as DrafterCapture;
}
