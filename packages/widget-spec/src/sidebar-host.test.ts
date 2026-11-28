import { describe, expect, it } from 'vitest';
import {
  applyOp, renderPage, SIDEBAR, sidebarHook, sidebarHost, sidebarIntent, sidebarRows, utf8Bytes, WidgetSchema, withDefaults, withSidebarSelect,
  type Action, type Widget,
} from './index.js';

/**
 * The sidebar as a host (widget-types.md §3): a component from the same vocabulary in
 * a fixed rectangle, rows from the same item schema, and one declared hook that points
 * an interaction at the body. Opening it is not a state change; an interaction is.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const act = (delta: number): Action => ({ op: 'item.add', delta });
const plugin = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } as const;

const panel = (extra: Record<string, unknown> = {}) => widget({
  id: 'p', type: 'checklist', title: 'groceries',
  items: [
    { id: 'a', label: 'milk' }, { id: 'b', label: 'eggs' }, { id: 'c', label: 'basil' }, { id: 'd', label: 'garlic' },
  ],
  sidebar: { rows: [{ label: 'archive', action: plugin }, { label: 'snooze', action: plugin }, { label: 'next', action: { op: 'page.next' } }] },
  ...extra,
});

const readerWithPanel = (hook: Record<string, unknown>) => widget({
  id: 'r', type: 'reader', title: 'invoice',
  pages: ['the first page of the invoice', 'the second page of the invoice'],
  page: 0,
  sidebar: { rows: [{ label: 'one', action: { op: 'page.prev' } }, { label: 'two', action: { op: 'page.next' } }], hook },
});

/** The body container of a page, whatever kind of container it is. */
const bodyOf = (w: Widget, open = false) => {
  const page = renderPage(w, now, 0, open ? { sidebar: true } : {});
  const text = page.textObject.find((t) => t.containerName === 'body');
  const list = page.listObject?.find((l) => l.containerName === 'body');
  return { text, list };
};

/** The body's rows, whichever host draws them: a firmware list's labels, or the text lines. */
const bodyRows = (w: Widget) => bodyOf(w).list?.itemContainer.itemName ?? bodyOf(w).text!.content.split('\n');

describe('the host is one rectangle and one component', () => {
  it('draws a list in the sidebar’s fixed rectangle, from the same row box as the body', () => {
    const page = renderPage(panel(), now, 0, { sidebar: true });
    const drawn = page.listObject?.find((l) => l.containerName === 'sidebar')!;
    expect(drawn).toMatchObject({ xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: SIDEBAR.width, height: 3 * SIDEBAR.rowPx });
    expect(drawn.containerID).toBe(5);
    expect(drawn.itemContainer.itemName).toEqual(['archive', 'snooze', 'next']);
    expect(drawn.itemContainer.itemCount).toBe(sidebarRows(panel()).length);
  });

  it('caps a sidebar label at the firmware row’s 63 bytes, like any other row', () => {
    const w = panel({
      sidebar: { rows: [{ label: 'ünïcödé '.repeat(12), action: plugin }] },
    });
    const drawn = renderPage(w, now, 0, { sidebar: true }).listObject?.find((l) => l.containerName === 'sidebar')!;
    expect(utf8Bytes(drawn.itemContainer.itemName[0]!)).toBeLessThanOrEqual(63);
  });

  it('is not on the page when the widget has none, even if a caller asks for it', () => {
    const plain = widget({ id: 'q', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'milk' }] });
    const page = renderPage(plain, now, 0, { sidebar: true });
    expect(page.listObject?.some((l) => l.containerName === 'sidebar') ?? false).toBe(false);
    expect(page.containerTotalNum).toBe(3);
    // And the body keeps the border, because nothing opened over it.
    expect(bodyOf(plain, true).text!.isEventCapture).toBe(1);
  });

  it('exposes the rectangle and the hook it will route by', () => {
    const host = sidebarHost(panel())!;
    expect(host.region.width).toBe(SIDEBAR.width);
    expect(host.rows).toHaveLength(3);
    expect(host.hook).toEqual({ applyTo: 'main' });
  });
});

