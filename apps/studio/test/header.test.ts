import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The studio header is the mark and the screen title. The mark is a fixed 20 px box, so
 * the title truncates instead of the header growing on a 320 px phone, and it is the same
 * SVG the landing page serves, with the light-background file as the pre-JS default
 * (Telegram's light theme is the common one, and main.ts swaps it for a dark theme).
 */

const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url).href), 'utf8');
const workerLogo = (name: string) =>
  existsSync(fileURLToPath(new URL(`../../backend/public/logo/${name}`, import.meta.url).href));

describe('studio header', () => {
  it('puts the mark before the top-level screen title', () => {
    const head = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
    expect(head.indexOf('id="brand-mark"')).toBeGreaterThan(-1);
    expect(head.indexOf('id="brand-mark"')).toBeLessThan(head.indexOf('id="screen-title"'));
  });

  it('pins the mark to 20 px so it cannot shift the layout', () => {
    expect(html).toMatch(/<img class="brand-mark" id="brand-mark" src="\/logo\/mark-light\.svg" width="20" height="10"/);
    expect(html).toContain('.brand-mark { flex: none; width: 20px; height: 10px; }');
    expect(html).toContain('#screen-title { flex: 1; min-width: 0;');
  });

  it('points at the Worker\'s one copy of the artwork, in both themes', () => {
    expect(workerLogo('mark.svg')).toBe(true);
    expect(workerLogo('mark-light.svg')).toBe(true);
    const main = readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url).href), 'utf8');
    expect(main).toContain("markEl.src = scheme === 'dark' ? '/logo/mark.svg' : '/logo/mark-light.svg'");
  });
});
