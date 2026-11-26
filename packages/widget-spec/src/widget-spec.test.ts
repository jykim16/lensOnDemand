import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  AgentOutputSchema, applyOp, BRIGHTNESS, GLYPHS, hintVerb, isScoredList, TIMES_UP_PULSE, fillParams, INNER_W, matchSaved,
  peekOf, renderPage, rowToItem, toWidget, withDefaults, WidgetSchema, withSelection,
  type AgentWidget, type SavedWidget, type Widget,
} from './index.js';

describe('toWidget', () => {
  it('turns a strict agent countdown into a valid widget with a server end time', () => {
    const now = new Date('2026-11-25T12:00:00Z');
    const w = toWidget(
      {
        type: 'countdown', title: 'Pasta', body: null, pages: null, countdownSeconds: 720, figureMode: null, items: null,
        counters: null,
        bindings: [{ gesture: 'swipeUp', action: { op: 'timer.add', seconds: 60 } }], menu: null, source: null, sidebar: null,
      },
      { id: 'w1', now },
    );
    expect(w.countdown?.endsAt).toBe('2026-11-25T12:12:00.000Z');
    expect(w.bindings.swipeUp).toEqual({ op: 'timer.add', seconds: 60 });
  });

  it('maps counter indexes to ids and parses plugin args', () => {
    const w = toWidget(
      {
        type: 'counter', title: 'Score', body: null, pages: null, countdownSeconds: null, figureMode: null, items: null, sidebar: null,
        counters: [{ label: 'me', value: 0 }, { label: 'Sam', value: 0 }],
        bindings: [{ gesture: 'swipeDown', action: { op: 'counter.add', counterIndex: 1, delta: 1 } }],
        menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', argsJson: '{"id":"$selected.ref"}', confirm: true } }],
        source: null,
      },
      { id: 'w2' },
    );
    expect(w.bindings.swipeDown).toEqual({ op: 'counter.add', counterId: 'c1', delta: 1 });
    expect(w.menu?.[0]?.action).toMatchObject({ args: { id: '$selected.ref' } });
  });

  it('rejects a checklist with no items', () => {
    expect(() =>
      toWidget(
        { type: 'checklist', title: 'x', body: null, pages: null, countdownSeconds: null, figureMode: null, items: [], counters: null, bindings: [], menu: null, source: null, sidebar: null },
        { id: 'w3' },
      ),
    ).toThrow();
  });

  it('agent output schema converts to JSON schema with every property required', async () => {
    const { z } = await import('zod');
    const json = z.toJSONSchema(AgentOutputSchema) as { required: string[]; properties: Record<string, unknown> };
    expect(json.required.sort()).toEqual(Object.keys(json.properties).sort());
  });
});

