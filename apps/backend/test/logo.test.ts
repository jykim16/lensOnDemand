import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resultPage } from '../src/result-page.js';

/**
 * The Worker serves apps/backend/public as static assets (wrangler.toml `[assets]`), so a
 * file that is in that folder is a file the Worker answers: these checks keep the pages'
 * references and the folder in step, and keep the artwork itself what it claims to be.
 */

const publicDir = fileURLToPath(new URL('../public/', import.meta.url).href);
const read = (path: string) => readFileSync(`${publicDir}${path}`, 'utf8');
const landing = read('index.html');

/** Every local path an href or src in a page points at. */
const localRefs = (html: string) =>
  [...html.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map((m) => m[1]!).filter((p) => !p.startsWith('/api'));

describe('logo assets', () => {
  it('ships every file the pages ask the Worker for', () => {
    const refs = new Set([...localRefs(landing), ...localRefs(resultPage(true, 'ok'))]);
    expect(refs.size).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(existsSync(`${publicDir}${ref}`), `${ref} is missing from the Worker's public folder`).toBe(true);
    }
  });

  it('names the favicon as an SVG first and a PNG fallback, on the landing page and the OAuth result', () => {
    for (const html of [landing, resultPage(true, 'ok'), resultPage(false, 'no')]) {
      const icons = [...html.matchAll(/<link rel="icon" ([^>]*)>/g)].map((m) => m[1]!);
      expect(icons[0]).toContain('/logo/favicon.svg');
      expect(icons[0]).toContain('image/svg+xml');
      expect(icons[1]).toContain('/logo/favicon-32.png');
      expect(html).toContain('<link rel="apple-touch-icon" href="/logo/favicon-180.png">');
    }
  });

  it('draws both marks at the display\'s 2:1, in the same geometry', () => {
    const dark = read('logo/mark.svg');
    const light = read('logo/mark-light.svg');
    for (const svg of [dark, light]) expect(svg).toContain('viewBox="0 0 64 32"');
    // The two files are the same drawing: strip what may differ between them (colour and
    // the opacity the light ink uses for its dim parts) and the shapes must match.
    // The dark file paints its own black plate; the light one is ink on whatever
    // background it lands on, so the plate is the one shape that may differ.
    const shape = (svg: string) => svg
      .replace(/<svg[^>]*>/, '')
      .replace(/<rect width="64" height="32"[^>]*\/>/, '')
      .replace(/(fill|stroke)="[^"]*"|opacity="[^"]*"|fill-opacity="[^"]*"|<!--[^>]*-->/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    expect(shape(light)).toBe(shape(dark));
  });

  it('keeps the lens ladder on black and one fixed green on white', () => {
    const dark = read('logo/mark.svg');
    const light = read('logo/mark-light.svg');
    // The greens are the lens's own brightness steps, so the mark reads the same on the
    // glass: focal caret and dot, content frame, dim lines and dim dot.
    for (const green of ['#00ff00', '#00e600', '#008300']) expect(dark).toContain(green);
    expect(dark.match(/fill="#008300"/g)).toHaveLength(2); // the two dim text lines
    expect(dark.match(/fill="#00ff00"/g)).toHaveLength(2); // the caret and the focal dot
    expect(dark.match(/<circle /g)).toHaveLength(2);
    // On white the ladder carries nothing, so it is one green at three opacities: the
    // mark is brand, and it never takes a theme colour.
    expect(light).toContain('#0b7a2f');
    expect(light).not.toMatch(/#00e600|#00ff00|#008300|#006600/);
  });

  it('ships the square icon in both plates, generated from the artwork', () => {
    const dark = read('logo/favicon.svg');
    const light = read('logo/favicon-light.svg');
    for (const icon of [dark, light]) {
      expect(icon).toContain('viewBox="0 0 512 512"');
      expect(icon).toContain('rx="112.128"'); // the plate: an icon's own rounded square
    }
    expect(dark).toContain('fill="#000"');
    expect(dark).toContain('stroke="#00e600"');
    expect(light).toContain('fill="#ffffff"');
    expect(light).toContain('stroke="#0b7a2f"');
    expect(light).not.toMatch(/#00e600|#00ff00/);
    // The icon is the artwork scaled to the plate, not a second drawing of it.
    const frame = (icon: string) => icon.match(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="([\d.]+)"/);
    expect(frame(dark)!.slice(1, 5)).toEqual(frame(light)!.slice(1, 5));
  });

  it('ships generated PNGs at the sizes the pages and the manifest expect', () => {
    const png = (path: string) => {
      const bytes = readFileSync(`${publicDir}${path}`);
      expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    };
    expect(png('logo/favicon-32.png')).toEqual({ width: 32, height: 32 });
    expect(png('logo/favicon-180.png')).toEqual({ width: 180, height: 180 });
    expect(png('logo/mark-512.png')).toEqual({ width: 512, height: 256 });
    expect(png('logo/mark-512-light.png')).toEqual({ width: 512, height: 256 });
  });

  it('puts the mark beside the wordmark in the landing header, and nothing in front of it', () => {
    expect(landing).toContain('<header class="masthead">');
    expect(landing).toMatch(/<img class="mark-logo" src="\/logo\/mark\.svg"[^>]*>/);
    expect(landing).toContain('<p class="mark">lens on demand</p>');
  });
});
