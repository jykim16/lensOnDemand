import { describe, expect, it } from 'vitest';
import { resultPage } from '../src/result-page.js';

describe('OAuth result page', () => {
  it('shows a check and the sentence on success', () => {
    const html = resultPage(true, 'Google is connected.');
    expect(html).toContain('✓');
    expect(html).toContain('<p>Google is connected.</p>');
    expect(html).toContain('href="/site.css"');
  });
  it('escapes the failure reason', () => {
    const html = resultPage(false, 'Couldn\'t connect Google: <script>"x"</script>');
    expect(html).toContain('✕');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  });
  it('links the real Telegram bot on success and failure', () => {
    for (const ok of [true, false]) {
      const html = resultPage(ok, 'x');
      expect([...html.matchAll(/href="(https:\/\/t\.me\/[^"]*)"/g)].map((m) => m[1])).toEqual([
        'https://t.me/lensondemand_bot',
      ]);
      expect(html).not.toMatch(/REPLACE/i);
    }
  });
});
