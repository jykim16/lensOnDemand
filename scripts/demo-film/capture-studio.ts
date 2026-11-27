/**
 * The studio, really running, photographed at 390 px: Telegram's Mini App chrome stubbed
 * the way CREW.md says (initData signed with the bot token, telegram-web-app.js replaced
 * with a stub that sets the --tg-theme-* variables), against a local Worker so the drafter
 * is the product's drafter.
 *
 *   pnpm demo:film:studio       # needs `pnpm --filter @lod/backend dev` on :8787
 *
 * What it produces, in `captures/studio/`:
 *
 *   sentence-XX.png   the Create screen, one real frame per character typed
 *   draft.png         the draft the drafter returned for that sentence
 *   refine-XX.png     the same, for the one refine
 *   refined.png       the widget after the refine
 *   library.png       the Library the Save lands on
 *
 * Every frame is a screenshot of the running studio. The typing is captured one
 * keystroke per frame, so playback is the real field growing, not a text animation drawn
 * over a still. A re-shoot is this command; the JSON beside it dates the capture.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { signInitData } from '../../apps/backend/src/telegram.js';
import { goto, launchBrowser, type Browser } from './chrome.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'captures', 'studio');
const BASE = process.env.FILM_BASE ?? 'http://127.0.0.1:8787';

/** One value out of the local Worker's .dev.vars, which is gitignored and never printed. */
function devVar(name: string): string | undefined {
  const file = join(here, '..', '..', 'apps', 'backend', '.dev.vars');
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, 'utf8').split('\n').find((row) => row.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim() || undefined;
}

/** The sentence the studio is asked for, and the one change: both are the film's script. */
export const STUDIO = {
  sentence: 'game night scorer, four of us, first to ten',
  refine: 'add Jo as a fifth player',
};

const WIDTH = 390;
const HEIGHT = 844;
const DSF = 3;

/**
 * Telegram iOS, dark. The values are Telegram's own, not a theme we invented; the studio
 * reads them through --tg-theme-* exactly as it does inside Telegram. Dark because the
 * film is black: a white screen inside a 360 x 780 device was the only surface in the film
 * that was not in the product's palette.
 */
const THEME: Record<string, string> = {
  '--tg-theme-bg-color': '#000000',
  '--tg-theme-secondary-bg-color': '#1c1c1e',
  '--tg-theme-section-bg-color': '#2c2c2e',
  '--tg-theme-section-separator-color': '#3a3a3c',
  '--tg-theme-text-color': '#ffffff',
  '--tg-theme-hint-color': '#8e8e93',
  '--tg-theme-subtitle-text-color': '#8e8e93',
  '--tg-theme-section-header-text-color': '#8e8e93',
  '--tg-theme-accent-text-color': '#0a84ff',
  '--tg-theme-link-color': '#0a84ff',
  '--tg-theme-button-color': '#0a84ff',
  '--tg-theme-button-text-color': '#ffffff',
};

function stubScript(initData: string, userId: number): string {
  const theme = JSON.stringify(THEME);
  return `(() => {
  const theme = ${theme};
  for (const [key, value] of Object.entries(theme)) document.documentElement.style.setProperty(key, value);
  const user = ${JSON.stringify({ id: userId, first_name: 'Jonathan' })};
  window.Telegram = { WebApp: {
    initData: ${JSON.stringify(initData)},
    initDataUnsafe: { user },
    colorScheme: 'dark',
    themeParams: {},
    isExpanded: true,
    viewportHeight: ${HEIGHT},
    viewportStableHeight: ${HEIGHT},
    ready() {}, expand() {}, close() {},
    setHeaderColor() {}, setBackgroundColor() {}, setBottomBarColor() {},
    onEvent() {}, offEvent() {}, openLink() {}, openTelegramLink() {},
    isVerticalSwipesEnabled: false, disableVerticalSwipes() {},
    HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
    showConfirm(_message, callback) { callback(true); },
    showAlert(_message, callback) { callback?.(); },
    BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
  } };
})();`;
}

/** In-page helpers: find a control, type into it, and report what the screen is doing. */
const HELPERS = `
  window.film = {
    q: (sel) => document.querySelector(sel),
    see: () => ({ url: location.href, title: document.getElementById('screen-title')?.textContent ?? '' }),
  };
`;

async function shoot(browser: Browser, name: string): Promise<void> {
  const png = await browser.screenshot();
  writeFileSync(join(outDir, name), png);
}

