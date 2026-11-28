import { getTextWidth } from '@evenrealities/pretext';
import { BRIGHTNESS, LENS_DIM_GREEN, greenFor } from './lens-style.js';
import { CANVAS, type ImageBox, type LensPage, type ListBox, type TextBox } from './render.js';

/**
 * The lens as a browser can draw it: a 576 x 288 canvas that lays text out with
 * the measurements the firmware uses. This is the preview apps/lens shows
 * outside the Even app and the lens frame the studio draws, so a design review
 * can read it without the simulator.
 *
 * Layout rules, measured from the Even Hub simulator 0.9.5 framebuffer:
 * - one 27 px line box, ink baseline 26 px below the box top, so a container's
 *   first line sits at its own top edge (a title's ink lands at y 10-30 in a
 *   band that starts at 0);
 * - text wraps at the container width minus one paddingLength, because the
 *   firmware's padding insets the left edge only;
 * - a list row is 40 px, its label starts 12 px in on a baseline 28 px below the
 *   row top; the firmware dims every row but the selected one and draws a 2 px
 *   focal-green rounded border around the selected label;
 * - a list shorter than its band is vertically centred, a longer one is clipped
 *   by the band.
 *
 * Glyph positions come from pretext's advance widths, so wrapping, alignment and
 * truncation land where they land on glass even though the browser has its own
 * font. The glyph shapes are the only thing the preview approximates.
 */

/** The vertical and horizontal rules above, in lens pixels. */
export const LENS_TYPE = {
  lineHeight: 27,
  baseline: 26,
  capHeight: 15,
  rowHeight: 40,
  rowBaseline: 28,
  rowInset: 12,
  borderWidth: 2,
  borderPadX: 10,
  borderRadius: 8,
} as const;

/** A proportional face, sized so its capitals are as tall as the G2 font's. */
export const LENS_FONT_STACK =
  '"SF Pro Text", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

const BASE_SIZE = 100;
const CANVAS_CLASS = 'lens-canvas';

/**
 * The slice of the DOM this file touches, written out structurally: the Worker
 * imports this package too, and its tsconfig carries no DOM lib, so the renderer
 * must not name DOM types even though it only ever runs in a browser.
 */
