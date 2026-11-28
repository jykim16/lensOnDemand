import { describe, expect, it } from 'vitest';
import {
  applyOp, bindingsFor, ItemSchema, renderPage, SIDEBAR, sidebarHost, sidebarIntent, sidebarRows,
  peekOf, SidebarSchema, ViewRefSchema, WidgetSchema, withDefaults, type Widget,
} from './index.js';

/**
 * The sidebar declaring the component it hosts (widget-types.md §3, §4.7): `rows` by
 * default, so every stored widget parses and draws as it did, or `prose` for the panels
 * that are written rather than listed — and a row that opens its prose *into the panel*,
 * the peek, one level deep.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const MESSAGE =
  'Priya: the SOW is signed and back with legal, so the January scoping work is cleared to start. '
  + 'Finance has the invoice and the retainer renewal is queued for the December cycle.';

/** A list whose sidebar offers a peek at the bordered message and one command. */
const inbox = () => widget({
  id: 'm', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'priya · SOW' }, { id: 'b', label: 'anna · review' }],
  sidebar: {
    rows: [
      { label: 'read', open: { title: 'priya', body: MESSAGE } },
      { label: 'archive', action: { op: 'item.toggle' } },
    ],
  },
});

const panelOf = (w: Widget) => {
  const page = renderPage(w, now, 0, { sidebar: true });
  return {
    page,
    list: page.listObject?.find((l) => l.containerName === 'sidebar'),
    text: page.textObject.find((t) => t.containerName === 'sidebar'),
    // The body is whichever container its presenter draws into it: rows are a firmware list
    // here, and a value row would make them text.
    body: page.textObject.find((t) => t.containerName === 'body')?.content
      ?? JSON.stringify(page.listObject?.find((l) => l.containerName === 'body')?.itemContainer),
  };
};

describe('a stored sidebar declares no host', () => {
  const stored = {
    id: 'old', type: 'list', title: 'inbox', bindings: {},
    items: [{ id: 'a', label: 'priya · SOW' }],
    sidebar: { rows: [{ label: 'archive', action: { op: 'item.toggle' } }, { label: 'snooze', action: { op: 'item.toggle' } }] },
  };

  it('parses byte for byte, with no host and no prose added', () => {
    const w = WidgetSchema.parse(stored);
    expect(w.sidebar).toEqual(stored.sidebar);
    expect(JSON.parse(JSON.stringify(w))).toEqual(w);
  });

  it('draws the list it always drew, in the panel’s own rectangle', () => {
    const w = WidgetSchema.parse(stored);
    expect(sidebarHost(w)).toMatchObject({ rows: stored.sidebar.rows });
    const { page, list, text } = panelOf(w);
    expect(text).toBeUndefined();
    expect(list).toMatchObject({
      xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: SIDEBAR.width, height: 2 * SIDEBAR.rowPx,
      containerID: 5, containerName: 'sidebar', isEventCapture: 1,
      itemContainer: { itemCount: 2, itemName: ['archive', 'snooze'], isItemSelectBorderEn: 1 },
    });
    // Three containers as before — title, body, hint — plus the panel, and no fourth band.
    expect(page.containerTotalNum).toBe(4);
  });

  it('draws the same page as a sidebar that says host: rows', () => {
    const said = WidgetSchema.parse({ ...stored, sidebar: { ...stored.sidebar, host: 'rows' } });
    expect(renderPage(said, now, 0, { sidebar: true })).toEqual(renderPage(WidgetSchema.parse(stored), now, 0, { sidebar: true }));
  });
});

