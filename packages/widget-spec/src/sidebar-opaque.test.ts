import { describe, expect, it } from 'vitest';
import { getTextWidth } from '@evenrealities/pretext';
import {
  CANVAS, drawLensPage, IDS, LENS_TYPE, REGIONS, renderPage, SIDEBAR, withDefaults, WidgetSchema,
  type Action, type LensPage, type Widget,
} from './index.js';

/**
 * The panel is opaque (widget-types.md §3). No SDK container carries a background, so the
 * panel cannot be painted over the body: it takes the body's right 176 px instead, and the
 * firmware clips the body's containers at the panel's edge. Two texts in one place is the
 * defect these tests exist for, so they assert both halves of it — the rectangles never
 * intersect, and the pixels the panel owns are the panel's alone.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

/** The row from the demo film, at 0:32: the body's ink reaches past where the panel starts. */
const LONG_ROW = 'GitHub — [lensOnDemand] pull request #84 merged';

const act = (delta: number): Action => ({ op: 'item.add', delta });

const inbox = (label = LONG_ROW) => widget({
  id: 'i', type: 'list', title: 'inbox',
  items: [{ id: 'a', label }, { id: 'b', label: 'Priya · SOW' }],
  sidebar: { rows: [{ label: 'archive', action: act(1) }, { label: 'snooze', action: act(-1) }] },
});

const page = (w: Widget, open: boolean) => renderPage(w, now, 0, open ? { sidebar: true } : {});

/** A countdown with its panel: the other case where two things want one rectangle. */
const timer = () => widget({
  id: 't', type: 'countdown', title: 'pasta',
  countdown: { endsAt: '2026-11-25T12:10:00Z', durationSec: 720 },
  sidebar: { rows: [{ label: 'five min', action: { op: 'timer.set', seconds: 300 } }, { label: 'pause', action: { op: 'timer.pause' } }] },
});

/** Every container a page draws, as a rectangle and the id of the region it was asked to fill. */
function boxes(p: ReturnType<typeof renderPage>) {
  return [
    ...p.textObject.map((b) => ({ ...b, kind: 'text' })),
    ...(p.listObject ?? []).map((b) => ({ ...b, kind: 'list' })),
    ...(p.imageObject ?? []).map((b) => ({ ...b, kind: 'image' })),
  ];
}
const inBody = (b: { containerID: number }) => b.containerID === IDS.body;
const inPanel = (b: { containerID: number }) => b.containerID === IDS.sidebar;

describe('the panel takes its room from the body, it does not share it', () => {
  it('stops every body container at the panel’s edge while the panel is open', () => {
    const open = page(inbox(), true);
    const body = boxes(open).filter(inBody);
    expect(body.length).toBeGreaterThan(0);
    for (const box of body) {
      expect(box.xPosition + box.width, `${box.kind} ${box.containerName} reaches into the panel`).toBeLessThanOrEqual(SIDEBAR.x);
      expect(box.xPosition).toBe(0);
    }
    // The body is not clipped narrower than it has to be: it is exactly the panel's left edge.
    expect(body[0]!.width).toBe(SIDEBAR.x);
  });

  it('keeps the panel’s own containers in the panel’s rectangle', () => {
    const open = page(inbox(), true);
    const panel = boxes(open).filter(inPanel);
    expect(panel.map((b) => b.kind)).toEqual(['list']);
    expect(panel[0]).toMatchObject({ xPosition: SIDEBAR.x, width: SIDEBAR.width });
  });

  it('has no body container whose ink can land under the panel', () => {
    const open = page(inbox(), true);
    const panelRect = REGIONS.sidebar;
    for (const box of boxes(open).filter(inBody).filter((b) => b.kind !== 'image')) {
      const overlaps = box.xPosition < panelRect.x + panelRect.width
        && box.xPosition + box.width > panelRect.x
        && box.yPosition < panelRect.y + panelRect.height
        && box.yPosition + box.height > panelRect.y;
      expect(overlaps, `${box.kind} ${box.containerName} overlaps the panel`).toBe(false);
    }
  });

  it('stacks the panel above everything under it, and numbers every container', () => {
    // The SDK refuses a page where only some containers carry a z_order_index, so they all do.
    for (const open of [false, true]) {
      const drawn = boxes(page(inbox(), open));
      const zs = drawn.map((b) => b.zOrderIndex!);
      expect(zs.every((z) => typeof z === 'number')).toBe(true);
      expect(new Set(zs).size).toBe(zs.length);
      if (open) expect(Math.max(...zs)).toBe(drawn.filter(inPanel)[0]!.zOrderIndex);
    }
  });

  it('gives the body its full width back when the panel closes, with the row whole', () => {
    const closed = page(inbox(), false);
    const body = boxes(closed).filter(inBody);
    for (const box of body) expect(box.width).toBe(CANVAS.width);
    const rows = closed.listObject!.filter(inBody)[0]!.itemContainer.itemName;
    expect(rows[0]).toBe(LONG_ROW);
    // And the row it holds is wider than the room it gets while the panel is open: this is the
    // clipping the panel's edge costs, so it cannot be the row being fitted, it is the rectangle.
    expect(getTextWidth(LONG_ROW)).toBeGreaterThan(SIDEBAR.x);
  });

  it('stops a figure’s digits at the panel too: an image is a container like any other', () => {
    const closed = page(timer(), false).imageObject!.find((b) => b.containerID === IDS.digits)!;
    const open = page(timer(), true).imageObject!.find((b) => b.containerID === IDS.digits)!;
    expect(closed.xPosition + closed.width).toBeGreaterThan(REGIONS.sidebar.x);
    expect(open.xPosition + open.width).toBeLessThanOrEqual(REGIONS.sidebar.x);
    // Clipped, not rescaled: the buffer the figure drew keeps its own pixels.
    expect(open.data.length).toBe(closed.data.length);
    expect(open.height).toBe(closed.height);
  });

  it('never lets two containers share a pixel, on any page that has a panel', () => {
    const widgets = [inbox(), timer(), widget({
      id: 'r', type: 'reader', title: 'invoice',
      pages: ['the first page of the invoice, long enough to fill the body band and then some', 'the second page'],
      sidebar: { rows: [{ label: 'next', action: { op: 'page.next' } }] },
    })];
    for (const w of widgets) {
      const drawn = boxes(page(w, true));
      for (let i = 0; i < drawn.length; i++) {
        for (let j = i + 1; j < drawn.length; j++) {
          const a = drawn[i]!;
          const b = drawn[j]!;
          const shares = a.xPosition < b.xPosition + b.width && a.xPosition + a.width > b.xPosition
            && a.yPosition < b.yPosition + b.height && a.yPosition + a.height > b.yPosition;
          expect(shares, `${a.kind} ${a.containerName} overlaps ${b.kind} ${b.containerName}`).toBe(false);
        }
      }
    }
  });
});

