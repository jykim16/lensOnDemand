import { LIFECYCLE_LABELS } from '../lens-style.js';
import type { Action, Widget } from '../schema.js';
import { componentFor, view } from './components.js';
import { hintBandBox, pageIndicatorFor, titleBand } from './chrome.js';
import type { ImageBox, LensPage, ListBox, MenuRow, PageOptions, Region, TextBox } from './regions.js';
import { REGIONS } from './regions.js';
import { itemOrder } from './list.js';
import { peekOf, sidebarComponent, sidebarOf } from './sidebar.js';

/**
 * Page assembly (widget-types.md §1, §5): pick a component for the type, hand each
 * component its region, and put the containers in one page. Today's template is the
 * three bands plus the sidebar overlay, so the output is exactly today's — adding a
 * second body region or a corner is a change to this file, not to a renderer.
 */

/**
 * Save, Reset, Close: always present, always in this order, always last three.
 * Close is last so a reflex menu-press-then-click cannot close the widget, and
 * there are no headers, because the panel's menu is a flat list. The labels are
 * lens-style.ts's, so the menu and the hint band spell them the same way.
 */
export const LIFECYCLE_ROWS: readonly MenuRow[] = [
  { label: LIFECYCLE_LABELS[0], action: { op: 'widget.save' } },
  { label: LIFECYCLE_LABELS[1], action: { op: 'widget.reset' } },
  { label: LIFECYCLE_LABELS[2], action: { op: 'widget.close' } },
];

/** The menu as data: the widget's own rows in widget.menu order, then Save, Reset, Close. */
export function menuRows(w: Widget): MenuRow[] {
  return [...(w.menu ?? []).map((m) => ({ label: m.label, action: m.action })), ...LIFECYCLE_ROWS];
}

/** True for the three lifecycle ops, which act on the widget rather than on its content. */
export function isLifecycle(action: Action): boolean {
  return action.op === 'widget.save' || action.op === 'widget.reset' || action.op === 'widget.close';
}

/** The body's text, drawn by its component into today's body region. */
export function bodyText(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): string {
  return componentFor(w).draw(REGIONS.body, view(w, now, clockOffsetMs, opts)).text?.content ?? '';
}

/** Two half-open rectangles share at least one pixel. */
function sharesPixels(a: { xPosition: number; yPosition: number; width: number; height: number }, b: Region): boolean {
  return a.xPosition < b.x + b.width && a.xPosition + a.width > b.x
    && a.yPosition < b.y + b.height && a.yPosition + a.height > b.y;
}

/**
 * The panel is opaque to the body (widget-types.md §3), and no SDK container carries a
 * background, an alpha or a fill, so the panel cannot be painted over the body: it takes the
 * room instead. Every container that would share a pixel with the panel keeps the content it
 * built at the full width and stops where the panel starts, and the firmware clips what runs
 * past the container's edge — the tail of a long row, or a figure's digits. This is the one
 * place the mechanism lives: a firmware that clips at the region, or a body built narrow from
 * the start, is a change here and nowhere else.
 */
function stopAtPanel(box: { xPosition: number; width: number }): void {
  box.width = Math.min(box.width, REGIONS.sidebar.x - box.xPosition);
}

/**
 * Every container's place in the stacking order (the SDK's `z_order_index`). The SDK refuses a
 * page where only some containers carry one, so all of them get it, in the order the page draws
 * them and with the panel last: the panel shares a rectangle with the body it stops, and the
 * one thing that must not be left to array order is that the panel is the one on top.
 */
function stack(page: LensPage): void {
  const inPanel = (box: { containerID: number }): boolean => box.containerID === REGIONS.sidebar.containerID;
  const body = [
    ...page.textObject.filter((box) => !inPanel(box)),
    ...(page.listObject ?? []).filter((box) => !inPanel(box)),
    ...(page.imageObject ?? []),
  ];
  const panel = [
    ...page.textObject.filter(inPanel),
    ...(page.listObject ?? []).filter(inPanel),
    ...(page.imageObject ?? []).filter(inPanel),
  ];
  [...body, ...panel].forEach((box, z) => { box.zOrderIndex = z; });
}

/**
 * One page: the title band, the type's component in the body region, and the hint band
 * with the gutter the component's own overflow dictates. No SDK import: the containers
 * are plain objects in the host's property shape.
 */
export function renderPage(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): LensPage {
  const state = view(w, now, clockOffsetMs, opts);
  const component = componentFor(w);
  const body = component.draw(REGIONS.body, state);
  const page: LensPage = {
    containerTotalNum: 0,
    textObject: [
      titleBand(REGIONS.title, state),
      ...(body.text ? [body.text] : []),
      hintBandBox(REGIONS.hint, state, pageIndicatorFor(component, state, REGIONS.body)),
    ],
    menuMap: {},
    itemOrder: itemOrder(w),
  };
  if (body.list) page.listObject = [body.list];
  if (body.image) page.imageObject = [body.image];

  // A card's own prose can put the panel on glass with no rows behind it (the deck, §4.7), so the
  // panel is drawn when it has rows or when a peek in its own region is what the wearer is reading.
  const statePeek = peekOf(w);
  if (opts.sidebar && (sidebarOf(w) || opts.sidebarPeek || statePeek?.region === 'sidebar')) {
    // The overlay draws above the body and takes the border while it is open; the body
    // keeps rendering to its left, with nothing dimmed and nothing re-laid, because
    // opening a panel is not a state change (widget-types.md §3).
    for (const box of page.textObject) if (box.containerID === REGIONS.body.containerID) box.isEventCapture = 0;
    if (page.listObject?.[0]) page.listObject[0].isEventCapture = 0;
    // Nothing may be drawn in two places: the panel takes its rectangle from whatever was under
    // it rather than sharing it (widget-types.md §3).
    const under: (TextBox | ListBox | ImageBox)[] = [
      ...page.textObject, ...(page.listObject ?? []), ...(page.imageObject ?? []),
    ];
    for (const box of under) {
      if (box.containerID === REGIONS.sidebar.containerID || !sharesPixels(box, REGIONS.sidebar)) continue;
      stopAtPanel(box);
    }
    // The panel hosts one component: its rows, or the prose a row opened into it (§4.7). The
    // peek comes from the widget's own state, so the drawing follows the state; `sidebarPeek`
    // is an override for a caller already holding the projected widget. A peek a row asked to
    // put on the *page* is not drawn here — it replaces the body, which is the lens's render.
    const peek = opts.sidebarPeek ?? (statePeek?.region === 'sidebar' ? statePeek.widget : null);
    const panel = sidebarComponent(REGIONS.sidebar, state, peek);
    if (panel.list) page.listObject = [...(page.listObject ?? []), panel.list];
    if (panel.text) page.textObject = [...page.textObject, panel.text];
  }
  page.containerTotalNum = page.textObject.length + (page.listObject?.length ?? 0) + (page.imageObject?.length ?? 0);
  stack(page);

  const rows = menuRows(w);
  if (opts.menu !== false && rows.length) {
    page.menuObject = { menuItems: rows.map((row, i) => ({ itemName: row.label, itemID: i + 1 })) };
    rows.forEach((row, i) => { page.menuMap[i + 1] = row; });
  }
  return page;
}
