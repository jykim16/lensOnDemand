import { describe, expect, it } from 'vitest';
import {
  glyph, HINT_SEPARATOR, hintBand, hintText, LIST_ROW_PX, peekWidget, renderPage, rowPoint, SIDEBAR, sidebarOf, sidebarRows,
  withDefaults, WidgetSchema, type Action, type Widget,
} from './index.js';

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const act = (delta: number): Action => ({ op: 'item.add', delta });
const gmail = (tool: string): Action => ({ op: 'plugin.call', plugin: 'gmail', tool, args: {}, confirm: false });

/** A checklist with a sidebar: its type has no default double click, so rows arrive as authored. */
const panel = (rows: { label: string; action: Action }[]) => widget({
  id: 'p', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'milk' }], sidebar: { rows },
});
const labelled = (n: number) => panel(Array.from({ length: n }, (_, i) => ({ label: `row ${i + 1}`, action: act(i + 1) })));

const scoreboard = () => widget({
  id: 's', type: 'counter', title: 'score',
  counters: [{ id: 'c0', label: 'us', value: 3 }, { id: 'c1', label: 'sam', value: 7 }],
  sidebar: { rows: [{ label: 'snooze', action: gmail('archive') }] },
});

const plain = () => widget({ id: 'q', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'milk' }] });

describe('the sidebar is four fixed rows', () => {
  it('takes no double click of its own: the opener is behaviour, not a field', () => {
    // A widget with a sidebar cannot also bind the double click; the schema is the guard.
    expect(() => panel([{ label: 'drop', action: gesture() }])).not.toThrow();
    expect(() => widget({
      id: 'x', type: 'checklist', title: 't', items: [{ id: 'a', label: 'milk' }],
      bindings: { doublePress: { op: 'item.add', delta: -1 } },
      sidebar: { rows: [{ label: 'snooze', action: gmail('archive') }] },
    })).toThrow();
  });

  it('keeps the double click the type would have spent, as the first row', () => {
    const rows = sidebarRows(scoreboard());
    expect(rows.map((r) => r.label)).toEqual(['undo', 'snooze']);
    expect(rows[0]!.action).toEqual({ op: 'counter.undo' });
  });

  it('is no sidebar at all when there is nothing to put in it', () => {
    expect(sidebarOf(plain())).toBeNull();
    expect(sidebarRows(plain())).toEqual([]);
  });

  it('draws four actions as four rows and no more…', () => {
    const rows = sidebarRows(labelled(4));
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.action)).toBe(true);
  });

  it('draws the overflow row it is handed, without minting one of its own', () => {
    // `more…` is data (withDefaults puts it in the fourth row); the renderer draws exactly
    // what the widget carries, so the cap and the drawing cannot drift apart.
    const withMore = panel([
      { label: 'a', action: act(1) }, { label: 'b', action: act(2) }, { label: 'c', action: act(3) },
      { label: 'more…', action: { op: 'sidebar.more' } },
    ]);
    const rows = sidebarRows(withMore);
    expect(rows.map((r) => r.label)).toEqual(['a', 'b', 'c', 'more…']);
    expect(rows[3]!.action).toEqual({ op: 'sidebar.more' });
    const labels = renderPage(withMore, now, 0, { sidebar: true }).listObject?.find((l) => l.containerID === 5)?.itemContainer.itemName;
    expect(labels?.[3]).toBe('more…');
    // A sidebar that is all actions gets no overflow row from the renderer either.
    expect(sidebarRows(labelled(4)).map((r) => r.action?.op)).toEqual(['item.add', 'item.add', 'item.add', 'item.add']);
  });

  it('measures labels into the panel width, keeping whole words', () => {
    const w = panel([
      { label: 'archive everything older than a fortnight', action: gmail('archive') },
      { label: 'next', action: { op: 'page.next' } },
    ]);
    const labels = renderPage(w, now, 0, { sidebar: true }).listObject?.find((l) => l.containerID === 5)?.itemContainer.itemName;
    expect(labels).toHaveLength(2);
    expect(labels?.[0]).toMatch(/…$/);
    expect(labels?.[0]!.length).toBeLessThan('archive everything older than a fortnight'.length);
  });
});

describe('the sidebar draws over the body on the right edge', () => {
  it('is one list container at the fixed rectangle, taking the border from the body', () => {
    const page = renderPage(labelled(3), now, 0, { sidebar: true });
    const drawn = page.listObject?.at(-1);
    expect(drawn).toMatchObject({
      xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: 176,
      height: 3 * LIST_ROW_PX, containerID: 5, isEventCapture: 1,
    });
    expect(SIDEBAR.x + SIDEBAR.width).toBe(576);
    expect(drawn?.itemContainer).toMatchObject({ itemCount: 3, isItemSelectBorderEn: 1 });
    // Nothing underneath dims or stops rendering; the body only stops taking input, so the
    // panel's own border and the wearer's presses both resolve to the row they can see.
    const body = page.textObject.find((t) => t.containerID === 2);
    expect(body?.content.replace(/\s+/g, ' ').trim()).toBe('› ○ milk');
    expect(body?.isEventCapture).toBe(0);
  });

  it('is not on the page while it is closed', () => {
    const page = renderPage(labelled(3), now, 0);
    expect(page.listObject?.some((l) => l.containerID === 5) ?? false).toBe(false);
  });

  it('leaves the title band describing the widget, not the panel', () => {
    const closed = renderPage(labelled(3), now, 0);
    const open = renderPage(labelled(3), now, 0, { sidebar: true });
    expect(open.textObject[0]!.content).toBe(closed.textObject[0]!.content);
  });
});