/**
 * A canvas that lays ink down where the preview draws it and can be read back, so a test can
 * ask the question the defect asks: which pixels are lit inside the panel's rectangle. It is a
 * rasteriser, not a recorder: fills, glyph boxes, clips and transforms all land in a buffer, so
 * a drawing that overlaps shows up as overlap.
 */
function readbackCanvas() {
  const width = CANVAS.width;
  const height = CANVAS.height;
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const ink = new Uint8Array(width * height);
  let clip: Rect = { x0: 0, y0: 0, x1: width, y1: height };
  let matrix = { a: 1, d: 1, e: 0, f: 0 };
  const saved: { clip: Rect; matrix: typeof matrix }[] = [];
  let path: Rect = { x0: width, y0: height, x1: -1, y1: -1 };
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';

  const mapX = (x: number) => x * matrix.a + matrix.e;
  const mapY = (y: number) => y * matrix.d + matrix.f;
  const set = (x: number, y: number, on: boolean) => {
    if (x < clip.x0 || x >= clip.x1 || y < clip.y0 || y >= clip.y1) return;
    ink[y * width + x] = on ? 1 : 0;
  };
  const paint = (x: number, y: number, w: number, h: number, on: boolean) => {
    for (let py = Math.floor(mapY(y)); py < Math.ceil(mapY(y + h)); py++) {
      for (let px = Math.floor(mapX(x)); px < Math.ceil(mapX(x + w)); px++) set(px, py, on);
    }
  };
  const reach = (x: number, y: number) => {
    path = {
      x0: Math.min(path.x0, x), y0: Math.min(path.y0, y), x1: Math.max(path.x1, x), y1: Math.max(path.y1, y),
    };
  };

  const ctx = {
    font: '', textBaseline: '', lineWidth: 1,
    get fillStyle() { return fillStyle; },
    set fillStyle(value: unknown) { fillStyle = value; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(value: unknown) { strokeStyle = value; },
    setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number) {
      matrix = { a, d, e, f };
    },
    translate(x: number, y: number) {
      matrix = { ...matrix, e: matrix.e + x * matrix.a, f: matrix.f + y * matrix.d };
    },
    scale(x: number, y: number) {
      matrix = { ...matrix, a: matrix.a * x, d: matrix.d * y };
    },
    save() { saved.push({ clip: { ...clip }, matrix: { ...matrix } }); },
    restore() {
      const back = saved.pop();
      if (back) { clip = back.clip; matrix = back.matrix; }
    },
    beginPath() { path = { x0: width, y0: height, x1: -1, y1: -1 }; },
    rect(x: number, y: number, w: number, h: number) { reach(x, y); reach(x + w, y + h); },
    roundRect(x: number, y: number, w: number, h: number) { reach(x, y); reach(x + w, y + h); },
    moveTo(x: number, y: number) { reach(x, y); },
    arcTo(x1: number, y1: number) { reach(x1, y1); },
    closePath() {},
    clip() {
      // The path is in the same units the fill is in, so it clips where the fill would land.
      clip = {
        x0: Math.max(clip.x0, Math.floor(mapX(path.x0))), y0: Math.max(clip.y0, Math.floor(mapY(path.y0))),
        x1: Math.min(clip.x1, Math.ceil(mapX(path.x1))), y1: Math.min(clip.y1, Math.ceil(mapY(path.y1))),
      };
    },
    fillRect(x: number, y: number, w: number, h: number) { paint(x, y, w, h, fillStyle !== '#000000'); },
    // A glyph is a box as tall as the glass's capitals, sitting on the baseline: the preview
    // measures with pretext, so where a glyph goes is what this test needs, not its shape.
    fillText(text: string, x: number, y: number) {
      paint(x, y - LENS_TYPE.capHeight, text.length * 7, LENS_TYPE.capHeight, fillStyle !== '#000000');
    },
    measureText(text: string) { return { width: text.length * 7, actualBoundingBoxAscent: 72 }; },
    stroke() {
      const w = Math.max(1, Math.round(ctx.lineWidth));
      paint(path.x0, path.y0, path.x1 - path.x0, w, strokeStyle !== '#000000');
      paint(path.x0, path.y1 - w, path.x1 - path.x0, w, strokeStyle !== '#000000');
      paint(path.x0, path.y0, w, path.y1 - path.y0, strokeStyle !== '#000000');
      paint(path.x1 - w, path.y0, w, path.y1 - path.y0, strokeStyle !== '#000000');
    },
    createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData() {},
    drawImage(image: { ink?: Uint8Array; width: number; height: number }, dx: number, dy: number) {
      const data = image.ink;
      if (!data) return;
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) if (data[y * image.width + x]) paint(dx + x, dy + y, 1, 1, true);
      }
    },
    getImageData(x: number, y: number, w: number, h: number) {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const at = (y + row) * width + (x + col);
          out[(row * w + col) * 4 + 3] = ink[at] ? 255 : 0;
        }
      }
      return { data: out };
    },
  };

  const canvas = { width: 0, height: 0, className: '', style: { width: '', height: '' }, getContext: () => ctx };
  const host = { querySelector: () => canvas, appendChild() {} };
  (globalThis as { document?: unknown }).document = { createElement: () => canvas };
  return { host, ctx };
}

