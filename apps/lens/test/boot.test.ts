import { describe, expect, it } from 'vitest';
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { BOOT_MARK_BITMAP, BOOT_MARK_BOX, bootPage, CANVAS, IDS } from '@lod/widget-spec';
import { EvenDisplay } from '../src/display.js';

/**
 * The boot page is the one screen on glass with no bands and no input: the mark, alone,
 * for the beat the app takes to connect. These are the two facts that decide whether it
 * survives a real pair: a rebuild clears image containers, and the SDK caps an image at
 * 288 x 144.
 */

const frame = () => bootPage().imageObject![0]!.data;

describe('the boot mark', () => {
  it('is one grey byte per pixel, on the brightness ladder, inside the image cap', () => {
    const { width, height } = BOOT_MARK_BITMAP;
    expect(width).toBe(144);
    expect(height).toBe(72); // the mark's own 2:1, the display's proportions
    expect(width).toBeLessThanOrEqual(288);
    expect(height).toBeLessThanOrEqual(144);

    const data = frame();
    expect(data).toHaveLength(width * height); // grey, not RGBA: no channel carries a hue
    const ink = data.filter((v) => v > 0);
    expect(ink.length).toBeGreaterThan(0);
    // The artwork's greens were baked as the panel's levels, so the mark keeps its
    // shape on glass: the dim lines (#008300), the frame (#00e600) and the focal caret
    // (#00ff00). An image goes to the glass as 16 shades, so those land on the nearest
    // rung: 131 -> 136, 230 -> 238, 255 -> 255.
    const shades = new Set(data);
    expect(shades).toContain(255);
    expect(shades).toContain(238);
    expect(shades).toContain(136);
    for (const value of data) expect(value % 17).toBe(0); // 16 shades, as the digits are
  });

  it('draws the mark centred in the body band', () => {
    expect(BOOT_MARK_BOX.width).toBe(BOOT_MARK_BITMAP.width);
    expect(BOOT_MARK_BOX.xPosition).toBe((CANVAS.width - BOOT_MARK_BITMAP.width) / 2);
    const centre = BOOT_MARK_BOX.yPosition + BOOT_MARK_BITMAP.height / 2;
    expect(centre).toBe(36 + 216 / 2); // the body band's own middle
    expect(BOOT_MARK_BOX.yPosition).toBeGreaterThanOrEqual(36);
    expect(BOOT_MARK_BOX.yPosition + BOOT_MARK_BITMAP.height).toBeLessThanOrEqual(252);
  });

  it('carries no bands, no menu and no bindings: there is nothing to read or press yet', () => {
    const page = bootPage();
    expect(page.containerTotalNum).toBe(1);
    expect(page.textObject).toEqual([]);
    expect(page.listObject).toBeUndefined();
    expect(page.menuObject).toBeUndefined();
    expect(page.imageObject![0]!.containerID).toBe(IDS.body);
  });

  it('re-pushes its image every time the page is rebuilt, because a rebuild clears containers', async () => {
    const pushes: Uint8Array[] = [];
    const pages: string[] = [];
    const bridge = {
      onEvenHubEvent: () => () => {},
      createStartUpPageContainer: async () => { pages.push('create'); return 0; },
      rebuildPageContainer: async () => { pages.push('rebuild'); return true; },
      updateImageRawData: async (u: { imageData: Uint8Array }) => { pushes.push(u.imageData); return 'success'; },
    } as unknown as EvenAppBridge;
    const display = new EvenDisplay(bridge);

    await expect(display.show(bootPage())).resolves.toBe(true);
    await expect(display.show(bootPage())).resolves.toBe(true);

    expect(pages).toEqual(['create', 'rebuild']);
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toEqual(pushes[0]);
    expect(pushes[1]).toHaveLength(BOOT_MARK_BITMAP.width * BOOT_MARK_BITMAP.height);
  });

  it('a glasses that will not take the image reports it, so the lens can skip the beat', async () => {
    const bridge = {
      onEvenHubEvent: () => () => {},
      createStartUpPageContainer: async () => 0,
      rebuildPageContainer: async () => true,
      updateImageRawData: async () => 'sendFailed',
    } as unknown as EvenAppBridge;
    await expect(new EvenDisplay(bridge).show(bootPage())).resolves.toBe(false);
  });
});
