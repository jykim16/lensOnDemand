import { describe, expect, it } from 'vitest';
import { hintVerb, itemDomain, presenterOf, sidebarRows, type Widget } from '@lod/widget-spec';
import { requestWidget } from '../src/agent.js';

/**
 * The intent eval (§4.8) against the real drafter: what a sentence becomes.
 *
 *     pnpm agent:intent      (needs OPENAI_API_KEY; EVAL_RUNS=5 for a longer measurement)
 *
 * Opt-in, because it spends tokens and needs a network: `pnpm test` skips it. It calls
 * `requestWidget` — the same function the Worker's create endpoint calls, with the same
 * instructions string — so a wording change is measured rather than assumed. The shipped build
 * failed exactly here: "make math flashcards" became an eight-page reader, the deck that did
 * arrive answered with a row labelled "Answer", and "quiz me with flashcards" drafted a list
 * with no items, which the lens refuses.
 *
 * The model is nondeterministic, so every phrasing runs EVAL_RUNS times (default 3) and the
 * failure carries the pass count per phrasing: a shape that only sometimes lands is a failure.
 * Run this before shipping a change to the guide in `apps/backend/src/agent.ts`.
 */

const live = process.env.AGENT_EVAL === '1' && !!process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL || 'gpt-5.6-luna';
const RUNS = Math.max(1, Number(process.env.EVAL_RUNS || 3));

/** The deck's panel, read the way the lens reads it: the bordered card's rows, else the widget's. */
const panel = (w: Widget) => sidebarRows({ ...w, selected: w.selected ?? 0 });
const answerOf = (w: Widget, row: ReturnType<typeof panel>[number]): string =>
  (row.open?.body ?? row.open?.pages?.join(' ') ?? '').trim();

/** A row label that names the panel rather than the card: the deck shipped with one. */
const PANEL_WORDS = ['answer', 'answers', 'see answer', 'show answer', 'reveal'];

/**
 * What a card answers with. The deck's canonical form is the card's own `open` targeted at the
 * panel — one press turns the card over and the border never moves — and a card that carries
 * several actions instead may answer through its `rows`. A card with neither answers nothing.
 */
type ViewRefLike = { body?: string | null; pages?: string[] | null; target?: string | null };
const textOf = (ref: ViewRefLike): string => (ref.body ?? ref.pages?.join(' ') ?? '').trim();
const rowText = (row: { open?: ViewRefLike }): string => (row.open ? textOf(row.open) : '');
const answersBare = (card: NonNullable<Widget['items']>[number]): boolean =>
  !!card.open && (!!textOf(card.open) || card.open.target === 'sidebar');
const answerBehind = (card: NonNullable<Widget['items']>[number]): string =>
  answersBare(card) ? textOf(card.open!) : (card.rows ?? []).map(rowText).join(' ').trim();

/** How a card answers, for the transcript: the panel's prose, its rows, or nothing. */
const howAnswers = (card: NonNullable<Widget['items']>[number]): string =>
  answersBare(card) ? 'open' : (card.rows ?? []).some((r) => rowText(r)) ? 'rows' : '—';

/** One line on what the drafter actually produced, so a reading of the prompt is not a guess. */
const shape = (w: Widget): string => {
  const rows = panel(w);
  const cards = w.items ?? [];
  const forms = cards.length ? ` cards=[${cards.map(howAnswers).join(' ')}]` : '';
  return `${w.type} items=${cards.length}${forms} panel=${rows.length}`
    + ` [${rows.map((r) => r.label).join(' / ')}] pages=${w.pages?.length ?? 0}`;
};

/**
 * One action, one gesture (widget-types.md §4.3). The wall shipped a ratings tile with two ways
 * to take a point off and a packing tile whose press, swipe up and swipe down were all
 * `item.toggle`; the band spent its width saying one thing twice. Every answer is read for it, by
 * the word the band would print rather than by the op: `item.add -1` and `value.prev` are the
 * same affordance to a wearer. Prose is exempt, because a reader's page turn is deliberately on
 * both the press and the swipe (§4.5), and that map is the host's, not the drafter's.
 */