/** The lit pixels inside a rectangle, as one string, so two drawings can be compared exactly. */
const region = (ctx: ReturnType<typeof readbackCanvas>['ctx'], x: number, y: number, w: number, h: number) =>
  [...ctx.getImageData(x, y, w, h).data.filter((_, i) => i % 4 === 3)].map((a) => (a ? '#' : '.')).join('');

const lit = (pixels: string) => pixels.split('').filter((c) => c === '#').length;

describe('nothing the body draws survives inside the panel', () => {
  const panelRect = [REGIONS.sidebar.x, REGIONS.sidebar.y, REGIONS.sidebar.width, REGIONS.sidebar.height] as const;

  /** Draw a page on a canvas that lays ink where the preview puts it, and hand back the readback. */
  const render = (drawn: LensPage, selected = 0) => {
    const { host, ctx } = readbackCanvas();
    drawLensPage(drawn, host, 1, selected);
    return ctx;
  };

  it('draws the panel’s pixels and no body ink in its rectangle, with a row that reaches past it', () => {
    const withLongRow = region(render(page(inbox(), true)), ...panelRect);
    // The same panel over a body whose rows are short: any difference is the body's ink.
    const withShortRows = region(render(page(inbox('milk'), true)), ...panelRect);
    expect(withLongRow).toBe(withShortRows);
    expect(lit(withLongRow)).toBeGreaterThan(0);
  });

  it('draws no part of a figure inside the panel: neither its digits nor its lines', () => {
    const open = page(timer(), true);
    // The control: the same panel with every body container drawn empty. Anything the panel's
    // rectangle does not read the same over is body ink that reached it.
    const empty: LensPage = {
      ...open,
      textObject: open.textObject.map((box) => (box.containerID === IDS.body ? { ...box, content: '' } : box)),
      listObject: (open.listObject ?? []).map((box) => (box.containerID === IDS.body
        ? { ...box, itemContainer: { ...box.itemContainer, itemCount: 0, itemName: [] } }
        : box)),
      imageObject: (open.imageObject ?? []).map((box) => ({ ...box, data: new Uint8Array(box.data.length) })),
    };
    const drawn = region(render(open), ...panelRect);
    expect(drawn).toBe(region(render(empty), ...panelRect));
    expect(lit(drawn)).toBeGreaterThan(0);
  });

  it('draws the same row whole when the panel closes, because the body has its width back', () => {
    const closed = render(page(inbox(), false));
    expect(lit(region(closed, 0, REGIONS.body.y, REGIONS.sidebar.x, REGIONS.body.height))).toBeGreaterThan(0);
    expect(lit(region(closed, REGIONS.sidebar.x, REGIONS.body.y, CANVAS.width - REGIONS.sidebar.x, REGIONS.body.height)))
      .toBeGreaterThan(0);
  });
});