describe('the panel the drafter may author', () => {
  /** The strict shape the model fills: every key present, null for absent. */
  const deck = (sidebar: AgentWidget['sidebar']) => ({
    type: 'list' as const,
    title: 'Math cards',
    body: null,
    pages: null,
    countdownSeconds: null,
    figureMode: null,
    items: [
      { label: '7 × 8', done: null, ref: null, value: null, domain: null, format: null, open: null, action: null, rows: null },
      { label: '9 × 6', done: null, ref: null, value: null, domain: null, format: null, open: null, action: null, rows: null },
    ],
    counters: null,
    bindings: [],
    sidebar,
    menu: null,
    source: null,
  });

  it('turns a deck\'s answer rows into a panel that draws and peeks', () => {
    const w = withDefaults(toWidget(deck({
      rows: [
        { label: 'card 1', open: { title: '7 × 8', body: '56', pages: null, target: null }, action: null, region: null, value: null },
        { label: 'card 2', open: { title: '9 × 6', body: null, pages: null, target: null }, action: null, region: null, value: null },
        { label: 'card 2', open: { title: '9 × 6', body: '54', pages: ['54', 'six nines are 54'], target: null }, action: null, region: null, value: null },
      ],
      hook: null,
    }), { id: 'w-deck' }));

    // The row that said nothing opens nothing, so it is not a row the wearer presses for silence.
    expect(w.sidebar?.rows).toEqual([
      { label: 'card 1', open: { title: '7 × 8', body: '56' } },
      { label: 'card 2', open: { title: '9 × 6', body: '54', pages: ['54', 'six nines are 54'] } },
    ]);
    // The rows reach the glass: the panel is drawn from the widget's own state.
    const panel = renderPage(w, 0, 0, { sidebar: true });
    expect(panel.listObject?.at(-1)?.itemContainer.itemName).toEqual(['card 1', 'card 2']);
    // And a press on a row opens its answer into the panel, which draws the prose place of the rows.
    const peeked = applyOp(w, { op: 'view.open', target: 'sidebar', row: 1 }).widget!;
    expect(peeked.peek).toEqual({ row: 1, page: 0, region: 'sidebar' });
    expect(peekOf(peeked)?.widget.body).toBe('54');
    const opened = renderPage(peeked, 0, 0, { sidebar: true });
    expect(opened.textObject.find((t) => t.containerName === 'sidebar')?.content).toContain('54');
  });

  it('leaves a widget with no sidebar exactly as it was', () => {
    const w = toWidget(deck(null), { id: 'w-plain' });
    expect(w.sidebar).toBeUndefined();
    expect(w).toEqual({
      id: 'w-plain', type: 'list', title: 'Math cards', bindings: { press: { op: 'item.open' } }, selected: 0,
      items: [{ id: 'i0', label: '7 × 8' }, { id: 'i1', label: '9 × 6' }],
      start: { items: [{ id: 'i0', label: '7 × 8' }, { id: 'i1', label: '9 × 6' }], selected: 0 },
    });
  });

  it('keeps the double click the panel needs, and drops a binding the model wrote for it', () => {
    const w = withDefaults(toWidget({
      ...deck({ hook: null, rows: [{ label: 'card 1', open: { title: null, body: '56', pages: null, target: null }, action: null, region: null, value: null }] }),
      bindings: [{ gesture: 'doublePress', action: { op: 'page.next' } }],
    }, { id: 'w-dp' }));
    expect(w.bindings.doublePress).toBeUndefined();
    expect(w.sidebar?.rows).toEqual([{ label: 'card 1', open: { body: '56' } }]);
    // With the default double click gone, nothing inventoried a row the deck never authored.
    expect(WidgetSchema.parse(w).sidebar?.rows).toEqual(w.sidebar?.rows);
  });

  it('keeps four rows at most, the panel\'s own cap', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      label: `card ${i + 1}`, open: { title: null, body: `a${i}`, pages: null, target: null }, action: null, region: null, value: null,
    }));
    const w = toWidget(deck({ hook: null, rows }), { id: 'w-cap' });
    expect(w.sidebar?.rows.map((r) => r.label)).toEqual(['card 1', 'card 2', 'card 3', 'card 4']);
  });

  it('still parses a stored widget written before the panel existed', () => {
    const stored = {
      id: 'old', type: 'list', title: 'Inbox', bindings: {},
      items: [{ id: 'i0', label: 'Priya: invoice', ref: 'm1' }],
      start: {},
    };
    const parsed = WidgetSchema.parse(stored);
    expect(parsed.sidebar).toBeUndefined();
    expect(withDefaults(parsed).sidebar).toBeUndefined();
    expect(withDefaults(parsed).bindings.press).toEqual({ op: 'item.open' });
  });
});

describe('renderPage', () => {
  it('fits every widget in three containers with one event capture', () => {
    const w = withDefaults(WidgetSchema.parse({
      id: 'w', type: 'checklist', title: 'Groceries', bindings: {},
      items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }],
    }));
    const page = renderPage(w);
    expect(page.containerTotalNum).toBe(3);
    const captures = [...page.textObject, ...(page.listObject ?? [])].filter((c) => c.isEventCapture === 1);
    expect(captures).toHaveLength(1);
    // A checklist's rows are value rows, so the body is text with our own mark, not a list.
    expect(page.listObject).toBeUndefined();
    const rows = page.textObject.find((t) => t.containerName === 'body')!.content.split('\n');
    expect(rows.map((r) => r.replace(/\s+/g, ' ').trim())).toEqual(['› ● eggs', '○ milk']);
    expect(page.menuObject?.menuItems.at(-1)?.itemName).toBe('Close');
  });

  it('shows the countdown time', () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    const w = WidgetSchema.parse({
      id: 'w', type: 'countdown', title: 'Tea', bindings: {},
      countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 600 },
    });
    // The minutes are the image; the band under it carries the seconds.
    expect(renderPage(w, now).textObject[1]?.content).toContain(':42');
    expect(renderPage(w, now, 0, { digits: 'text' }).textObject[1]?.content).toContain('08:42');
  });
});