/** Type one character per screenshot: the frames are the field growing, for real. */
async function typeAndShoot(browser: Browser, selector: string, text: string, prefix: string): Promise<number> {
  await browser.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.click(); return !!el; })()`);
  let count = 0;
  for (const char of text) {
    await browser.insertText(char);
    await shoot(browser, `${prefix}-${String(count).padStart(2, '0')}.png`);
    count += 1;
    await sleep(24);
  }
  return count;
}

async function waitFor(browser: Browser, expression: string, what: string, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await browser.eval<boolean>(`!!(${expression})`).catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`studio: ${what} never happened`);
}

export async function captureStudio(): Promise<void> {
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  const owner = process.env.TELEGRAM_OWNER_ID;
  if (!bot || !owner) throw new Error('capture needs TELEGRAM_BOT_TOKEN and TELEGRAM_OWNER_ID');
  const initData = await signInitData({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(owner), first_name: 'Jonathan' }),
  }, bot);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // Start from an empty shelf, or a second run meets the first run's name and the Save
  // refuses (a real rule: two widgets cannot share a name). The capture clears it through
  // the studio's own Delete route, so a rebuild is the same film as the last one.
  const auth = { authorization: `tma ${initData}`, 'content-type': 'application/json' };
  const existing = await (await fetch(`${BASE}/studio/api/saved`, { headers: auth })).json() as { id: string; name: string }[];
  for (const widget of existing) {
    await fetch(`${BASE}/studio/api/saved/${widget.id}`, { method: 'DELETE', headers: auth });
    console.log(`  cleared "${widget.name}" from the library first`);
  }

  // A fresh profile per run: a profile a previous chromium still holds has no page
  // target, and the run dies before it starts.
  const browser = await launchBrowser({ userDataDir: `/tmp/demo-film-studio-${process.pid}` });
  try {
    await browser.viewport(WIDTH, HEIGHT, DSF);
    // Telegram's script is served from telegram.org and cannot exist offline; the stub is
    // the same object shape the studio reads, with the theme variables Telegram would set.
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*telegram-web-app.js*', requestStage: 'Request' }] });
    browser.on('Fetch.requestPaused', async (params: any) => {
      const body = Buffer.from(stubScript(initData, Number(owner))).toString('base64');
      await browser.send('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'text/javascript; charset=utf-8' }],
        body,
      });
    });

    await goto(browser, `${BASE}/studio/`, `document.querySelector('[data-tab="create"]')`);
    await browser.eval(HELPERS);
    await sleep(500);

    // Library first, so the film can cut to the empty shelf before the sentence arrives.
    await shoot(browser, 'library-empty.png');

    await browser.eval(`document.querySelector('[data-tab="create"]').click()`);
    await waitFor(browser, `document.querySelector('#desc')`, 'the Create screen');
    await sleep(400);
    await shoot(browser, 'create-empty.png');

    const typed = await typeAndShoot(browser, '#desc', STUDIO.sentence, 'sentence');
    await shoot(browser, 'sentence-done.png');
    console.log(`  typed ${typed} characters into Create`);

    await browser.eval(`document.querySelector('[data-draft]').click()`);
    await waitFor(browser, `document.querySelector('[data-refine]')`, 'the draft');
    await sleep(900);
    await shoot(browser, 'draft.png');
    const draftTitle = await browser.eval<string>(`document.querySelector('#name')?.value ?? ''`);
    console.log(`  draft: "${draftTitle}"`);

    // The draft card sits under the fold; the studio's own scrolling is what shows it.
    await browser.eval(`document.querySelector('#instruction').scrollIntoView({ block: 'center' })`);
    await sleep(500);
    await shoot(browser, 'draft-scrolled.png');

    await typeAndShoot(browser, '#instruction', STUDIO.refine, 'refine');
    await browser.eval(`document.querySelector('[data-refine]').click()`);
    await sleep(400);
    await waitFor(browser, `!document.querySelector('#diff')?.hidden`, 'the refine diff');
    await sleep(900);
    await shoot(browser, 'refined.png');
    const refinedTitle = await browser.eval<string>(`document.querySelector('#name')?.value ?? ''`);
    console.log(`  refined: "${refinedTitle}"`);

    const saveReady = await browser.eval<boolean>(`(() => { const b = document.querySelector('#page-save'); return Boolean(b && !b.disabled); })()`);
    if (!saveReady) {
      const why = await browser.eval<string>(`document.querySelector('#name-err')?.textContent || document.querySelector('#phrase-err')?.textContent || 'Save is disabled'`);
      throw new Error(`the studio would not save: ${why}`);
    }
    await browser.eval(`document.querySelector('#page-save')?.click()`);
    await waitFor(browser, `document.querySelector('#screen-title')?.textContent === 'Your widgets'`, 'the Library after Save', 20_000);
    await sleep(1200);
    await shoot(browser, 'library.png');

    const saved = await browser.eval<string[]>(`[...document.querySelectorAll('.card')].map((c) => c.textContent.trim().slice(0, 40))`);
    console.log(`  library: ${JSON.stringify(saved).slice(0, 300)}`);

    // The library the glasses draw, read from the Durable Object the Save wrote to. One
    // widget on the shelf, and the border on it: the state a wearer sees next.
    // The lens's own token: the local Worker's, which .dev.vars holds for `wrangler dev`.
    const token = process.env.DEVICE_TOKEN ?? devVar('DEVICE_TOKEN');
    if (!token) throw new Error('capture needs DEVICE_TOKEN (env or apps/backend/.dev.vars) for the home page read');
    const home = await (await fetch(`${BASE}/api/lens/home`, { headers: { authorization: `Bearer ${token}` } })).json() as {
      widgets: { id: string; name: string }[]; total: number;
    };
    writeFileSync(join(here, 'captures', 'home.json'), `${JSON.stringify({
      capturedAt: new Date().toISOString(),
      commit: execSync('git rev-parse --short HEAD', { cwd: here }).toString().trim(),
      source: 'GET /api/lens/home after the studio Save',
      rows: home.widgets.map((w) => ({ id: w.id, name: w.name })),
      total: home.total,
      border: home.widgets[0]?.id ?? null,
    }, null, 2)}\n`);
    console.log(`  home: ${home.widgets.map((w) => w.name).join(', ')}`);
  } finally {
    await browser.close();
  }

  writeFileSync(join(outDir, 'capture.json'), `${JSON.stringify({
    capturedAt: new Date().toISOString(),
    commit: execSync('git rev-parse --short HEAD', { cwd: here }).toString().trim(),
    base: BASE,
    viewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: DSF },
    theme: 'telegram-ios-dark',
    studio: STUDIO,
  }, null, 2)}\n`);
  console.log(`wrote ${outDir}`);
}