const duplicatedGestures = (w: Widget): string | null => {
  if (presenterOf(w.type) !== 'rows' && presenterOf(w.type) !== 'figure') return null;
  const seen = new Map<string, string>();
  for (const [gesture, action] of Object.entries(w.bindings)) {
    if (!action) continue;
    const word = hintVerb(action, w);
    const first = seen.get(word);
    if (first) return `${gesture} and ${first} both say "${word}"`;
    seen.set(word, gesture);
  }
  return null;
};

type Case = { says: string; why: string; ok: (w: Widget) => string | true };

/**
 * A deck: a list of cards, each labelled with its question and each answering with the panel's
 * prose. Both answer forms are read, because both are legal (§4.7) — what is pinned is that the
 * answer *is* the panel's prose and not a row standing in for it, that no card opens a menu of
 * one to reach it, and that no card carries an answer and rows at once, where the panel would
 * draw the prose and leave the rows behind it.
 */
const deck = (w: Widget): string | true => {
  if (w.type !== 'list') return `expected a list deck, got ${w.type}`;
  if ((w.items?.length ?? 0) < 3) return `expected a deck of cards, got ${w.items?.length ?? 0} row(s)`;
  if (w.pages?.length) return 'a deck is not a reader';
  const cards = w.items ?? [];
  const silent = cards.filter((i) => !answerBehind(i));
  if (silent.length) return `these cards carry no answer: ${silent.map((i) => i.label).join(', ')}`;
  const twoFaced = cards.filter((i) => answersBare(i) && (i.rows ?? []).some((r) => rowText(r)));
  if (twoFaced.length) {
    return `these cards carry an answer and rows at once, so the panel hides the rows: ${twoFaced.map((i) => i.label).join(', ')}`;
  }
  const answers = new Set(cards.map((i) => answerBehind(i).toLowerCase()));
  const nameless = cards.filter((i) => {
    const label = i.label.trim().toLowerCase();
    return answers.has(label) || PANEL_WORDS.includes(label);
  });
  if (nameless.length) return `these cards are named with their answer or the panel: ${nameless.map((i) => i.label).join(', ')}`;
  const answerRows = cards.flatMap((i) => (i.rows ?? []).filter((r) => rowText(r)));
  const labelled = answerRows.filter((r) => PANEL_WORDS.includes(r.label.trim().toLowerCase()));
  if (labelled.length) return `a panel row is labelled with the panel, not the card: ${labelled.map((r) => r.label).join(', ')}`;
  return true;
};

/** Prose, which is what a request to explain something asks for — never a deck of cards about cards. */
const asksProse = (w: Widget): string | true =>
  w.type === 'reader' || w.type === 'text'
    ? true
    : `expected prose, got ${w.type} (the shape followed the noun, not the ask)`;

const CASES: Case[] = [
  // A question-and-answer set is a deck, however plainly it is asked.
  { says: 'make math flashcards', why: 'a plain request for a card set is a deck', ok: deck },
  { says: 'quiz me with flashcards', why: 'the same set, asked as a quiz', ok: deck },
  { says: 'study cards for biology', why: 'study cards are cards', ok: deck },
  { says: 'test me on Spanish verbs', why: 'a test on a subject is cards too', ok: deck },
  { says: 'math flashcards with answers in the sidebar', why: 'naming the panel changes nothing about the shape', ok: deck },
  // The other side of the same bug: prose that names the noun but asks for prose.
  { says: 'explain flashcards', why: 'prose about cards is prose, not a deck', ok: asksProse },
  { says: 'teach me about flashcards', why: 'a lesson is prose even when it is about cards', ok: asksProse },
  // Controls: the shapes around it must not move.
  {
    says: 'what is the water cycle',
    why: 'prose stays a reader',
    ok: (w) => (w.type === 'reader' ? true : `expected a reader, got ${w.type}`),
  },
  {
    says: 'ten minute timer',
    why: 'a duration is a countdown',
    ok: (w) => (w.type === 'countdown' && w.countdown?.durationSec === 600 ? true : `expected a ten-minute countdown, got ${shape(w)}`),
  },
  {
    says: 'keep score, me vs Sam',
    why: 'a two-name tally is a scored list',
    // A bare numeric value is the legacy spelling of a range domain, and the runtime reads it as one.
    ok: (w) =>
      w.type !== 'list' ? `expected a scored list, got ${w.type}`
        : w.items?.length && w.items.every((i) => itemDomain(i)?.kind === 'range') ? true
          : 'the list does not carry a scored row per player',
  },
  {
    // The wall's inbox tile at 51d67bd: no gmail connection, three rows labelled "Unread message
    // 1..3", no refs, and `tap open` over rows nothing can open. It must draw the connection.
    says: 'inbox with three unread messages',
    why: 'a source with nothing behind it draws the connection, never invented rows (widget-types.md §2)',
    ok: (w) => {
      if (w.dataState?.state !== 'unconnected') return `expected the unconnected state, got ${shape(w)}`;
      const rowsIn = w.items ?? [];
      if (rowsIn.length !== 1) return `expected one row, the connection, got ${rowsIn.length}`;
      const only = rowsIn[0]!;
      if (!/^connect /.test(only.label)) return `expected a connect row, got "${only.label}"`;
      if (only.action?.op !== 'plugin.connect') return `the connect row runs ${only.action?.op ?? 'nothing'}`;
      return only.ref ? 'the connect row carries a ref, so it claims to be content' : true;
    },
  },
  {
    says: 'rate these risotto places out of five',
    why: 'one gesture per action: the press adds, and the double press takes back what it added',
    ok: (w) => (w.bindings.press?.op === 'item.add' && w.bindings.press.delta === 1
      ? true
      : `expected the press to add a point, got ${JSON.stringify(w.bindings)}`),
  },
  {
    says: 'packing list for a trip',
    why: 'a packing list is a checklist, and never earns a panel',
    ok: (w) =>
      w.type !== 'checklist' && w.type !== 'list' ? `expected a checklist or list, got ${w.type}`
        : panel(w).length ? 'a packing list should not have a panel'
          : true,
  },
];

