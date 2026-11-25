import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The studio header is the mark and the screen title. The mark is the artwork's square
 * icon form — the wide lockup has no interior left at 20 px — in a fixed 20 x 20 box, so
 * the title truncates instead of the header growing on a 320 px phone. The light icon is
 * the pre-JS default (Telegram's light theme is the common one) and main.ts swaps it for a
 * dark theme.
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

  it('pins the mark to a 20 x 20 box so it cannot shift the layout', () => {
    expect(html).toMatch(/<img class="brand-mark" id="brand-mark" src="\/logo\/favicon-light\.svg" width="20" height="20"/);
    expect(html).toContain('.brand-mark { flex: none; width: 20px; height: 20px; border-radius: 4px; }');
    expect(html).toContain('#screen-title { flex: 1; min-width: 0;');
  });

  it('points at the Worker\'s generated icons, in both themes', () => {
    expect(workerLogo('favicon.svg')).toBe(true);
    expect(workerLogo('favicon-light.svg')).toBe(true);
    const main = readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url).href), 'utf8');
    expect(main).toContain("markEl.src = scheme === 'dark' ? '/logo/favicon.svg' : '/logo/favicon-light.svg'");
  });
});
