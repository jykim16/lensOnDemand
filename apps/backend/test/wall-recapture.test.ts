import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import { AGENT_WIDGETS, TILES } from '../src/site/wall-fixtures.js';
import { requestWidget } from '../src/agent.js';
import { moduleSource, type TileRecord } from '../../../scripts/site-wall/module.js';

/**
 * Re-captures the widget wall's tiles from the live drafter and rewrites
 * apps/backend/src/site/wall-fixtures.ts:
 *
 *     pnpm wall:recapture                    # fifteen sentences, one run each
 *     WALL_TILES=panel pnpm wall:recapture    # one sentence re-run, the other captures kept
 *     WALL_CAPTURE=/tmp/capture.json pnpm wall:recapture   # rewrite from a saved run
 *
 * Opt-in for the same reason `agent:intent` is: it spends tokens and needs the network.
 * The sentences are the tiles' own captions (unchanged unless a tile below names a more
 * specific one), each run exactly once, and whatever comes back is the tile — a capture
 * that looks worse than the last one is a finding for the Captain, not a reason to re-roll.
 */

const CAPTURE = process.env.WALL_CAPTURE;
/** Just these tiles' sentences, with every other tile keeping the capture already checked in. */
const ONLY = (process.env.WALL_TILES ?? '').split(',').map((id) => id.trim()).filter(Boolean);
const live = !CAPTURE && process.env.WALL_RECAPTURE === '1' && !!process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL || 'gpt-5.6-luna';
const CAPTURED_ON = '2026-11-27';
const COMMIT = '51d67bd';
const OUT = new URL('../src/site/wall-fixtures.ts', import.meta.url).pathname;

/** A sentence made specific because its first run came back thin. One rewrite, one run. */
const REWRITTEN: Record<string, { says: string; because: string }> = {
  checklist: {
    says: 'groceries: milk, eggs, bread and basil',
    because: 'the first run of "groceries" drew a one-row list',
  },
  grades: {
    says: 'letter grades for math, english, science and history',
    because: 'the first run of "letter grades for my classes" drew two classes',
  },
  rating: {
    says: 'rate trattoria, osteria and risotteria out of five',
    because: 'the first run of "rate these risotto places out of five" drew two rows called "place 1" and "place 2"',
  },
};

/** A note the capture made untrue. The plate keeps the honest capture; the description
 * must not keep describing the last one. */
const NOTE_FIX: Record<string, string> = {
  inbox: 'No inbox connected, so the widget is the connection: one action row and `not connected` in the title.',
  reader: 'A reader: a few pages of prose, wrapped by the lens\u2019s own measurement, paged by a press.',
};

const NOW = Date.UTC(2026, 10, 26, 17, 4, 0);
const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();

/** The state a still fills in. Shape, domains, formats and bindings stay the drafter's. */
const STILLS: Record<string, (w: Widget) => Partial<Widget>> = {
  countdown: (w) => ({
    countdown: { ...w.countdown!, endsAt: at(527) },
    sidebar: w.sidebar && { rows: w.sidebar.rows.filter((row) => row.action?.op !== 'timer.add') },
  }),
  panel: (w) => ({
    countdown: { ...w.countdown!, endsAt: at(1471) },
    sidebar: w.sidebar && { rows: w.sidebar.rows.filter((row) => row.action?.op !== 'timer.add') },
  }),
  stopwatch: () => ({
    countdown: { mode: 'stopwatch', stopwatch: { since: new Date(NOW - 83_420).toISOString(), elapsedMs: 0, laps: [24_500, 51_900] } },
  }),
  checklist: (w) => ({ items: w.items!.map((item, i) => ({ ...item, value: i < 2, done: i < 2 })) }),
  score: (w) => ({ items: w.items!.map((item, i) => ({ ...item, value: i === 0 ? 3 : 2 })) }),
  rating: (w) => ({ items: w.items!.map((item, i) => ({ ...item, value: i === 0 ? 4 : 3 })) }),
  presence: (w) => ({ items: w.items!.map((item, i) => ({ ...item, value: ['free', 'busy', 'unknown'][i % 3]! })) }),
  grades: (w) => ({ items: w.items!.map((item, i) => ({ ...item, value: ['A', 'B', 'A', 'C'][i % 4]! })) }),
  deck: (w) => ({ peek: { itemId: w.items?.[0]?.id ?? 'i0' } }),
  reader: () => ({ page: 1 }),
};