type Ctx = {
  font: string;
  textBaseline: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  measureText(text: string): { width: number; actualBoundingBoxAscent?: number };
  fillText(text: string, x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, width: number, height: number): void;
  clip(): void;
  save(): void;
  restore(): void;
  stroke(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  moveTo(x: number, y: number): void;
  createImageData(width: number, height: number): { data: Uint8ClampedArray };
  putImageData(image: unknown, dx: number, dy: number): void;
  drawImage(image: unknown, dx: number, dy: number, width: number, height: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  closePath(): void;
  roundRect?(x: number, y: number, width: number, height: number, radius: number): void;
};
type LensCanvas = {
  width: number;
  height: number;
  className: string;
  style: { width: string; height: string };
  getContext(kind: '2d'): Ctx | null;
};
type LensHost = {
  querySelector(selector: string): LensCanvas | null;
  appendChild(node: LensCanvas): void;
};
type Doc = { createElement(tag: string): LensCanvas };

function doc(): Doc {
  const d = (globalThis as { document?: Doc }).document;
  if (!d) throw new Error('drawLensPage needs a DOM: this renderer only runs in a browser');
  return d;
}
function pixelRatio(): number {
  return (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1;
}

/**
 * Browser font size whose capitals are as tall as the G2 font's. Each glyph's
 * advance is forced from pretext afterwards, so matching height (not width) is
 * what makes a preview line sit where a glass line sits.
 */
let calibrated: number | undefined;
function fontSize(ctx: Ctx): number {
  if (calibrated) return calibrated;
  ctx.font = `${BASE_SIZE}px ${LENS_FONT_STACK}`;
  const cap = ctx.measureText('H').actualBoundingBoxAscent || BASE_SIZE * 0.72;
  calibrated = Math.round(((BASE_SIZE * LENS_TYPE.capHeight) / cap) * 10) / 10;
  return calibrated;
}

/**
 * Greedy wrap at the width the firmware wraps at: after a hyphen, at the last
 * space that fits, hard-breaking a word longer than the width. Leading spaces on
 * a paragraph's first line are kept, because the renderer centres with them.
 */
export function wrapLines(text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    let rest = paragraph;
    while (getTextWidth(rest) > maxWidth) {
      let lo = 1;
      let hi = rest.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (getTextWidth(rest.slice(0, mid)) <= maxWidth) lo = mid;
        else hi = mid - 1;
      }
      // The fitting prefix may end exactly at a word boundary, which is a
      // break; otherwise back up to the last space or hyphen inside it.
      let cut = lo;
      const after = rest.charAt(cut);
      if (after && after !== ' ') {
        const hyphen = rest.lastIndexOf('-', cut - 1);
        const space = rest.lastIndexOf(' ', cut - 1);
        if (hyphen > space) cut = hyphen + 1;
        else if (space > 0) cut = space;
      }
      lines.push(rest.slice(0, cut).replace(/ +$/, ''));
      rest = rest.slice(cut);
      if (rest.startsWith(' ')) rest = rest.slice(1);
    }
    lines.push(rest);
  }
  return lines;
}

/**
 * Draw `page` into `el` at `scale` (0.5 for a studio sketch, 1 for the lens
 * preview), reusing the canvas it made last time. `selected` is the list row the
 * firmware would have highlighted.
 */
export function drawLensPage(page: LensPage, el: unknown, scale = 1, selected = 0): void {
  paint(mount(el as LensHost), page, scale, selected);
}

function mount(host: LensHost): LensCanvas {
  const existing = host.querySelector(`canvas.${CANVAS_CLASS}`);
  if (existing) return existing;
  const canvas = doc().createElement('canvas');
  canvas.className = CANVAS_CLASS;
  host.appendChild(canvas);
  return canvas;
}

function paint(canvas: LensCanvas, page: LensPage, scale: number, selected: number): void {
  const dpr = pixelRatio();
  canvas.width = Math.round(CANVAS.width * scale * dpr);
  canvas.height = Math.round(CANVAS.height * scale * dpr);
  canvas.style.width = `${CANVAS.width * scale}px`;
  canvas.style.height = `${CANVAS.height * scale}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, CANVAS.width, CANVAS.height);
  ctx.font = `${fontSize(ctx)}px ${LENS_FONT_STACK}`;
  for (const box of page.imageObject ?? []) drawImageBox(ctx, box);
  for (const box of page.textObject) drawTextBox(ctx, box);
  for (const list of page.listObject ?? []) drawListBox(ctx, list, selected);
}

function drawTextBox(ctx: Ctx, box: TextBox): void {
  const pad = box.paddingLength ?? 0;
  const lines = wrapLines(box.content, box.width - pad);
  const color = greenFor(box.textColor);
  const bottom = box.yPosition + box.height;
  ctx.save();
  clip(ctx, box.xPosition, box.yPosition, box.width, box.height);
  for (let i = 0; i < lines.length; i++) {
    const top = box.yPosition + i * LENS_TYPE.lineHeight;
    if (top >= bottom) break;
    drawGlyphs(ctx, lines[i]!, box.xPosition + pad, top + LENS_TYPE.baseline, color);
  }
  ctx.restore();
}

/**
 * A greyscale image container: one byte per pixel, drawn as the green the glass
 * shows for it. The host exports a constant green with the brightness in alpha,
 * so the preview composites the same way and a frame can be compared pixel for
 * pixel with a framebuffer capture.
 *
 * The image is drawn at the size of its own pixels and clipped to the container,
 * because that is what a narrowed container does to a figure's digits while the
 * panel is open: a container clips what it is given, it does not rescale it. A
 * gray8 buffer is exactly one byte per pixel, so its width is its length over its
 * height and a narrowed container does not have to carry the original.
 */
function drawImageBox(ctx: Ctx, box: ImageBox): void {
  const frameWidth = box.height ? box.data.length / box.height : box.width;
  const stage = doc().createElement('canvas');
  stage.width = frameWidth;
  stage.height = box.height;
  const stageCtx = stage.getContext('2d');
  if (!stageCtx) return;
  const image = ctx.createImageData(frameWidth, box.height);
  const px = image.data;
  for (let i = 0; i < frameWidth * box.height; i++) {
    px[i * 4 + 1] = 255;
    px[i * 4 + 3] = box.data[i] ?? 0;
  }
  stageCtx.putImageData(image, 0, 0);
  ctx.save();
  clip(ctx, box.xPosition, box.yPosition, box.width, box.height);
  ctx.drawImage(stage, box.xPosition, box.yPosition, frameWidth, box.height);
  ctx.restore();
}

function drawListBox(ctx: Ctx, list: ListBox, selected: number): void {
  const labels = list.itemContainer.itemName;
  const total = labels.length * LENS_TYPE.rowHeight;
  const top = list.yPosition + Math.max(0, (list.height - total) / 2);
  const sel = Math.min(Math.max(0, selected), Math.max(0, labels.length - 1));
  const left = list.xPosition + LENS_TYPE.rowInset;
  const bottom = list.yPosition + list.height;
  ctx.save();
  clip(ctx, list.xPosition, list.yPosition, list.width, list.height);
  labels.forEach((label, i) => {
    const rowTop = top + i * LENS_TYPE.rowHeight;
    if (rowTop >= bottom) return;
    const color = i === sel ? greenFor(BRIGHTNESS.focal) : LENS_DIM_GREEN;
    if (i === sel) {
      ctx.strokeStyle = color;
      ctx.lineWidth = LENS_TYPE.borderWidth;
      ctx.beginPath();
      const x = left - LENS_TYPE.borderPadX;
      roundRect(ctx, x, rowTop + 1, getTextWidth(label) + 2 * LENS_TYPE.borderPadX, LENS_TYPE.rowHeight - 2);
      ctx.stroke();
    }
    drawGlyphs(ctx, label, left, rowTop + LENS_TYPE.rowBaseline, color);
  });
  ctx.restore();
}

function clip(ctx: Ctx, x: number, y: number, width: number, height: number): void {
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
}

/** The firmware's selection border has rounded corners; older WebKit has no roundRect. */
function roundRect(ctx: Ctx, x: number, y: number, width: number, height: number): void {
  const r = LENS_TYPE.borderRadius;
  if (ctx.roundRect) {
    ctx.roundRect(x, y, width, height, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/**
 * Draw one line glyph by glyph, each at the x the firmware puts it and stretched
 * to the width it occupies there: pretext measures without a browser, so this is
 * where its numbers turn into pixels.
 */
function drawGlyphs(ctx: Ctx, line: string, x: number, baseline: number, color: string): void {
  if (!line) return;
  ctx.fillStyle = color;
  let advance = 0;
  for (let i = 0; i < line.length; ) {
    const ch = (line.codePointAt(i) ?? 0) >= 0x10000 ? line.slice(i, i + 2) : line.charAt(i);
    const next = advance + getTextWidth(line.slice(0, i + ch.length)) - getTextWidth(line.slice(0, i));
    if (ch.trim()) {
      const drawn = ctx.measureText(ch).width;
      const ratio = drawn > 0 ? (next - advance) / drawn : 1;
      if (Math.abs(ratio - 1) < 0.04) {
        ctx.fillText(ch, x + advance, baseline);
      } else {
        ctx.save();
        ctx.translate(x + advance, baseline);
        ctx.scale(Math.min(1.4, Math.max(0.7, ratio)), 1);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
    }
    advance = next;
    i += ch.length;
  }
}
