import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  AgentOutputSchema, applyOp, BRIGHTNESS, GLYPHS, hintVerb, isScoredList, TIMES_UP_PULSE, fillParams, INNER_W, matchSaved,
  renderPage, rowToItem, toWidget, withDefaults, WidgetSchema, withSelection,
  type SavedWidget, type Widget,
} from './index.js';

describe('toWidget', () => {
  it('turns a strict agent countdown into a valid widget with a server end time', () => {
    const now = new Date('2026-11-25T12:00:00Z');
    const w = toWidget(
      {
        type: 'countdown', title: 'Pasta', body: null, countdownSeconds: 720, items: null, counters: null,
        bindings: [{ gesture: 'swipeUp', action: { op: 'timer.add', seconds: 60 } }], menu: null, source: null,
      },
      { id: 'w1', now },
    );
    expect(w.countdown?.endsAt).toBe('2026-11-25T12:12:00.000Z');
    expect(w.bindings.swipeUp).toEqual({ op: 'timer.add', seconds: 60 });
  });

  it('maps counter indexes to ids and parses plugin args', () => {
    const w = toWidget(
      {
        type: 'counter', title: 'Score', body: null, countdownSeconds: null, items: null,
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
        { type: 'checklist', title: 'x', body: null, countdownSeconds: null, items: [], counters: null, bindings: [], menu: null, source: null },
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
    expect(page.listObject?.[0]?.itemContainer.itemName).toEqual(['○ milk', '● eggs']);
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
    const names = renderPage(w).listObject![0]!.itemContainer.itemName;
    expect(names[0]).toMatch(/^Ana +0$/);
    expect(names[3]).toMatch(/^Dev +21$/);
    // One column: every row's score ends within a space of the others, inside the row.
    const widest = Math.max(...names.map((n) => getTextWidth(n)));
    for (const row of names) {
      expect(widest - getTextWidth(row)).toBeLessThanOrEqual(6);
      expect(getTextWidth(row)).toBeLessThanOrEqual(INNER_W - 16);
    }
    expect(renderPage(w).textObject.find((t) => t.containerName === 'hint')?.content).toBe('tap +1  ·  2× -1');
  });

  it('draws the scored row on row 1, where the firmware puts its border back', () => {
    // Swipe to Cleo, tap: the rebuild puts the border on row 1, so Cleo has to be the
    // row drawn there or the wearer watches the board jump back to Ana.
    const once = applyOp({ ...four(), selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    expect(once.items?.map((it) => it.value)).toEqual([0, 0, 1, 0]);
    const page = renderPage(once);
    expect(page.itemOrder).toEqual([2, 3, 0, 1]);
    expect(page.listObject![0]!.itemContainer.itemName).toEqual(['Cleo   1', 'Dev  0', 'Ana  0', 'Ben  0']);
    expect(rowToItem(once, 0)).toBe(2);
  });

  it('takes the second tap back off the row the border came back on, not the first player', () => {
    const scored = applyOp({ ...four(), selected: 2 }, { op: 'item.add', delta: 1 }).widget!;
    // The lens reads the border row and sends the item index back for the double tap.
    const border = rowToItem(scored, 0);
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

  it('keeps a label at the 63-byte cap inside the row and still shows its score', () => {
    const long = {
      ...four(),
      items: [
        { id: 'i0', label: 'a label that runs right up to the sixty three byte row limit x', value: 12 },
        { id: 'i1', label: 'Ana', value: 3 },
      ],
    };
    const rows = renderPage(long).listObject![0]!.itemContainer.itemName;
    expect(rows[0]!.endsWith('12')).toBe(true);
    expect(rows[1]!.endsWith('3')).toBe(true);
    for (const row of rows) expect(new TextEncoder().encode(row).length).toBeLessThanOrEqual(63);
  });

  it('lets the agent author one from the strict schema', () => {
    const w = toWidget(
      {
        type: 'list', title: 'Scores', body: null, countdownSeconds: null, counters: null, menu: null, source: null,
        items: [{ label: 'Ana', done: null, ref: null, value: 0 }, { label: 'Ben', done: null, ref: null, value: 0 }],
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
    expect(hintVerb({ op: 'page.prev' })).toBe('back');
  });

  it("keeps the time's-up digits visible", () => {
    expect(TIMES_UP_PULSE.off).toBeGreaterThan(BRIGHTNESS.off);
  });
});