const SELECTED: Record<string, number> = {
  checklist: 2, packing: 0, score: 0, rating: 0, presence: 0, grades: 0, inbox: 1, deck: 0,
};

describe.skipIf(!live && !CAPTURE)('wall recapture', () => {
  it('writes the fixture module from one run of each sentence', async () => {
    const captured: Record<string, Widget> = CAPTURE
      ? Object.fromEntries(Object.entries(JSON.parse(readFileSync(CAPTURE, 'utf8'))).map(([id, entry]) => [id, (entry as { widget: Widget }).widget]))
      : ONLY.length ? { ...AGENT_WIDGETS } : {};
    if (!CAPTURE) {
      for (const tile of ONLY.length ? TILES.filter((t) => ONLY.includes(t.id)) : TILES) {
        if (!tile.widget) continue;
        const says = REWRITTEN[tile.id]?.says ?? tile.says;
        const answered = await requestWidget(says, {
          apiKey: process.env.OPENAI_API_KEY!, model, mode: 'lens', library: [], current: null, connected: [],
        }, () => `ww-${tile.id}`);
        if (answered.error) console.log(`${tile.id}: the drafter failed (${answered.error}); fallback kept`);
        captured[tile.id] = answered.widget;
      }
    }

    const intent = new Set([...readFileSync(new URL('./agent-intent.test.ts', import.meta.url).pathname, 'utf8')
      .matchAll(/says: '([^']+)'/g)].map((match) => match[1]!));

    const tiles: TileRecord[] = [];
    const comments: Record<string, string[]> = {};
    for (const tile of TILES) {
      const rewritten = REWRITTEN[tile.id];
      const says = rewritten?.says ?? tile.says;
      const comment = [`caption: fresh drafter run, ${JSON.stringify(says)} — captured ${CAPTURED_ON} at \`${COMMIT}\` on ${model}.`];
      if (intent.has(tile.says) && !rewritten) {
        comment.push('The sentence is the intent case\'s; this is a fresh run of it, not a copy of the test\'s fixture.');
      }
      if (rewritten) {
        comment.push(`The first run of ${JSON.stringify(tile.says)} came back thin (${rewritten.because}), so the sentence names the content; this is its one run.`);
      }

      let widget = captured[tile.id];
      if (widget) {
        const still = STILLS[tile.id];
        if (still) widget = { ...widget, ...still(widget) };
        // The schema is the gate: a tile that is not a legal widget stops the recapture here,
        // naming what the sentence came back as rather than a bare ZodError, because that
        // answer is a finding about the drafter and it has to survive the process that saw it.
        const parsed = WidgetSchema.safeParse(widget);
        if (!parsed.success) {
          const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'widget'}: ${i.message}`).join('; ');
          throw new Error(`${tile.id}: ${JSON.stringify(says)} came back illegal (${why}): ${JSON.stringify(captured[tile.id])}`);
        }
        widget = withDefaults(parsed.data);
      }
      // `agent` means exactly what came back; anything the still or the tile state adds is
      // `agent+data`, so a reader can tell the model's shape from the page's.
      const untouched = !!widget && JSON.stringify(widget) === JSON.stringify(captured[tile.id]);
      // The border and the open panel describe the plate, not the widget, so they do not
      // make a capture into data: only a value the still changed does.
      const provenance = !widget ? 'fixture' : untouched ? 'agent' : 'agent+data';
      tiles.push({
        id: tile.id, group: tile.group, says, note: NOTE_FIX[tile.id] ?? tile.note, provenance,
        ...(widget ? { widget } : {}),
        ...(tile.home ? { home: tile.home } : {}),
        ...(SELECTED[tile.id] != null ? { selected: SELECTED[tile.id]! } : {}),
        ...(tile.sidebar ? { sidebar: true } : {}),
      });
      comments[tile.id] = comment;
    }

    writeFileSync(OUT, moduleSource({ captures: captured, tiles, comments, capturedOn: CAPTURED_ON, commit: COMMIT, model }));
    for (const tile of tiles) {
      console.log(`${tile.id.padEnd(11)} ${(tile.widget?.title ?? '(home)').padEnd(24)} ${tile.widget?.type ?? ''} says=${JSON.stringify(tile.says)}`);
    }
    expect(tiles).toHaveLength(15);
  }, 900_000);
});
