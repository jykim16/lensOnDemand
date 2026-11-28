import { describe, expect, it } from 'vitest';
import {
  AgentWidgetSchema, applyOp, createWidget, FORMATS, glyphFor, hintText, readArgs, renderPage, sidebarRows, toWidget, WidgetSchema,
  type AgentWidget, type LensPage, type Widget,
} from './index.js';

/**
 * Jonathan's requirement: every experience the design language crafted is creatable by the
 * agent through its schema. The agent's output type is the strict twin of WidgetSchema, so a
 * capability the strict twin cannot emit is one the model cannot produce at all — the panel's
 * experiences would then be reachable only from hand-built fixtures.
 *
 * Each case below is one crafted experience in two halves: the hand-written **agent output**
 * a model would return for the sentence (strict mode: every property present, null for
 * absent), and the **fixture we designed** — the widget the design language calls for, built
 * the way a test would build it. The agent's half goes through `toWidget` and both halves
 * through `renderPage`, and the page containers must be identical. A mismatch is a gap in the
 * schema, so the schema is what gets fixed.
 */

const now = Date.parse('2026-11-25T12:00:00Z');

/** The strict shape, filled: a model emits every key, so the fixtures spell only what they set. */
const output = (spec: Record<string, unknown>): AgentWidget => AgentWidgetSchema.parse({
  type: 'list', title: 'widget', body: null, pages: null, countdownSeconds: null, figureMode: null,
  items: null, counters: null, bindings: [], menu: null, sidebar: null, source: null, ...spec,
});

/** One row of the same shape: null means "this row has no value / no format / no child". */
const row = (spec: Record<string, unknown>): Record<string, unknown> => ({
  label: '', done: null, ref: null, value: null, domain: null, format: null, open: null, action: null, rows: null, ...spec,
});

/** A domain, in the strict shape: strict mode wants every field, so only the kind's own are set. */
const domain = (spec: Record<string, unknown>): Record<string, unknown> => ({
  kind: 'bool', min: null, max: null, step: null, wrap: null, options: null, ...spec,
});

/** The prose a row opens, in the strict shape: every key present, null for the absent one. */
const prose = (spec: Record<string, unknown>): Record<string, unknown> => ({ title: null, body: null, pages: null, target: null, ...spec });

const panelRow = (spec: Record<string, unknown>): Record<string, unknown> => ({
  label: '', action: null, open: null, region: null, value: null, ...spec,
});

/** The fixture, built the way the design language says it looks. */
const designed = (spec: Record<string, unknown>): Widget => createWidget(WidgetSchema.parse({ bindings: {}, ...spec }));

/** The agent's half: its strict output, converted exactly as the backend converts it. */
const authored = (spec: Record<string, unknown>): Widget => toWidget(output(spec), { id: 'w', now: new Date(now) });

const pageOf = (w: Widget, opts: Parameters<typeof renderPage>[3] = {}): LensPage => renderPage(w, now, 0, opts);

/** The containers, which is what the wearer sees: prose, rows, menu, and the count. */
const containers = (w: Widget, opts: Parameters<typeof renderPage>[3] = {}) => {
  const page = pageOf(w, opts);
  return {
    text: page.textObject,
    list: page.listObject ?? [],
    // The figure's hero digits are a frame, and a frame is a container the wearer reads.
    image: page.imageObject ?? [],
    menu: page.menuObject ?? null,
    total: page.containerTotalNum,
  };
};

/** Everything the page draws as text, whichever region it is in: the body, a peek, the bands. */
const pageText = (w: Widget, opts: Parameters<typeof renderPage>[3] = {}): string =>
  pageOf(w, opts).textObject.map((t) => t.content).join('\n');

const panelRows = (w: Widget): string[] =>
  pageOf(w, { sidebar: true }).listObject?.find((l) => l.containerName === 'sidebar')?.itemContainer.itemName ?? [];