type Row = { says: string; type: string; panel: string; verdict: string; passes: string };

/** A real drafter call takes seconds; the suite's 5 s default is for scripted models. */
const TAKES_A_DRAFTER = 120_000;

describe.skipIf(!live)('what a sentence becomes (§4.8)', () => {
  it(`drafts ${CASES.length} phrasings ${RUNS} times each and holds every shape`, async () => {
    console.log(`\nintent eval · model ${model} · ${CASES.length} phrasings x ${RUNS} runs\n`);
    const table: Row[] = [];
    const mismatched: string[] = [];
    const broke: string[] = [];
    for (const c of CASES) {
      let passed = 0;
      for (let run = 1; run <= RUNS; run++) {
        const answered = await requestWidget(c.says, {
          apiKey: process.env.OPENAI_API_KEY!, model, mode: 'lens', library: [], current: null, connected: [],
        }, () => `intent-${c.says.slice(0, 12).replace(/\W+/g, '-')}-${run}`);
        // A drafter error is the lens saying "couldn't build that", which is worse than a wrong shape.
        const shapeVerdict = answered.error ? null : c.ok(answered.widget);
        const repeated = answered.error ? null : duplicatedGestures(answered.widget);
        const verdict = answered.error
          ? `the drafter failed: ${answered.error}`
          : shapeVerdict !== true
            ? shapeVerdict
            : repeated
              ? `one action is bound twice: ${repeated} (${JSON.stringify(answered.widget.bindings)})`
              : true;
        if (verdict === true) passed++;
        else if (answered.error) broke.push(`"${c.says}" run ${run}/${RUNS}: ${answered.error}`);
        else mismatched.push(`"${c.says}" run ${run}/${RUNS} (${c.why}): ${verdict}\n  got: ${JSON.stringify(answered.widget)}`);
        table.push({
          says: c.says, type: answered.widget.type,
          panel: panel(answered.widget).map((r) => r.label).join(' / ') || '—',
          verdict: verdict === true ? 'ok' : 'MISS', passes: `${passed}/${run}`,
        });
        console.log(`${verdict === true ? 'ok  ' : 'MISS'} ${c.says} → ${shape(answered.widget)}`);
      }
      console.log(`"${c.says}": ${passed}/${RUNS} on the expected shape`);
    }
    console.table(table);
    expect(broke, `\nno phrasing may fail to build:\n${broke.join('\n\n')}\n`).toEqual([]);
    expect(mismatched, `\n${mismatched.join('\n\n')}\n`).toEqual([]);
  }, TAKES_A_DRAFTER * CASES.length * RUNS);
});