describe('a hook is declared, and only the two exist', () => {
  it('defaults to applying the row to the main widget', () => {
    expect(sidebarHook({ rows: [{ label: 'a', action: act(1) }] })).toEqual({ applyTo: 'main' });
    expect(sidebarIntent(panel(), 1)).toEqual({ applyTo: 'main', action: plugin });
  });

  it('can point a field of the main widget at the row instead', () => {
    const w = readerWithPanel({ select: 'page' });
    expect(sidebarHost(w)!.hook).toEqual({ select: 'page' });
    expect(sidebarIntent(w, 1)).toEqual({ select: 'page', value: 1 });
  });

  it('rejects a third kind of hook, and a field the widget does not have', () => {
    expect(() => readerWithPanel({ select: 'filter' })).toThrow();
    expect(() => readerWithPanel({ applyTo: 'sidebar' })).toThrow();
    expect(() => readerWithPanel({ applyTo: 'main', select: 'page' })).toThrow();
  });

  it('survives the defaults filling rows: the hook is part of the widget, not the drawing', () => {
    const w = widget({
      id: 's', type: 'counter', title: 'score', counters: [{ id: 'c0', label: 'us', value: 1 }, { id: 'c1', label: 'sam', value: 2 }],
      sidebar: { rows: [{ label: 'one', action: plugin }], hook: { applyTo: 'main' } },
    });
    // `withDefaults` moves the type's own double click into the panel; the hook comes back with it.
    expect(withDefaults(w).sidebar?.hook).toEqual({ applyTo: 'main' });
    expect(sidebarRows(withDefaults(w)).map((r) => r.label)).toEqual(['undo', 'one']);
  });
});

describe('opening the sidebar does not change the body', () => {
  /**
   * Everything a body container draws with. The panel takes the rectangle's width away from the
   * body while it is open (§3: it is opaque, and no container can be painted over another), so
   * width and stacking are the rectangles' business — what is compared here is the drawing.
   */
  const ink = (box?: { width: number; zOrderIndex?: number }) => {
    if (!box) return box;
    const { width: _width, zOrderIndex: _z, ...rest } = box;
    return rest;
  };

  for (const make of [() => panel(), () => readerWithPanel({ applyTo: 'main' })]) {
    it('draws the same body with the panel open as closed', () => {
      const w = make();
      const closed = bodyOf(w);
      const open = bodyOf(w, true);
      expect(open.list?.itemContainer).toEqual(closed.list?.itemContainer);
      expect(open.text?.content).toBe(closed.text?.content);
      expect(open.text?.textColor).toBe(closed.text?.textColor);
      expect({ ...ink(open.text), isEventCapture: 0 }).toEqual({ ...ink(closed.text), isEventCapture: 0 });
      expect({ ...ink(open.list), isEventCapture: 0 }).toEqual({ ...ink(closed.list), isEventCapture: 0 });
    });
  }

  it('keeps the title band describing the body, not the panel', () => {
    const w = panel();
    expect(renderPage(w, now, 0, { sidebar: true }).textObject[0]!.content).toBe(renderPage(w, now).textObject[0]!.content);
  });
});

describe('a sidebar interaction moves the main state, and the body re-renders from it', () => {
  it('applies the row’s action to the widget when the hook says applyTo main', () => {
    const before = bodyRows(panel());
    const intent = sidebarIntent(panel(), 0);
    expect(intent).toEqual({ applyTo: 'main', action: plugin });
    // A plugin row changes nothing locally; the contract is that it acts on the widget.
    const w = panel();
    const result = applyOp(w, { op: 'item.toggle' }, now);
    expect(result.widget!.items![0]!.done).toBe(true);
    expect(bodyRows(result.widget!)).not.toEqual(before);
  });

  it('points the declared field at the row when the hook says select', () => {
    const w = readerWithPanel({ select: 'page' });
    const before = bodyOf(w).text!.content;
    const intent = sidebarIntent(w, 1);
    expect(intent).toEqual({ select: 'page', value: 1 });
    const moved = withSidebarSelect(w, 'page', (intent as { value: number }).value);
    expect(moved.page).toBe(1);
    expect(bodyOf(moved).text!.content).toBe('the second page of the invoice');
    expect(bodyOf(moved).text!.content).not.toBe(before);
    // The panel itself is untouched: it keeps its own border where the wearer left it.
    expect(sidebarRows(moved)).toEqual(sidebarRows(w));
  });

  it('clamps a selection to the panel and the widget, so a stale row cannot point past either', () => {
    const w = readerWithPanel({ select: 'page' });
    expect(withSidebarSelect(w, 'page', -3).page).toBe(0);
    expect(withSidebarSelect(w, 'selected', 2).selected).toBe(2);
    // Two rows, so the last place a press can mean is the second one.
    expect(sidebarIntent(w, 99)).toEqual({ select: 'page', value: 1 });
  });

  it('has nothing to route when there is no panel', () => {
    const plain = widget({ id: 'q', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'milk' }] });
    expect(sidebarIntent(plain, 0)).toBeNull();
  });
});