const gmail = (tool: string, args: Record<string, unknown> = {}) => ({ op: 'plugin.call', plugin: 'gmail', tool, argsJson: JSON.stringify(args), confirm: false });
const tasks = (tool: string, args: Record<string, unknown> = {}) => ({ op: 'plugin.call', plugin: 'tasks', tool, argsJson: JSON.stringify(args), confirm: false });

type Experience = {
  name: string;
  /** What the wearer said, for the record: the sentence a drafter answers. */
  sentence: string;
  agent: AgentWidget;
  fixture: Widget;
  /** Where to draw, when the experience is the panel. */
  panel?: boolean;
  /** The panel row whose prose is showing, when the experience is a peek. */
  peek?: number;
  /** A press to apply to both sides before drawing, when the experience needs one. */
  pose?: { op: 'view.open'; row?: number };
  /** A substring the page must show, so the fixture is pinned to the design and not only to itself. */
  shows: string;
};

const EXPERIENCES: Experience[] = [
  {
    name: 'groceries (check)',
    sentence: 'show my grocery list',
    agent: output({
      type: 'checklist', title: 'groceries',
      items: [
        row({ label: 'eggs', value: true, domain: domain({ kind: 'bool' }) }),
        row({ label: 'milk', value: false, domain: domain({ kind: 'bool' }) }),
        row({ label: 'basil', value: true, domain: domain({ kind: 'bool' }) }),
      ],
    }),
    fixture: designed({
      id: 'w', type: 'checklist', title: 'groceries', selected: 0,
      items: [
        { id: 'i0', label: 'eggs', value: true, domain: { kind: 'bool' } },
        { id: 'i1', label: 'milk', value: false, domain: { kind: 'bool' } },
        { id: 'i2', label: 'basil', value: true, domain: { kind: 'bool' } },
      ],
    }),
    shows: 'milk',
  },
  {
    name: 'game night (count)',
    sentence: 'keep score, me vs priya vs sam',
    agent: output({
      type: 'list', title: 'game night',
      items: ['priya', 'sam', 'alex', 'jonathan'].map((label, i) =>
        row({ label, value: [12, 9, 7, 5][i], domain: domain({ kind: 'range', min: 0, max: 99, step: 1 }), format: 'integer' })),
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'game night', selected: 0,
      items: ['priya', 'sam', 'alex', 'jonathan'].map((label, i) => ({
        id: `i${i}`, label, value: [12, 9, 7, 5][i], domain: { kind: 'range' as const, min: 0, max: 99, step: 1 }, format: 'integer',
      })),
    }),
    shows: 'priya',
  },
  {
    name: 'cafés (pips rating)',
    sentence: 'the best cafés near me, rated out of five',
    agent: output({
      type: 'list', title: 'cafés',
      items: [
        row({ label: 'Bar Centrale', value: 4, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips', open: prose({ title: 'Bar Centrale', body: 'Flat white, eight seats, quiet before ten.' }) }),
        row({ label: 'Café Lumière', value: 3, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips', open: prose({ title: 'Café Lumière', body: 'Roasts on Mondays, terrace in the back.' }) }),
      ],
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'cafés', selected: 0,
      items: [
        { id: 'i0', label: 'Bar Centrale', value: 4, domain: { kind: 'range' as const, min: 0, max: 5, step: 1 }, format: 'pips', open: { title: 'Bar Centrale', body: 'Flat white, eight seats, quiet before ten.' } },
        { id: 'i1', label: 'Café Lumière', value: 3, domain: { kind: 'range' as const, min: 0, max: 5, step: 1 }, format: 'pips', open: { title: 'Café Lumière', body: 'Roasts on Mondays, terrace in the back.' } },
      ],
    }),
    shows: 'Bar Centrale',
  },
  {
    name: 'who is free (enum)',
    sentence: "who's free this afternoon",
    agent: output({
      type: 'list', title: 'who is free',
      items: [
        ...(['available', 'busy', 'away'] as const).map((value, i) => row({
          label: ['priya', 'sam', 'alex'][i], value, format: 'enumLabel',
          domain: domain({ kind: 'enum', options: ['available', 'busy', 'away'].map((id) => ({ id, label: id, glyph: null })) }),
        })),
      ],
    }),
    fixture: (() => {
      const domain = {
        kind: 'enum' as const,
        options: [{ id: 'available', label: 'available' }, { id: 'busy', label: 'busy' }, { id: 'away', label: 'away' }],
      };
      return designed({
        id: 'w', type: 'list', title: 'who is free', selected: 0,
        items: [
          { id: 'i0', label: 'priya', value: 'available', domain, format: 'enumLabel' },
          { id: 'i1', label: 'sam', value: 'busy', domain, format: 'enumLabel' },
          { id: 'i2', label: 'alex', value: 'away', domain, format: 'enumLabel' },
        ],
      });
    })(),
    shows: 'priya',
  },
  {
    name: 'midterms (letters)',
    sentence: 'my midterm grades',
    agent: output({
      type: 'list', title: 'midterms',
      items: ['algebra', 'history', 'physics'].map((label, i) => row({
        label, value: ['a', 'c', 'b'][i],
        domain: domain({ kind: 'enum', options: ['a', 'b', 'c', 'd', 'f'].map((g) => ({ id: g, label: g.toUpperCase(), glyph: null })) }),
        format: 'letter',
      })),
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'midterms', selected: 0,
      items: ['algebra', 'history', 'physics'].map((label, i) => ({
        id: `i${i}`, label, value: ['a', 'c', 'b'][i],
        domain: { kind: 'enum' as const, options: ['a', 'b', 'c', 'd', 'f'].map((g) => ({ id: g, label: g.toUpperCase() })) },
        format: 'letter',
      })),
    }),
    shows: 'algebra',
  },
  {
    name: 'inbox with a peek',
    sentence: 'my unread email',
    agent: output({
      type: 'list', title: 'inbox',
      items: [
        row({ label: 'priya · invoice', ref: 'm1' }),
        row({ label: 'sam · lunch?', ref: 'm2' }),
      ],
      source: { plugin: 'gmail', tool: 'search', argsJson: '{"query":"is:unread","max":2}', ttlSec: 60 },
      sidebar: {
        hook: { applyTo: null, select: null },
        rows: [panelRow({ label: 'message', open: prose({ title: 'priya · invoice', body: 'The invoice is attached; nothing due until the 30th.' }) })],
      },
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'inbox', selected: 0,
      items: [
        { id: 'i0', label: 'priya · invoice', ref: 'm1' },
        { id: 'i1', label: 'sam · lunch?', ref: 'm2' },
      ],
      source: { plugin: 'gmail', tool: 'search', args: { query: 'is:unread', max: 2 }, ttlSec: 60 },
      sidebar: { rows: [{ label: 'message', open: { title: 'priya · invoice', body: 'The invoice is attached; nothing due until the 30th.' } }] },
    }),
    panel: true,
    peek: 0,
    shows: 'nothing due until the 30th',
  },
  {
    name: 'flashcard deck (a card carries its answer)',
    sentence: 'math flashcards',
    agent: output({
      type: 'list', title: 'maths',
      items: [
        row({ label: 'what is 7 × 8', rows: [panelRow({ label: 'answer', open: prose({ body: '56' }) })] }),
        row({ label: 'what is 12 + 19', rows: [panelRow({ label: 'answer', open: prose({ body: '31' }) })] }),
        row({ label: 'what is 9 × 9', rows: [panelRow({ label: 'answer', open: prose({ body: '81' }) })] }),
      ],
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'maths', selected: 0,
      items: [
        { id: 'i0', label: 'what is 7 × 8', rows: [{ label: 'answer', open: { body: '56' } }] },
        { id: 'i1', label: 'what is 12 + 19', rows: [{ label: 'answer', open: { body: '31' } }] },
        { id: 'i2', label: 'what is 9 × 9', rows: [{ label: 'answer', open: { body: '81' } }] },
      ],
    }),
    panel: true,
    peek: 0,
    shows: '56',
  },
  {
    name: 'flashcard deck (the answer is on the card)',
    sentence: 'quiz me on my times tables',
    agent: output({
      type: 'list', title: 'times tables',
      items: [
        row({ label: 'what is 7 × 8', open: prose({ body: '56', target: 'sidebar' }) }),
        row({ label: 'what is 9 × 6', open: prose({ body: '54', target: 'sidebar' }) }),
      ],
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'times tables', selected: 0,
      items: [
        { id: 'i0', label: 'what is 7 × 8', open: { body: '56', target: 'sidebar' } },
        { id: 'i1', label: 'what is 9 × 6', open: { body: '54', target: 'sidebar' } },
      ],
    }),
    panel: true,
    pose: { op: 'view.open' },
    shows: '56',
  },
  {
    name: 'article (prose)',
    sentence: 'read me the first article about the tunnel',
    agent: output({
      type: 'reader', title: 'tunnel',
      pages: ['The bore runs 1.4 km under the harbour.', 'Work stopped twice: once for water, once for money.'],
    }),
    fixture: designed({
      id: 'w', type: 'reader', title: 'tunnel',
      pages: ['The bore runs 1.4 km under the harbour.', 'Work stopped twice: once for water, once for money.'],
    }),
    shows: 'harbour',
  },
  {
    name: 'email (prose)',
    sentence: 'open the email from priya',
    agent: output({
      type: 'reader', title: 'priya · invoice',
      pages: ['The invoice is attached; nothing due until the 30th.'],
      sidebar: {
        hook: { applyTo: null, select: null },
        rows: [
          panelRow({ label: 'reply', action: gmail('draft_reply', { id: 'm1' }) }),
          panelRow({ label: 'archive', action: gmail('archive', { id: 'm1' }) }),
        ],
      },
    }),
    fixture: designed({
      id: 'w', type: 'reader', title: 'priya · invoice',
      pages: ['The invoice is attached; nothing due until the 30th.'],
      sidebar: {
        rows: [
          { label: 'reply', action: { op: 'plugin.call', plugin: 'gmail', tool: 'draft_reply', args: { id: 'm1' }, confirm: false } },
          { label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: 'm1' }, confirm: false } },
        ],
      },
    }),
    panel: true,
    shows: 'invoice',
  },
  {
    name: 'receipt (prose)',
    sentence: 'the receipt from the corner shop',
    agent: output({
      type: 'reader', title: 'receipt',
      pages: ['sourdough 6.00\nolive oil 11.50\ntomatoes 3.20\n\ntotal 20.70'],
    }),
    fixture: designed({ id: 'w', type: 'reader', title: 'receipt', pages: ['sourdough 6.00\nolive oil 11.50\ntomatoes 3.20\n\ntotal 20.70'] }),
    shows: 'total 20.70',
  },
  {
    name: 'tea (countdown)',
    sentence: 'three minutes for the tea',
    agent: output({ type: 'countdown', title: 'tea', countdownSeconds: 180, figureMode: 'countdown' }),
    fixture: designed({
      id: 'w', type: 'countdown', title: 'tea',
      countdown: { durationSec: 180, endsAt: new Date(now + 180_000).toISOString() },
    }),
    // A figure's number is a frame, not text: the container comparison above holds the digits,
    // and the title band is what carries a readable word here.
    shows: 'tea',
  },
  {
    name: 'stopwatch (figure)',
    sentence: 'start a stopwatch',
    agent: output({ type: 'countdown', title: 'stopwatch', figureMode: 'stopwatch' }),
    fixture: designed({ id: 'w', type: 'countdown', title: 'stopwatch', countdown: { mode: 'stopwatch', stopwatch: { elapsedMs: 0 } } }),
    shows: 'stopwatch',
  },
  {
    name: 'clock (figure)',
    sentence: 'what time is it',
    agent: output({ type: 'countdown', title: 'clock', figureMode: 'clock' }),
    fixture: designed({ id: 'w', type: 'countdown', title: 'clock', countdown: { mode: 'clock' } }),
    shows: 'clock',
  },
  {
    name: 'list with item actions in its sidebar',
    sentence: 'my tasks, with the actions for the one I am on',
    agent: output({
      type: 'list', title: 'tasks',
      items: [
        row({ label: 'renew passport', ref: 't1', value: false, domain: domain({ kind: 'bool' }) }),
        row({ label: 'book dentist', ref: 't2', value: false, domain: domain({ kind: 'bool' }) }),
      ],
      source: { plugin: 'tasks', tool: 'list_tasks', argsJson: '{"list":"L1"}', ttlSec: 60 },
      bindings: [{ gesture: 'press', action: { op: 'item.toggle' } }],
      sidebar: {
        hook: { applyTo: 'main', select: null },
        rows: [
          panelRow({ label: 'done', action: tasks('complete', { id: '$selected.ref' }) }),
          panelRow({ label: 'snooze', action: tasks('list_tasks', { list: 'L1' }) }),
          panelRow({ label: 'archive', action: gmail('archive') }),
        ],
      },
    }),
    fixture: designed({
      id: 'w', type: 'list', title: 'tasks', selected: 0,
      items: [
        { id: 'i0', label: 'renew passport', ref: 't1', value: false, domain: { kind: 'bool' } },
        { id: 'i1', label: 'book dentist', ref: 't2', value: false, domain: { kind: 'bool' } },
      ],
      source: { plugin: 'tasks', tool: 'list_tasks', args: { list: 'L1' }, ttlSec: 60 },
      bindings: { press: { op: 'item.toggle' } },
      sidebar: {
        rows: [
          { label: 'done', action: { op: 'plugin.call', plugin: 'tasks', tool: 'complete', args: { id: '$selected.ref' }, confirm: false } },
          { label: 'snooze', action: { op: 'plugin.call', plugin: 'tasks', tool: 'list_tasks', args: { list: 'L1' }, confirm: false } },
          { label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } },
        ],
      },
    }),
    panel: true,
    shows: 'renew passport',
  },
  {
    name: 'reader with a contents sidebar',
    sentence: 'the long article, with its contents beside it',
    agent: output({
      type: 'reader', title: 'the tunnel',
      pages: ['One: the bore.', 'Two: the water.', 'Three: the money.'],
      sidebar: {
        hook: { applyTo: null, select: 'page' },
        rows: [
          panelRow({ label: 'bore' }),
          panelRow({ label: 'water' }),
          panelRow({ label: 'money' }),
        ],
      },
    }),
    fixture: designed({
      id: 'w', type: 'reader', title: 'the tunnel',
      pages: ['One: the bore.', 'Two: the water.', 'Three: the money.'],
      sidebar: {
        hook: { select: 'page' },
        rows: [{ label: 'bore' }, { label: 'water' }, { label: 'money' }],
      },
    }),
    panel: true,
    shows: 'the bore',
  },
  {
    name: 'figure with presets',
    sentence: 'a focus timer with 5, 15 and 25 minute presets',
    agent: output({
      type: 'countdown', title: 'focus', countdownSeconds: 1500, figureMode: 'countdown',
      sidebar: {
        hook: { applyTo: 'main', select: null },
        rows: [5, 15, 25].map((m) => panelRow({ label: `${m} min`, action: { op: 'timer.set', seconds: m * 60 } })),
      },
    }),
    fixture: designed({
      id: 'w', type: 'countdown', title: 'focus',
      countdown: { durationSec: 1500, endsAt: new Date(now + 1_500_000).toISOString() },
      sidebar: {
        rows: [5, 15, 25].map((m) => ({ label: `${m} min`, action: { op: 'timer.set' as const, seconds: m * 60 } })),
      },
    }),
    panel: true,
    shows: '25 min',
  },
  {
    name: 'figure with timezones',
    sentence: 'a clock with home and Tokyo',
    agent: output({
      type: 'countdown', title: 'clock', figureMode: 'clock',
      sidebar: {
        hook: { applyTo: null, select: 'timezone' },
        rows: [
          panelRow({ label: 'home', value: 'America/Los_Angeles' }),
          panelRow({ label: 'tokyo', value: 'Asia/Tokyo' }),
        ],
      },
    }),
    fixture: designed({
      id: 'w', type: 'countdown', title: 'clock', countdown: { mode: 'clock' },
      sidebar: {
        hook: { select: 'timezone' },
        rows: [
          { label: 'home', value: 'America/Los_Angeles' },
          { label: 'tokyo', value: 'Asia/Tokyo' },
        ],
      },
    }),
    panel: true,
    shows: 'tokyo',
  },
];

describe('a crafted experience survives the agent schema', () => {
  for (const x of EXPERIENCES) {
    it(x.name, () => {
      // The same container set, drawn from the model's output and from the fixture we designed,
      // with the panel (and the peek, where the experience is one) reached the way a press reaches it.
      const press = x.pose ?? (x.peek != null ? { op: 'view.open' as const, row: x.peek } : null);
      const posed = (w: Widget): Widget => (press ? applyOp(w, press).widget! : w);
      const opts = { sidebar: !!x.panel };
      const drawn = containers(posed(authored(x.agent)), opts);
      const wanted = containers(posed(x.fixture), opts);
      expect(drawn).toEqual(wanted);
      // And it is the experience the design language describes, not just two equal mistakes.
      expect(`${pageText(posed(x.fixture), opts)} ${(wanted.list[0]?.itemContainer.itemName ?? []).join(' ')}`)
        .toContain(x.shows);
    });
  }

  it('the inbox peek opens the row\u2019s prose in the panel, from the model\u2019s output', () => {
    const inbox = authored(EXPERIENCES.find((x) => x.name === 'inbox with a peek')!.agent);
    const open = applyOp(inbox, { op: 'view.open', row: 0 }).widget!;
    expect(pageText(open, { sidebar: true })).toContain('nothing due until the 30th');
  });

  it('a preset row sets the duration, from the model\u2019s output', () => {
    const focus = authored(EXPERIENCES.find((x) => x.name === 'figure with presets')!.agent);
    const five = applyOp(focus, { op: 'timer.set', seconds: 300 }, now).widget!;
    expect(five.countdown?.durationSec).toBe(300);
    expect(Date.parse(five.countdown!.endsAt!) - now).toBe(300_000);
  });

  it('drops the column of answers a drafter writes beside its cards, and keeps the deck', () => {
    // The production misdraft: the cards answer themselves, and the same answers are written
    // again as a panel of bare labels ("7 × 8 = 56"). Such a row runs nothing and the schema
    // refuses it, which would cost the whole widget; the deck is the widget the wearer asked
    // for, so the inert rows go and the cards keep their answers.
    const w = authored({
      items: [
        row({ label: '7 × 8', open: prose({ body: '56', target: 'sidebar' }) }),
        row({ label: 'Capital of Japan', open: prose({ body: 'Tokyo', target: 'sidebar' }) }),
      ],
      sidebar: {
        hook: null,
        rows: [panelRow({ label: '7 × 8 = 56' }), panelRow({ label: 'Japan \u2192 Tokyo' })],
      },
    });
    expect(w.sidebar).toBeUndefined();
    expect(w.items?.map((i) => i.label)).toEqual(['7 × 8', 'Capital of Japan']);
    expect(applyOp(w, { op: 'view.open' }).widget!.peek?.itemId).toBe('i0');
  });

  it('drops a panel row that only counts at the panel, and keeps the deck', () => {
    // The other misdraft the real model makes: "Card 1 of 6" as a row whose value is the word
    // "selected". Without a select hook it points nothing and runs nothing, and the schema
    // refuses it, so it would cost the deck it was written beside.
    const w = authored({
      items: [row({ label: '7 × 8', open: prose({ body: '56', target: 'sidebar' }) })],
      sidebar: { hook: null, rows: [panelRow({ label: 'Card 1 of 6', value: 'selected' })] },
    });
    expect(w.sidebar).toBeUndefined();
    expect(w.items?.length).toBe(1);
  });

  it('keeps a bare row under a select hook, which is what a filter row is', () => {
    // The one place a row may carry neither: it points the body's field at its own value (§4.7).
    const w = authored({
      type: 'reader', title: 'notes', pages: ['one', 'two'],
      sidebar: { hook: { applyTo: null, select: 'page' }, rows: [panelRow({ label: 'one', value: 0 }), panelRow({ label: 'two' })] },
    });
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['one', 'two']);
  });

  it('a contents row moves the reader, from the model\u2019s output', () => {
    const article = authored(EXPERIENCES.find((x) => x.name === 'reader with a contents sidebar')!.agent);
    expect(sidebarRows(article).map((r) => r.label)).toEqual(['bore', 'water', 'money']);
  });
});