describe('a row may open into the sidebar', () => {
  it('routes the press at the panel’s region, not at the body', () => {
    const w = inbox();
    expect(sidebarIntent(w, 0)).toEqual({ peek: { title: 'priya', body: MESSAGE }, row: 0, region: 'sidebar' });
    const open = applyOp(w, { op: 'view.open', target: 'sidebar', row: 0 }, now).widget!;
    expect(open.peek).toEqual({ row: 0, page: 0, region: 'sidebar' });
    // The body is not replaced: this is the panel, and the child stack is untouched.
    expect(open.child).toBeUndefined();
  });

  it('draws the prose in the sidebar’s rectangle and takes the list away', () => {
    const w = inbox();
    const open = applyOp(w, { op: 'view.open', target: 'sidebar', row: 0 }, now).widget!;
    const { list, text, body } = panelOf(open);
    expect(list).toBeUndefined();
    expect(text).toMatchObject({
      xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: SIDEBAR.width, height: SIDEBAR.height,
      containerID: 5, containerName: 'sidebar', isEventCapture: 1, paddingLength: 4,
    });
    expect(text!.content.startsWith('Priya: the SOW is signed')).toBe(true);
    // Opening the peek changes nothing in the body, which is what an overlay means (§3).
    expect(body).toBe(panelOf(w).body);
    expect(renderPage(open, now).textObject[0]!.content).toBe(renderPage(w, now).textObject[0]!.content);
  });

  it('pages inside the panel while the body keeps its own page', () => {
    const w = widget({
      id: 'r', type: 'reader', title: 'invoice', body: MESSAGE.repeat(2), page: 1,
      sidebar: { rows: [{ label: 'notes', open: { body: MESSAGE.repeat(2) } }] },
    });
    // The reader's own double click moved into the panel as a row, so the peek is not row 0.
    const at = sidebarRows(w).findIndex((r) => r.open);
    const open = applyOp(w, { op: 'view.open', target: 'sidebar', row: at }, now).widget!;
    const first = panelOf(open).text!.content;
    const turned = applyOp(open, { op: 'page.next' }, now).widget!;
    expect(turned.peek!.page).toBe(1);
    expect(turned.page).toBe(1); // the body's page is still the one it was on
    expect(panelOf(turned).text!.content).not.toBe(first);
  });

  it('goes back to the panel’s rows on the double click, then out', () => {
    const w = inbox();
    const open = applyOp(w, { op: 'view.open', target: 'sidebar', row: 0 }, now).widget!;
    // The screen answers the peek as prose: press turns the page, the double click is the way out.
    expect(bindingsFor(open)).toMatchObject({ press: { op: 'page.next' }, doublePress: { op: 'view.close', target: 'sidebar' } });
    const back = applyOp(open, bindingsFor(open).doublePress!, now).widget!;
    expect(back.peek).toBeUndefined();
    expect(panelOf(back).list!.itemContainer.itemName).toEqual(['read', 'archive']);
    // And the widget is exactly the one that opened the peek: nothing else moved.
    expect(back).toEqual(w);
    // The second double click is the sidebar's own and closes the panel; a widget with no
    // peek left binds no closers of its own.
    expect(bindingsFor(back).doublePress).toBeUndefined();
  });

  it('is one level deep: a peek cannot open another, and a second open replaces it', () => {
    const two = widget({
      id: 'two', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'priya' }],
      sidebar: {
        rows: [
          { label: 'read', open: { body: MESSAGE } },
          { label: 'notes', open: { body: 'a footnote' } },
          { label: 'archive', action: { op: 'item.toggle' } },
        ],
      },
    });
    const first = applyOp(two, { op: 'view.open', target: 'sidebar', row: 0 }, now).widget!;
    // The panel is showing prose, so its rows are not on glass and nothing there can be pressed.
    expect(sidebarIntent(first, 1)).toBeNull();
    // And an open aimed at the panel again replaces the peek rather than stacking on it.
    const second = applyOp(first, { op: 'view.open', target: 'sidebar', row: 1 }, now).widget!;
    expect(second.peek).toEqual({ row: 1, page: 0, region: 'sidebar' });
    expect(panelOf(second).text!.content.startsWith('a footnote')).toBe(true);
    expect(second.child).toBeUndefined();
  });

  it('opens nothing when the row is a command', () => {
    const w = inbox();
    const result = applyOp(w, { op: 'view.open', target: 'sidebar', row: 1 }, now);
    expect(result.widget!.peek).toBeUndefined();
    // A peek naming a row with no prose to show is refused by the schema, not drawn empty.
    expect(WidgetSchema.safeParse({ ...w, peek: { row: 1 } }).success).toBe(false);
  });

  it('replaces the page instead when the row says so, and still opens one level', () => {
    const w = widget({
      id: 'b', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'priya' }],
      sidebar: {
        rows: [
          { label: 'read', open: { body: MESSAGE } },
          { label: 'open full', open: { body: MESSAGE }, region: 'body' },
        ],
      },
    });
    expect(sidebarIntent(w, 1)).toEqual({ peek: { body: MESSAGE }, row: 1, region: 'body' });
    const opened = applyOp(w, { op: 'view.open', row: 1 }, now).widget!;
    expect(opened.peek).toEqual({ row: 1, page: 0, region: 'body' });
    // A page-region peek is not drawn in the panel: the panel keeps its rows, and the lens
    // replaces the body with the prose the state names.
    expect(panelOf({ ...opened, peek: undefined }).list!.itemContainer.itemName).toEqual(['read', 'open full']);
    expect(peekOf(opened)).toMatchObject({ region: 'body' });
    // The op can override what the row declared, which is what a caller does when it knows better.
    expect(applyOp(w, { op: 'view.open', row: 1, target: 'sidebar' }, now).widget!.peek)
      .toEqual({ row: 1, page: 0, region: 'sidebar' });
    // And closing is the same one op, whichever region the prose went to.
    expect(applyOp(opened, { op: 'view.close', target: 'sidebar' }, now).widget!.peek).toBeUndefined();
  });

  it('keeps a row’s prose to a view, so it cannot carry rows of its own', () => {
    // A ViewRef is prose and nothing else: there is no field on it a second view could hang from.
    // `target` says which rectangle the prose lands in, which is the same prose either way.
    expect(Object.keys(ViewRefSchema.shape).sort()).toEqual(['body', 'pages', 'target', 'title']);
    expect(Object.keys(ItemSchema.shape)).toContain('open');
  });
});

