import { BOOT_MARK_BITMAP, BOOT_MARK_ROWS } from './boot-mark-data.js';
import { decodeRuns } from './digits.js';
import { BANDS, CANVAS, IDS, type LensPage } from './render.js';

export { BOOT_MARK_BITMAP } from './boot-mark-data.js';

/**
 * The boot page: the mark alone on black, for as long as the app takes to connect and
 * read the library (about 700 ms, see apps/lens/src/main.ts). It is not a widget and
 * carries none of a widget's furniture — no title band, no state indicator, no hint,
 * no menu — because there is nothing yet to read or press.
 *
 * The bitmap is baked by scripts/gen-logo.py from apps/backend/public/logo/mark.svg,
 * the same way scripts/gen-digits.py bakes the timer's digits: nothing is decoded at
 * runtime from an image file, and the lens, the browser preview and a glass frame all
 * draw the same bytes.
 */

/** The mark's image container: 144 px wide at the display's 2:1, centred in the body band. */
export const BOOT_MARK_BOX = {
  xPosition: Math.round((CANVAS.width - BOOT_MARK_BITMAP.width) / 2),
  yPosition: BANDS.body.y + Math.round((BANDS.body.height - BOOT_MARK_BITMAP.height) / 2),
  width: BOOT_MARK_BITMAP.width,
  height: BOOT_MARK_BITMAP.height,
} as const;

/**
 * The mark at brightness 3: an image container has no brightness property, so the level
 * is baked into the ink. The frame and the two lines carry the content level (#00e600,
 * 230 -> 238 on the panel's 16 shades) and the caret keeps the artwork's focal level
 * (#00ff00, 255), because on this page the caret is the one thing the screen leads with
 * (lens-style.ts BRIGHTNESS). The dim lines are the firmware's 131 -> 136.
 */
const FRAME = decodeRuns(BOOT_MARK_ROWS, BOOT_MARK_BITMAP.width, BOOT_MARK_BITMAP.height, BOOT_MARK_BITMAP.levels);

/** One page of the mark: the image container is the whole page. */
export function bootPage(): LensPage {
  return {
    containerTotalNum: 1,
    textObject: [],
    imageObject: [{
      ...BOOT_MARK_BOX,
      containerID: IDS.body,
      containerName: 'body',
      data: FRAME,
    }],
    menuMap: {},
    itemOrder: [],
  };
}