describe('the schema is the model\u2019s output type, so it is strict', () => {
  it('requires every property, with null for absent', () => {
    // OpenAI strict mode needs every key present: a key the model omits is a capability it
    // cannot express, which is the failure this whole file exists to prevent.
    expect(() => AgentWidgetSchema.parse({ type: 'list', title: 't' })).toThrow();
    expect(() => AgentWidgetSchema.parse({
      type: 'list', title: 't', body: null, pages: null, countdownSeconds: null, figureMode: null,
      items: null, counters: null, bindings: [], menu: null, source: null,
    })).toThrow(); // no sidebar key
  });

  it('names every format the registry draws, and no other', () => {
    // The model may only name a format that exists, and the prompt teaches this menu: the
    // enum in the output type and the registry in formats.ts are one list or they drift.
    const emitted = AgentWidgetSchema.shape.items.unwrap().element.shape.format.unwrap();
    expect([...emitted.options].sort()).toEqual(Object.keys(FORMATS).sort());
  });

  it('refuses a format the registry does not know, rather than dropping it', () => {
    expect(() => output({ items: [row({ label: 'a', value: 1, format: 'sparkline' })] })).toThrow();
  });
});

/**
 * Two rules the drafter is held to at the boundary, both found on the marketing page's wall
 * (widget-types.md §2 and §4.3). The prompt teaches them, the strict output type can express
 * them, and here is what the runtime does with each answer — because a prompt line the harness
 * does not enforce is a hope, not a rule.
 */
