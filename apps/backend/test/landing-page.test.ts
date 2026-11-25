import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const landing = readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url).href), 'utf8');

describe('landing page', () => {
  it('opens the real Telegram bot and no other', () => {
    const links = [...landing.matchAll(/href="(https:\/\/t\.me\/[^"]*)"/g)].map((m) => m[1]);
    expect(links).toEqual(['https://t.me/lensondemand_bot']);
  });
  it('leaves no placeholder handle', () => {
    expect(landing).not.toMatch(/REPLACE/i);
  });
});