describe('the band advertises the sidebar the way it advertises a binding', () => {
  it('says 2× actions while it is closed', () => {
    expect(hintText(labelled(2), {}, now)).toContain(`${glyph('doublePress')} actions`);
  });

  it('describes the panel itself while it is open, indicator and all', () => {
    const w = labelled(2);
    const line = hintText(w, { sidebar: true }, now);
    expect(line).toBe([
      `${glyph('swipeUp')} ${glyph('swipeDown')}`, `${glyph('press')} go`, `${glyph('doublePress')} close`,
    ].join(HINT_SEPARATOR));
    // The page indicator keeps its gutter: the band is fitted around it, not over it.
    expect(hintBand(w, { sidebar: true }, now)).toContain(`${glyph('doublePress')} close`);
  });

  it('leaves a widget without a sidebar exactly as it was', () => {
    expect(hintText(plain(), {}, now)).not.toContain('actions');
    expect(hintText(plain(), {}, now)).toContain(`${glyph('press')} check`);
  });
});

function gesture(): Action {
  return { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false };
}

describe('a sidebar can host prose, the same way the drill-in does', () => {
  const ref = {
    title: 'priya · invoice',
    body: 'The invoice for the Q4 retainer is attached and finance has it now, so nothing needs your attention until the third.',
  };
  const withPoint = () => panel([
    { label: 'archive', action: { op: 'item.open' } },
    // The row's `open`/`region` land in the schema with the presenter-side change; until
    // then the lens reads them through rowPoint, which is what this hands it.
    { label: 'peek', action: { op: 'page.next' } } as { label: string; action: Action },
  ]);
  const pointed = () => ({ ...sidebarRows(withPoint())[1]!, open: ref });

  it('reads a row that points, with the panel as its default region', () => {
    expect(rowPoint(pointed())).toMatchObject({ region: 'sidebar' });
    expect(rowPoint(pointed())!.open.body).toContain('Q4 retainer');
    // A row with no viewRef is an action, not a point.
    expect(rowPoint(sidebarRows(withPoint())[0]!)).toBeNull();
  });

  it('takes an explicit body region rather than inferring it', () => {
    const row = { label: 'peek', action: { op: 'page.next' } as Action, open: { body: 'text' }, region: 'body' as const };
    expect(rowPoint(row)?.region).toBe('body');
  });

  it('opens the prose presenter in the panel rectangle, over an untouched body', () => {
    const w = withPoint();
    const peek = peekWidget(w, ref);
    const plain = renderPage(w, now, 0);
    const page = renderPage(w, now, 0, { sidebar: true, sidebarPeek: peek });
    const prose = page.textObject.find((t) => t.containerID === 5);
    expect(prose, 'the panel draws prose, not a list').toBeTruthy();
    expect(prose).toMatchObject({ xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: 176, isEventCapture: 1 });
    expect(prose!.content).toContain('Q4 retainer');
    // One container of each kind, and the body's own box is exactly what it was.
    expect(page.listObject?.some((l) => l.containerID === 5) ?? false).toBe(false);
    expect(plain.listObject?.find((l) => l.containerID === 2)?.itemContainer.itemName)
      .toEqual(page.listObject?.find((l) => l.containerID === 2)?.itemContainer.itemName);
    expect(page.textObject[0]!.content).toBe(plain.textObject[0]!.content);
  });

  it('advertises back, not go, while a peek is open', () => {
    const w = withPoint();
    const peek = peekWidget(w, ref);
    expect(hintText(w, { sidebar: true, sidebarPeek: peek }, now)).toBe([
      `${glyph('swipeUp')} ${glyph('swipeDown')}`, `${glyph('doublePress')} back`,
    ].join(HINT_SEPARATOR));
    // The list level is unchanged, and the press keeps its verb there.
    expect(hintText(w, { sidebar: true }, now)).toContain(`${glyph('press')} go`);
  });
});

describe('a sidebar may not repeat the menu', () => {
  it('refuses a row that repeats a menu row', () => {
    expect(() => widget({
      id: 'r', type: 'checklist', title: 't', items: [{ id: 'a', label: 'milk' }],
      menu: [{ label: 'Archive', action: { op: 'item.open' } }],
      sidebar: { rows: [{ label: 'archive', action: { op: 'item.open' } }] },
    })).toThrow(/repeats a menu row/);
  });
});