describe('scored lists', () => {
  const four = (): Widget => withDefaults(WidgetSchema.parse({
    id: 's', type: 'list', title: 'Scores', bindings: {},
    items: ['Ana', 'Ben', 'Cleo', 'Dev'].map((label, i) => ({ id: `i${i}`, label, value: 0 })),
    selected: 0,
  }));

  it('keeps a stored widget with no item values valid', () => {
    const old = WidgetSchema.parse({
      id: 'o', type: 'list', title: 'Inbox', bindings: {},
      items: [{ id: 'i0', label: 'Priya: invoice', ref: 'm1' }, { id: 'i1', label: 'Sam: standup' }],
    });
    expect(old.items?.[0]?.value).toBeUndefined();
    expect(withDefaults(old).bindings.press).toEqual({ op: 'item.open' });
  });

  it('adds to the selected player only, through a JSON round trip', () => {
    const stored = JSON.stringify(four());
    const w = WidgetSchema.parse(JSON.parse(stored));
    expect(w.bindings.press).toEqual({ op: 'item.add', delta: 1 });
    expect(w.bindings.doublePress).toEqual({ op: 'item.add', delta: -1 });

    const once = applyOp({ ...w, selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    expect(once.items?.map((it) => it.value)).toEqual([0, 0, 1, 0]);
    const twice = applyOp({ ...once, selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    expect(twice.items?.map((it) => it.value)).toEqual([0, 0, 2, 0]);
    expect(WidgetSchema.parse(JSON.parse(JSON.stringify(twice))).items?.[2]?.value).toBe(2);
  });

  it('takes one back with the other delta, and undoes it on the ring', () => {
    const w = { ...four(), selected: 3 };
    const down = applyOp(w, { op: 'item.add', delta: -1 }).widget!;
    expect(down.items?.[3]?.value).toBe(-1);
    const undone = applyOp(down, { op: 'counter.undo' }).widget!;
    expect(undone.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
  });

  it('draws one score column that lines up, and says what the taps do', () => {
    const w = { ...four(), items: four().items!.map((it, i) => ({ ...it, value: i * 7 })) };
    // Score rows change a value in place, so they are a text body: the cell leads, the
    // label follows, and the border is our own mark on the row the wearer is on.
    const body = renderPage(w).textObject.find((t) => t.containerName === 'body')!;
    const lines = body.content.split('\n');
    expect(body.content).toContain('Ana');
    const flat = (line: string) => line.replace(/\s+/g, ' ');
    // A score is a value compared across rows, so the label leads and the score sits
    // right-aligned at the row's end (§4.3).
    expect(flat(lines[0]!)).toBe('› Ana 0');
    expect(flat(lines[3]!).trim()).toBe('Dev 21');
    for (const line of lines) expect(getTextWidth(line)).toBeLessThanOrEqual(INNER_W);
    // Every score's right edge sits on the same column, within one space.
    const ends = lines.map((line) => getTextWidth(line));
    for (const end of ends) expect(Math.abs(end - ends[0]!)).toBeLessThanOrEqual(getTextWidth(' '));
    expect(renderPage(w).textObject.find((t) => t.containerName === 'hint')?.content).toBe('tap +1  ·  2× -1');
  });

  it('leaves the score row exactly where it was, on the border and in the list', () => {
    // Swipe to Cleo, tap. The value changes in place, so nothing rebuilds and nothing
    // reorders: Cleo's row is still row 3 and the border is still on it.
    const once = applyOp({ ...four(), selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    expect(once.items?.map((it) => it.value)).toEqual([0, 0, 1, 0]);
    const page = renderPage(once);
    expect(page.itemOrder).toEqual([0, 1, 2, 3]);
    const cleo = page.textObject.find((t) => t.containerName === 'body')!.content.split('\n')[2]!;
    expect(cleo.replace(/\s+/g, ' ')).toBe('› Cleo 1');
    expect(rowToItem(once, 0)).toBe(0);
  });

  it('takes the second tap back off the row the border is on, not the first player', () => {
    const scored = applyOp({ ...four(), selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    // The lens sends the row the wearer is on, and the shared layer resolves it to the item.
    const border = rowToItem(scored, scored.selected ?? 0);
    const back = applyOp(withSelection(scored, border), { op: 'item.add', delta: -1 }).widget!;
    expect(back.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
    expect(withSelection(scored, border).selected).toBe(2);
  });

  it('leaves an unscored list in the order it was given', () => {
    const inbox = withDefaults(WidgetSchema.parse({
      id: 'ib', type: 'list', title: 'Inbox', bindings: {}, selected: 1,
      items: [{ id: 'i0', label: 'Priya: invoice' }, { id: 'i1', label: 'Sam: standup' }],
    }));
    expect(renderPage(inbox).itemOrder).toEqual([0, 1]);
    expect(isScoredList(inbox)).toBe(false);
  });

  it('keeps the number whole beside a long label, on one row', () => {
    const long = {
      ...four(),
      items: [
        { id: 'i0', label: 'a label that runs well past the column it was given and keeps going', value: 12 },
        { id: 'i1', label: 'Ana', value: 3 },
      ],
    };
    const rows = renderPage(long).textObject.find((t) => t.containerName === 'body')!.content.split('\n');
    // The label leads and the count sits whole at the row's end; nothing wraps to a second line.
    expect(rows[0]!.replace(/\s+/g, ' ')).toMatch(/^› a label/);
    expect(rows[0]!.replace(/\s+/g, ' ')).toMatch(/ 12$/);
    expect(rows[1]!.replace(/\s+/g, ' ').trim()).toBe('Ana 3');
    for (const row of rows) expect(getTextWidth(row)).toBeLessThanOrEqual(INNER_W);
  });

  it('lets the agent author one from the strict schema', () => {
    const w = toWidget(
      {
        type: 'list', title: 'Scores', body: null, pages: null, countdownSeconds: null, figureMode: null, counters: null,
        menu: null, source: null, sidebar: null,
        items: [
          { label: 'Ana', done: null, ref: null, value: 0, domain: null, format: null, open: null, action: null, rows: null },
          { label: 'Ben', done: null, ref: null, value: 0, domain: null, format: null, open: null, action: null, rows: null },
        ],
        bindings: [
          { gesture: 'press', action: { op: 'item.add', delta: 1 } },
          { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
        ],
      },
      { id: 'sa' },
    );
    expect(w.items?.map((it) => it.value)).toEqual([0, 0]);
    expect(withDefaults(w).bindings.doublePress).toEqual({ op: 'item.add', delta: -1 });
  });
});

describe('saved widgets', () => {
  const pasta: SavedWidget = {
    id: 's1', name: 'pasta timer', triggers: ['start pasta'], description: 'pasta countdown', version: 1,
    params: [{ name: 'seconds', type: 'number', default: 720 }],
    spec: { type: 'countdown', title: 'Pasta', bindings: {}, countdown: { endsAt: '1970-01-01T00:00:00Z', durationSec: { $param: 'seconds' } } },
  };

  it('fast path matches a name and fills a number', () => {
    const m = matchSaved('Pasta timer 540', [pasta]);
    expect(m?.params).toEqual({ seconds: 540 });
    expect(matchSaved('emails from Priya', [pasta])).toBeNull();
  });

  it('fills params with defaults', () => {
    expect(fillParams(pasta, 'w9').countdown?.durationSec).toBe(720);
  });
});

describe('lens style', () => {
  it('only uses glyphs the G2 font has', () => {
    const missing = getTextWidth('\u2713');
    for (const { glyph } of Object.values(GLYPHS)) {
      for (const ch of glyph) if (ch > '\u007f') expect(getTextWidth(ch), glyph).toBeGreaterThan(missing);
    }
  });

  it('names one verb per op', () => {
    expect(hintVerb({ op: 'timer.add', seconds: 60 })).toBe('+1m');
    expect(hintVerb({ op: 'timer.add', seconds: -30 })).toBe('-30s');
    expect(hintVerb({ op: 'counter.add', counterId: 'a', delta: 1 })).toBe('+1');
    expect(hintVerb({ op: 'page.prev' })).toBe('prev');
  });

  it("keeps the time's-up digits visible", () => {
    expect(TIMES_UP_PULSE.off).toBeGreaterThan(BRIGHTNESS.off);
  });
});