describe('the drafter’s own rules, applied as the output becomes a widget', () => {
  it('draws the connection when the drafter says its source is not connected', () => {
    const w = authored({
      type: 'list', title: 'inbox with three unread messages',
      items: [row({ label: 'connect gmail', action: { op: 'plugin.connect', plugin: 'gmail' } })],
      bindings: [{ gesture: 'press', action: { op: 'plugin.connect', plugin: 'gmail' } }],
      source: { plugin: 'gmail', tool: 'search', argsJson: '{"query":"is:unread"}', ttlSec: null },
    });
    expect(w.dataState?.state).toBe('unconnected');
    expect(w.items).toHaveLength(1);
    expect(w.items![0]!.label).toBe('connect gmail');
    expect(w.items![0]!.action).toEqual({ op: 'plugin.connect', plugin: 'gmail' });
    expect(w.bindings.press).toEqual({ op: 'plugin.connect', plugin: 'gmail' });
    // Nothing of what the model also wrote is kept: the row is the whole widget.
    expect(w.body).toBeUndefined();
    expect(w.pages).toBeUndefined();
  });

  it('drops the content a connect row was authored beside, rather than drawing it', () => {
    // A model that writes the connection and an inbox in one answer: the connection wins,
    // because the rows are what it said it cannot have.
    const w = authored({
      type: 'list', title: 'unread mail',
      items: [
        row({ label: 'connect gmail', action: { op: 'plugin.connect', plugin: 'gmail' } }),
        row({ label: 'Unread message 1' }),
      ],
      bindings: [{ gesture: 'press', action: { op: 'plugin.connect', plugin: 'gmail' } }],
      source: { plugin: 'gmail', tool: 'search', argsJson: '{}', ttlSec: null },
    });
    expect(w.items!.map((i) => i.label)).toEqual(['connect gmail']);
  });

  it('binds one gesture per action, keeping the press’s own action whole', () => {
    // The wall's packing tile: press, swipe up and swipe down all bound to item.toggle.
    const packing = authored({
      type: 'checklist', title: 'packing list',
      items: [row({ label: 'Clothes', done: false }), row({ label: 'Wallet', done: false })],
      bindings: [
        { gesture: 'press', action: { op: 'item.toggle' } },
        { gesture: 'swipeUp', action: { op: 'item.toggle' } },
        { gesture: 'swipeDown', action: { op: 'item.toggle' } },
      ],
    });
    expect(packing.bindings).toEqual({ press: { op: 'item.toggle' } });
    // Its ratings tile: two ways to take a point off, and a swipe that repeated the press.
    const ratings = authored({
      type: 'list', title: 'risotto places',
      items: [row({ label: 'Trattoria', value: 0, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips' })],
      bindings: [
        { gesture: 'press', action: { op: 'item.add', delta: 1 } },
        { gesture: 'swipeUp', action: { op: 'item.add', delta: 1 } },
        { gesture: 'swipeDown', action: { op: 'item.add', delta: -1 } },
        { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
      ],
    });
    expect(ratings.bindings).toEqual({ press: { op: 'item.add', delta: 1 }, doublePress: { op: 'item.add', delta: -1 } });
  });

  it('reads two gestures as one when they print the same word, whatever op they use', () => {
    // The drafter's own answer for the same sentence on another run: the press steps the range
    // forward, and `value.prev` takes a point off in a different spelling than `item.add -1`.
    // The band prints `-1` over both, so one of them goes.
    const w = authored({
      type: 'list', title: 'risotto places',
      items: [row({ label: 'place 1', value: 0, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips' })],
      bindings: [
        { gesture: 'press', action: { op: 'value.next' } },
        { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
        { gesture: 'swipeDown', action: { op: 'value.prev' } },
      ],
    });
    expect(w.bindings).toEqual({ press: { op: 'value.next' }, doublePress: { op: 'item.add', delta: -1 } });
    expect(hintText(w, {}, now).match(/-1/g)).toHaveLength(1);
  });

  it('drops a swipe the type’s own default already answers', () => {
    // No double press in the answer at all: the scored list's default fills one, and the swipe
    // that says the same word is the alias nobody needs. This is the run that shipped `↓ -1`
    // beside `2× -1` even with the answer's own duplicates removed.
    const w = authored({
      type: 'list', title: 'risotto places',
      items: [row({ label: 'place 1', value: 0, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips' })],
      bindings: [
        { gesture: 'press', action: { op: 'value.next' } },
        { gesture: 'swipeUp', action: { op: 'value.prev' } },
      ],
    });
    expect(w.bindings).toEqual({ press: { op: 'value.next' }, doublePress: { op: 'item.add', delta: -1 } });
  });

  it('keeps a double press that does something the press cannot', () => {
    const deck = authored({
      type: 'list', title: 'maths',
      items: [row({ label: '7 × 8', open: prose({ body: '56', target: 'sidebar' }) })],
      bindings: [
        { gesture: 'press', action: { op: 'item.open' } },
        { gesture: 'doublePress', action: { op: 'data.refresh' } },
      ],
    });
    expect(deck.bindings.doublePress).toEqual({ op: 'data.refresh' });
  });
});

/**
 * `toWidget` folds an unreadable `argsJson` into `{}`, so the loss is invisible once the widget
 * exists. `readArgs` is the same parse, asked the question the draft path logs: did the drafter's
 * arguments survive? (JON-131: one draft in three kept its filtered rows while its args JSON did
 * not parse, and the widget would have refetched the whole mailbox.)
 */
describe('the source args a drafter wrote, and whether they survived', () => {
  it('reads the object, and answers null for anything that is not one', () => {
    expect(readArgs('{"query":"from:github","max":10}')).toEqual({ query: 'from:github', max: 10 });
    expect(readArgs('')).toBeNull();
    expect(readArgs('{')).toBeNull();
    expect(readArgs('null')).toBeNull();
    expect(readArgs('[]')).toBeNull();
    expect(readArgs('"from:github"')).toBeNull();
  });
});
