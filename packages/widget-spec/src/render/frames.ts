import type { LensPage } from './regions.js';

/**
 * What one page needs on glass after another (widget-types.md §4.5): a rebuild, or a
 * text upgrade. This is the rule that keeps a list still — SDK 0.0.16 can replace text
 * in place with `textContainerUpgrade`, but a list container has to be rebuilt, and a
 * rebuilt list returns its border to row 1. So a page whose *containers* did not change
 * is upgraded in place and its rows never move, and only a page whose shape changed
 * (a different component, a list, an image, a different menu) is rebuilt.
 *
 * It is the renderer's decision, not the lens's guess: the lens paints the plan, and a
 * test can read the plan without a pair of glasses.
 */

/** One text container a text upgrade has to carry. */
export type FrameUpgrade = { containerID: number; containerName: string; content: string; textColor?: number };

export type Frame = {
  /** The page's containers must be rebuilt: kinds, ids, geometry, list rows or menu moved. */
  rebuild: boolean;
  /** Containers a text upgrade carries, in page order. Empty when nothing changed. */
  text: FrameUpgrade[];
  /** Why a rebuild was needed, in a few words; empty when the page was upgraded in place. */
  reason: string;
};

const geometry = (c: { xPosition: number; yPosition: number; width: number; height: number }) =>
  `${c.xPosition},${c.yPosition},${c.width},${c.height}`;

/**
 * The plan for `next` given what is already on glass. `prev` is null on the first page,
 * which is the one case a rebuild is unavoidable.
 */
export function diffPage(prev: LensPage | null, next: LensPage): Frame {
  const rebuild = (reason: string): Frame => ({ rebuild: true, text: [], reason });
  if (!prev) return rebuild('first page');

  const prevText = prev.textObject;
  const nextText = next.textObject;
  if (prevText.length !== nextText.length) return rebuild('text containers');
  for (const [i, box] of nextText.entries()) {
    const had = prevText[i]!;
    if (had.containerID !== box.containerID || geometry(had) !== geometry(box)) return rebuild('text geometry');
  }
  if ((prev.listObject?.length ?? 0) !== (next.listObject?.length ?? 0)) return rebuild('list count');
  for (const [i, list] of (next.listObject ?? []).entries()) {
    const had = prev.listObject![i]!;
    if (had.containerID !== list.containerID || geometry(had) !== geometry(list)) return rebuild('list geometry');
    // A firmware list's text cannot be upgraded: its rows are the container's definition.
    if (had.itemContainer.itemName.join('\n') !== list.itemContainer.itemName.join('\n')) return rebuild('list rows');
  }
  if ((prev.imageObject?.length ?? 0) !== (next.imageObject?.length ?? 0)) return rebuild('image count');
  for (const [i, image] of (next.imageObject ?? []).entries()) {
    const had = prev.imageObject![i]!;
    // The pixels are pushed by the image path, not by the page: only the box is compared.
    if (had.containerID !== image.containerID || geometry(had) !== geometry(image)) return rebuild('image geometry');
  }
  const menu = (p: LensPage) => (p.menuObject?.menuItems ?? []).map((m) => `${m.itemID}:${m.itemName}`).join('\n');
  if (menu(prev) !== menu(next)) return rebuild('menu rows');

  const text: FrameUpgrade[] = [];
  for (const box of nextText) {
    const had = prevText.find((t) => t.containerID === box.containerID)!;
    if (had.content !== box.content || had.textColor !== box.textColor) {
      text.push({ containerID: box.containerID, containerName: box.containerName, content: box.content, textColor: box.textColor });
    }
  }
  return { rebuild: false, text, reason: '' };
}
