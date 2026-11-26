import { beforeAll, describe, expect, it } from 'vitest';
import { sidebarRows, type Widget } from '@lod/widget-spec';
import { requestWidget } from '../src/agent.js';

/**
 * The intent eval (§4.8) against the real drafter: what a sentence becomes.
 *
 *     pnpm agent:intent      (needs OPENAI_API_KEY; see scripts/agent-intent.mjs)
 *
 * Opt-in, because it spends tokens and needs a network: `pnpm test` skips it. It calls
 * `requestWidget` — the same function the Worker's create endpoint calls, with the same
 * instructions string — so a wording change is measured rather than assumed. The shipped build
 * failed exactly here: "make math flashcards" became an eight-page reader, and the deck that did
 * arrive was a column of answers with nothing naming the cards.
 *
 * Run this before shipping a change to the guide in `apps/backend/src/agent.ts`.
 */

const live = process.env.AGENT_EVAL === '1' && !!process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL || 'gpt-5.6-luna';

/** The deck's panel, read the way the lens reads it: the bordered card's rows. */
const panel = (w: Widget) => sidebarRows({ ...w, selected: w.selected ?? 0 });
const opensProse = (w: Widget): boolean => {
  const rows = panel(w);
  return rows.length > 0 && rows.every((r) => !!(r.open?.body || r.open?.pages?.length));
};
const isDeck = (w: Widget): boolean => w.type === 'list' && opensProse(w) && !w.pages;
const labels = (w: Widget): string[] => panel(w).map((r) => r.label);

type Row = { says: string; type: string; panel: string; verdict: string };
const rows: Row[] = [];

async function draft(says: string): Promise<Widget> {
  const answered = await requestWidget(says, {
    apiKey: process.env.OPENAI_API_KEY!, model, mode: 'lens', library: [], current: null, connected: [],
  }, () => `intent-${says.slice(0, 12).replace(/\W+/g, '-')}`);
  expect(answered.error, `the drafter failed on "${says}"`).toBeUndefined();
  return answered.widget;
}

beforeAll(() => {
  if (live) console.log(`\nintent eval · model ${model}\n`);
});

/** A real drafter call takes seconds; the suite's 5 s default is for scripted models. */
const TAKES_A_DRAFTER = 120_000;

describe.skipIf(!live)('what a sentence becomes (§4.8)', () => {
  /** Every deck phrase, in one place: they must all land on the same shape. */
  const DECKS = [
    'make math flashcards',
    'quiz me with flashcards',
    'study cards for spanish verbs',
    'math flashcards with answers in the sidebar',
  ];

  it.each(DECKS)('"%s" is a deck', async (says) => {
    const w = await draft(says);
    const ok = isDeck(w);
    rows.push({ says, type: w.type, panel: labels(w).join(' / ') || '—', verdict: ok ? 'deck' : 'MISS' });
    console.log(`${ok ? 'ok  ' : 'MISS'} ${says} → ${w.type}${labels(w).length ? `, panel [${labels(w).join(', ')}]` : ''}`);
    expect(ok, `${says} → ${w.type}, panel [${labels(w).join(', ')}]`).toBe(true);
  }, TAKES_A_DRAFTER);

  it.each(DECKS)('"%s" labels its cards, never its answers', async (says) => {
    const w = await draft(says);
    const answers = new Set(panel(w).map((r) => (r.open?.body ?? r.open?.pages?.join(' ') ?? '').trim().toLowerCase()));
    const offenders = panel(w).filter((r) => answers.has(r.label.trim().toLowerCase())).map((r) => r.label);
    expect(offenders, `these rows are labelled with their own answer: ${offenders.join(', ')}`).toEqual([]);
  }, TAKES_A_DRAFTER);

  it('genuinely long prose stays a reader', async () => {
    const w = await draft('explain the water cycle');
    rows.push({ says: 'explain the water cycle', type: w.type, panel: '—', verdict: w.type === 'reader' ? 'reader' : 'MISS' });
    expect(w.type).toBe('reader');
    expect(w.pages?.length ?? w.body?.length ?? 0).toBeGreaterThan(0);
  }, TAKES_A_DRAFTER);

  it('the other shapes land where §4.8 puts them', async () => {
    const cafes = await draft('rate these cafés out of five');
    rows.push({ says: 'rate these cafés out of five', type: cafes.type, panel: '—', verdict: cafes.items?.some((i) => i.format === 'pips') ? 'pips' : 'MISS' });
    expect(cafes.type).toBe('list');
    expect(cafes.items?.some((it) => it.domain?.kind === 'range' && it.format === 'pips')).toBe(true);

    // Named people, because presence needs rows to be about: with no directory tool connected the
    // wearer names them the way they do aloud, and the shape question is what this checks.
    const free = await draft("who's free this afternoon: priya, sam and alex");
    rows.push({ says: "who's free: priya, sam and alex", type: free.type, panel: '—', verdict: free.items?.every?.((i) => i.domain?.kind === 'enum') ? 'enum' : 'MISS' });
    expect(free.type).toBe('list');
    expect(free.items?.length ?? 0).toBeGreaterThan(0);
    expect(free.items?.every((it) => it.domain?.kind === 'enum')).toBe(true);

    const score = await draft('keep score, me vs sam');
    rows.push({ says: 'keep score, me vs sam', type: score.type, panel: '—', verdict: score.items?.every((i) => typeof i.value === 'number') ? 'count' : 'MISS' });
    expect(score.type).toBe('list');
    expect(score.items?.every((it) => typeof it.value === 'number')).toBe(true);

    const groceries = await draft('my groceries');
    rows.push({ says: 'my groceries', type: groceries.type, panel: '—', verdict: groceries.type === 'checklist' ? 'check' : 'MISS' });
    expect(groceries.type).toBe('checklist');

    const tea = await draft('three minutes for the tea');
    rows.push({ says: 'three minutes for the tea', type: tea.type, panel: '—', verdict: tea.countdown?.durationSec === 180 ? 'figure' : 'MISS' });
    expect(tea.type).toBe('countdown');
    expect(tea.countdown?.durationSec).toBe(180);

    const clock = await draft('what time is it');
    rows.push({ says: 'what time is it', type: clock.type, panel: '—', verdict: clock.countdown?.mode === 'clock' ? 'clock' : 'MISS' });
    expect(clock.countdown?.mode).toBe('clock');
  }, TAKES_A_DRAFTER * 4);

  it('reports what each phrasing became, so a wording change is read and not guessed', () => {
    console.table(rows);
    expect(rows.filter((r) => r.verdict === 'MISS')).toEqual([]);
  });
});
