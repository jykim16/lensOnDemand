import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  AgentOutputSchema, BRIGHTNESS, GLYPHS, hintVerb, TIMES_UP_PULSE, fillParams, matchSaved, renderPage, toWidget, withDefaults, WidgetSchema,
  type SavedWidget,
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