describe('prose arrives as a row that opens, never as a second kind of panel', () => {
  /** A stopwatch whose panel offers its split summary — the summary is a row, not a panel kind. */
  const split = () => widget({
    id: 'run', type: 'countdown', title: 'run',
    countdown: { mode: 'stopwatch', stopwatch: { elapsedMs: 0, laps: [47_000, 98_000] } },
    sidebar: { rows: [{ label: 'summary', open: { body: 'best lap · 0:47\navg · 0:51\ntotal · 2:03' } }] },
  });

  it('keeps the panel rows, so the gesture a summary would have cost stays where it was', () => {
    const w = split();
    // The stopwatch's double press is `timer.lap` and nothing else performs it, so it moved
    // onto the panel's first row: a summary row costs the wearer no gesture at all.
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['lap', 'summary']);
    expect(sidebarIntent(w, 0)).toEqual({ applyTo: 'main', action: { op: 'timer.lap' } });
    const { list, text } = panelOf(w);
    expect(text).toBeUndefined();
    expect(list!.itemContainer.itemName).toEqual(['lap', 'summary']);
  });

  it('draws the summary in the panel’s rectangle once its row is pressed', () => {
    const w = split();
    const open = applyOp(w, { op: 'view.open', target: 'sidebar', row: 1 }, now).widget!;
    const { list, text } = panelOf(open);
    expect(list).toBeUndefined();
    expect(text).toMatchObject({ containerName: 'sidebar', containerID: 5, width: SIDEBAR.width, height: SIDEBAR.height });
    expect(text!.content).toContain('total · 2:03');
    // Title, body and hint are untouched; the peek is a fourth container beside them, and the
    // figure keeps the digits it draws for itself.
    const page = panelOf(open).page;
    expect(page.textObject[0]!.content).toBe(renderPage(w, now).textObject[0]!.content);
    expect(page.containerTotalNum).toBe(renderPage(w, now).containerTotalNum + 1);
    // The countdown's own Reset is still the menu's, which is where it always lived.
    expect(page.menuObject!.menuItems.map((m) => m.itemName)).toEqual(['Save', 'Reset', 'Close']);
  });

  it('has one kind of panel to declare, and no field for another', () => {
    expect(Object.keys(SidebarSchema.shape).sort()).toEqual(['hook', 'rows']);
  });
});

describe('a sidebar the schema refuses', () => {
  const inboxWith = (sidebar: unknown) => ({ id: 'm', type: 'list', title: 'inbox', bindings: {}, items: [{ id: 'a', label: 'x' }], sidebar });
  const row = { label: 'read', open: { body: 'hello' } };
  const act = { label: 'archive', action: { op: 'item.toggle' } };

  it('refuses a row that both acts and peeks, and one that does neither', () => {
    for (const bad of [{ label: 'both', open: { body: 'x' }, action: { op: 'item.toggle' } }, { label: 'neither' }]) {
      const r = WidgetSchema.safeParse(inboxWith({ rows: [bad] }));
      expect(r.success).toBe(false);
      expect(r.error?.issues.map((i) => i.message)).toContain('sidebar row "both" needs an action or an open, and not both'.replace('both', bad.label));
    }
  });

  it('keeps the row cap and the menu’s lifecycle rows', () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ label: `r${i}`, open: { body: 'x' } }));
    expect(WidgetSchema.safeParse(inboxWith({ rows: five })).success).toBe(false);
    const close = WidgetSchema.safeParse(inboxWith({ rows: [row, { label: 'close', action: { op: 'widget.close' } }] }));
    expect(close.error?.issues.map((i) => i.message)).toContain('sidebar row "close" is widget.close: Save, Reset and Close live in the menu, never in a sidebar');
  });
});
