import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  BANDS, BRIGHTNESS, CANVAS, bodyRows, bodyText, confirmHint, DIGITS_BOX, DIGITS_FRAME, figureReading, fitRows, GLYPHS, glyphFor,
  HOME_HINT, HOME_HINT_ROWS, hintText, hintVerb, IDS, INNER_W, itemRow, MAX_HINT_PAIRS, PROSE_ROWS, HINT_SEPARATOR, minuteFrame,
  paginateText, progressRail, pulseBrightness, readerPages, REGIONS, renderPage, rowToItem, stateIndicator, textHostRows,
  TEXT_HOST_ROWS, titleText, usesImageDigits, withDefaults, WidgetSchema, type Widget,
} from './index.js';

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const checklist = () => widget({
  id: 'c', type: 'checklist', title: 'groceries', items: [
    { id: 'a', label: 'eggs', done: true },
    { id: 'b', label: 'milk' },
    { id: 'c', label: 'basil', done: true },
    { id: 'd', label: 'garlic' },
  ],
});

const readerBody =
  'Priya Raman wrote about the invoice and the Q4 retainer. Finance has it now and the retainer ' +
  'renewal is queued for the December cycle, so nothing needs your attention until the third. Two ' +
  'things I do need from you before then: the signed SOW for the January scoping work, and a note on ' +
  'whether the migration window moves with the holiday freeze. Our platform team is happy to keep the ' +
  'current window if that suits you, but they would rather know this week than next, and I have copied ' +
  'Marcus on the scheduling question so he can answer directly if you are away for the rest of the month.';

describe('hints come from the bindings', () => {
  it('names the countdown gestures at play, in order, from its bindings', () => {
    const w = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
    // Every gesture the figure answers to, one pair each: pause, +1m, -1m, and Reset.
    expect(hintText(w, {}, now)).toBe(
      `tap pause${HINT_SEPARATOR}↑ +1m${HINT_SEPARATOR}↓ -1m${HINT_SEPARATOR}2× reset`,
    );
  });

  it('follows custom bindings instead of the widget type', () => {
    const w = widget({
      id: 't', type: 'countdown', title: 'pasta',
      countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 },
      bindings: { swipeUp: { op: 'timer.add', seconds: 300 }, swipeDown: { op: 'timer.add', seconds: -60 } },
    });
    // The widget's own bindings win; the gap (press) still comes from the defaults.
    expect(hintText(w, {}, now)).toBe(
      `tap pause${HINT_SEPARATOR}↑ +5m${HINT_SEPARATOR}↓ -1m${HINT_SEPARATOR}2× reset`,
    );
    expect(hintText(w, {}, now)).not.toContain('cancel');
  });

  it('never advertises more than one pair per gesture', () => {
    const w = widget({
      id: 'x', type: 'text', title: 'notes', body: 'hello',
      bindings: {
        press: { op: 'item.open' }, swipeUp: { op: 'page.prev' },
        swipeDown: { op: 'page.next' }, doublePress: { op: 'widget.save' },
      },
    });
    const hint = hintText(w);
    expect(hint.split(HINT_SEPARATOR)).toHaveLength(MAX_HINT_PAIRS);
    expect(hint).toBe(`tap open${HINT_SEPARATOR}↑ prev${HINT_SEPARATOR}↓ next${HINT_SEPARATOR}2× save`);
  });

  it('has no per-type strings left: a reader hint carries pages, and never says "back"', () => {
    const w = widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody });
    // The press turns the page forward and the down swipe does the same, so the band names
    // the swipe once and the press stays a working alias; the up swipe has nothing to go
    // back to from page one, so the band does not offer it.
    expect(hintText(w)).toBe(`↓ next`);
    expect(hintText(w)).not.toContain('back');
    const list = widget({ id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }] });
    expect(hintText(list)).toBe('tap open');
  });

  it('falls back to hold ask when nothing is bound', () => {
    expect(hintText(widget({ id: 'x', type: 'text', title: 'notes', body: 'hi', bindings: {} }))).toBe('hold ask');
  });

  it('names the menu action a confirm state is waiting on', () => {
    expect(confirmHint('Archive')).toBe(`tap again to archive${HINT_SEPARATOR}2× cancel`);
    expect(hintText(checklist(), { confirm: 'Archive' })).toBe(confirmHint('Archive'));
    expect(confirmHint('Mark as done')).toBe(`tap again to mark as done${HINT_SEPARATOR}2× cancel`);
    expect(getTextWidth(confirmHint('Archive'))).toBeLessThanOrEqual(INNER_W);
  });

  it('uses ASCII words where the firmware font has no glyph', () => {
    // The table's fallbacks are what the renderer would print on a font without ↑ ↓ ━.
    expect(GLYPHS.swipeUp.ascii).toBe('up');
    expect(GLYPHS.railOn.ascii).toBe('=');
    expect(glyphFor('swipeUp')).toBe('↑');
  });
});

describe('the hint verb follows the widget state', () => {
  const running = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
  const paused = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:00:00Z', durationSec: 720, paused: { remainingSec: 394 } } });

  it('says pause on a running timer and resume on a paused one, whatever op is bound', () => {
    expect(hintText(running(), {}, now)).toContain(`${glyphFor('press')} pause`);
    expect(hintText(paused(), {}, now)).toContain(`${glyphFor('press')} resume`);
    expect(stateIndicator(paused(), now)).toBe('paused');
    // The binding is the same op either way: only the state makes the verb differ.
    expect(withDefaults(paused()).bindings.press).toEqual({ op: 'timer.pause' });
    expect(hintVerb({ op: 'timer.resume' }, running())).toBe('pause');
  });

  it('says uncheck on the item the wearer is already on, and check on an open one', () => {
    const list = checklist();
    expect(hintText({ ...list, selected: 0 })).toContain(`${glyphFor('press')} uncheck`);
    expect(hintText({ ...list, selected: 1 })).toContain(`${glyphFor('press')} check`);
    expect(hintVerb({ op: 'item.toggle' }, { ...list, selected: 2 })).toBe('uncheck');
  });

  it('names undo only while there is something to undo', () => {
    const counters = [{ id: 'c0', label: 'us', value: 2 }, { id: 'c1', label: 'them', value: 1 }];
    const fresh = widget({ id: 's', type: 'counter', title: 'score', counters });
    // Each point verb names the player it goes to (R2), and undo waits for history.
    expect(hintText(fresh)).toBe(`${glyphFor('swipeUp')} +1 us${HINT_SEPARATOR}${glyphFor('swipeDown')} +1 them`);
    const undone = { ...fresh, undo: [{ counterId: 'c0', delta: 1 }] };
    expect(hintText(undone)).toBe(`${glyphFor('swipeUp')} +1 us${HINT_SEPARATOR}${glyphFor('swipeDown')} +1 them${HINT_SEPARATOR}${glyphFor('doublePress')} undo`);
    expect(hintVerb({ op: 'counter.undo' }, fresh)).toBe('undo');
  });
});

describe('title band', () => {
  it('drops the saved suffix and right-aligns the status', () => {
    const w = widget({ id: 's', type: 'checklist', title: 'groceries for sunday', savedFrom: 'lib1', items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }] });
    const title = renderPage(w, now).textObject[0]!.content;
    expect(title).not.toContain('saved');
    expect(title.startsWith('groceries for sunday')).toBe(true);
    expect(title.endsWith('1/2')).toBe(true);
    const left = title.replace(/ +1\/2$/, '');
    expect(left).toBe('groceries for sunday');
    expect(title.length - left.length).toBeGreaterThan(3);
    expect(getTextWidth(title)).toBeLessThanOrEqual(INNER_W);
  });

  it('carries timer, checklist and reader state', () => {
    const timer = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
    expect(titleText('pasta', stateIndicator(timer, now))).toBe('pasta');
    expect(titleText('pasta', '+1m')).toMatch(/^pasta +\+1m$/);
    const paused = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:00:00Z', durationSec: 720, paused: { remainingSec: 394 } } });
    expect(stateIndicator(paused, now)).toBe('paused');
    const up = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T11:59:00Z', durationSec: 720 } });
    expect(stateIndicator(up, now)).toBe("time's up");
    expect(stateIndicator(checklist(), now)).toBe('2/4');
    expect(stateIndicator(widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody, page: 1 }), now)).toBe(`2/${readerPages(widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody })).length}`);
  });

  it('keeps a +1m echo in the status slot until the renderer is told otherwise', () => {
    const timer = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
    const echo = renderPage(timer, now, 0, { status: '+1m' }).textObject[0]!.content;
    expect(echo.trimEnd().endsWith('+1m')).toBe(true);
  });

  it('truncates a long title on a word boundary with a measured ellipsis', () => {
    const title = titleText('groceries for sunday lunch with the whole family and a few neighbours', '3/8');
    expect(title).toContain('…');
    expect(title).not.toContain('...');
    expect(getTextWidth(title)).toBeLessThanOrEqual(INNER_W);
    expect(title).not.toMatch(/[a-z]…[a-z]/);
    const words = title.split('…')[0]!.trim().split(' ');
    expect(words.at(-1)).not.toBe('');
  });
});

describe('timer', () => {
  const timer = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:06:00Z', durationSec: 720 } });

  it('puts a 24-cell rail under the digits', () => {
    const body = bodyText(timer(), now, 0, { digits: 'text' });
    const lines = body.split('\n');
    expect(lines[3]!.trim()).toContain('06:00');
    const rail = lines[4]!.trim();
    expect([...rail]).toHaveLength(24);
    expect(rail).toContain(glyphFor('railOn'));
    expect(rail).toContain(glyphFor('railOff'));
    expect(getTextWidth(rail)).toBeLessThanOrEqual(INNER_W);
    expect(body.split('\n')).toHaveLength(bodyRows() - 1);
  });

  it('moves the minutes into the image and leaves the seconds and rail beneath it', () => {
    const w = timer();
    const page = renderPage(w, now);
    const image = page.imageObject?.[0];
    expect(image).toBeDefined();
    expect(image!.containerID).toBe(IDS.digits);
    expect(image!.width).toBe(DIGITS_FRAME.width);
    expect(image!.data).toHaveLength(image!.width * image!.height);
    expect(page.containerTotalNum).toBe(4);

    const body = bodyText(w, now);
    const lines = body.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]!.trim()).toBe(':00');
    const rail = lines[1]!.trim();
    expect([...rail]).toHaveLength(24);
    expect(rail).toBe(progressRail(360, 720));
    expect(getTextWidth(rail)).toBeLessThanOrEqual(INNER_W);
    // The seconds line sits under the image, not under the title band.
    const bodyBox = page.textObject[1]!;
    expect(bodyBox.yPosition).toBeGreaterThanOrEqual(DIGITS_BOX.yPosition + DIGITS_BOX.height);
    expect(bodyBox.yPosition + bodyBox.height).toBeLessThanOrEqual(BANDS.hint.y);
  });

  it('draws the text timer only when the caller asked for text', () => {
    const text = renderPage(timer(), now, 0, { digits: 'text' });
    expect(text.imageObject).toBeUndefined();
    expect(text.textObject[1]!.content).toContain('06:00');
  });

  it('keeps the hero digits on a timer longer than two digits of minutes, and puts the hour in them', () => {
    // 100 minutes: the cells hold two digits, so the hour takes them and the minutes move
    // under it. The timer keeps its number either way — a long timer used to fall back to a
    // text clock, which made duration decide whether there were digits.
    const long = widget({ id: 'l', type: 'countdown', title: 'broth', countdown: { endsAt: '2026-11-25T13:40:00Z', durationSec: 6000 } });
    expect(usesImageDigits(long)).toBe(true);
    expect(figureReading(long, now)).toMatchObject({ unit: 'hours', number: 1, sub: ':40:00' });
    const page = renderPage(long, now);
    expect(page.imageObject?.[0]?.data).toEqual(minuteFrame(1));
    expect(bodyText(long, now).split('\n')[0]!.trim()).toBe(':40:00');
  });

  it('holds the hero digits at 00 through time\'s up instead of shrinking to a text clock', () => {
    const up = widget({ id: 'u', type: 'countdown', title: 'tea', countdown: { endsAt: '2026-11-25T11:59:00Z', durationSec: 600 } });
    expect(usesImageDigits(up)).toBe(true);
    const page = renderPage(up, now);
    expect(page.containerTotalNum).toBe(4);
    expect(page.imageObject?.[0]?.data).toEqual(minuteFrame(0));
    const body = bodyText(up, now).split('\n');
    expect(body).toHaveLength(2);
    expect(body[0]!.trim()).toBe(':00');
    expect(body[1]!.trim()).toBe(progressRail(0, 600));
    expect(stateIndicator(up, now)).toBe("time's up");
  });

  it("stops advertising the pause once time is up, and keeps the minute and the reset", () => {
    const up = widget({ id: 'u', type: 'countdown', title: 'tea', countdown: { endsAt: '2026-11-25T11:59:00Z', durationSec: 600 } });
    expect(hintText(up, {}, now, 0)).toBe(
      `↑ +1m${HINT_SEPARATOR}↓ -1m${HINT_SEPARATOR}2× reset`,
    );
    expect(renderPage(up, now).textObject.find((t) => t.containerName === 'hint')?.content).toBe(
      `↑ +1m${HINT_SEPARATOR}↓ -1m${HINT_SEPARATOR}2× reset`,
    );
    // A timer still running keeps all four.
    const running = widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
    expect(hintText(running, {}, now, 0)).toBe(
      `tap pause${HINT_SEPARATOR}↑ +1m${HINT_SEPARATOR}↓ -1m${HINT_SEPARATOR}2× reset`,
    );
  });

  it('keeps the digits while paused and names the state in the title status', () => {
    const paused = widget({ id: 'p', type: 'countdown', title: 'tea', countdown: { endsAt: '2026-11-25T12:00:00Z', durationSec: 600, paused: { remainingSec: 394 } } });
    expect(usesImageDigits(paused)).toBe(true);
    expect(renderPage(paused, now).imageObject?.[0]?.data).toEqual(minuteFrame(6));
    expect(stateIndicator(paused, now)).toBe('paused');
    expect(renderPage(paused, now).textObject[0]!.content).toMatch(/tea +paused$/);
    expect(bodyText(paused, now).split('\n')[0]!.trim()).toBe(':34');
  });

  it('empties the rail as the time runs out', () => {
    expect(progressRail(0, 720)).toBe(glyphFor('railOff').repeat(24));
    expect(progressRail(720, 720)).toBe(glyphFor('railOn').repeat(24));
    expect([...progressRail(360, 720)].filter((c) => c === glyphFor('railOn'))).toHaveLength(12);
  });

  it("pulses between 4 and 1 so the digits never vanish", () => {
    expect(pulseBrightness(1)).toBe(1);
    expect(pulseBrightness(2)).toBe(4);
    expect(pulseBrightness(1)).toBeGreaterThan(BRIGHTNESS.off);
  });
});

describe('checklist', () => {
  const rows = (w: Widget) => renderPage(w, now).textObject.find((t) => t.containerName === 'body')!.content.split('\n');
  const flat = (rowsOut: string[]) => rowsOut.map((r) => r.replace(/\s+/g, ' ').trim());

  it('marks done and open items, in the order they were given', () => {
    const page = renderPage(checklist(), now);
    // A checklist's rows change a value in place, so they are a text body (§4.5): our own
    // mark on the selected row, the cell leading, and the order the widget was given.
    expect(page.listObject).toBeUndefined();
    expect(flat(rows(checklist()))).toEqual(['› ● eggs', '○ milk', '● basil', '○ garlic']);
    expect(page.itemOrder).toEqual([0, 1, 2, 3]);
    expect(rowToItem(checklist(), 0)).toBe(0);
    expect(itemRow(checklist(), 3)).toBe(3);
  });

  it('keeps the row it ticked exactly where the wearer had it', () => {
    // The wearer is on milk and ticks it: the mark stays on that row and no row moves,
    // which is the whole point of the text host (a rebuilt list would reorder itself).
    const w = { ...withDefaults(checklist()), selected: 1, items: checklist().items!.map((it, i) => (i === 1 ? { ...it, done: true } : it)) };
    expect(flat(rows(w))).toEqual(['● eggs', '› ● milk', '● basil', '○ garlic']);
  });

  it('holds whole rows of the body and never clips one', () => {
    const lines = rows(checklist());
    expect(lines.length).toBeLessThanOrEqual(TEXT_HOST_ROWS);
    expect(lines.length).toBe(textHostRows(checklist(), REGIONS.body).length);
    for (const line of lines) expect(getTextWidth(line)).toBeLessThanOrEqual(INNER_W);
  });

  it('keeps plain lists in their own order', () => {
    const w = widget({ id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }, { id: 'b', label: 'two' }] });
    expect(renderPage(w, now).listObject?.[0]?.itemContainer.itemName).toEqual(['one', 'two']);
    expect(renderPage(w, now).itemOrder).toEqual([0, 1]);
  });
});

describe('rows and pagination', () => {
  it('holds at most a page of whole rows of prose', () => {
    const w = widget({ id: 'x', type: 'text', title: 'notes', body: readerBody });
    const body = renderPage(w, now).textObject[1]!.content;
    expect(measureTextWrap(body, INNER_W).lineCount).toBeLessThanOrEqual(PROSE_ROWS);
    expect(body.endsWith('…')).toBe(true);
    expect(body).not.toContain('...');
  });

  it('splits a long reader page instead of cutting it off', () => {
    const w = widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody });
    const pages = readerPages(w);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(measureTextWrap(p, INNER_W).lineCount).toBeLessThanOrEqual(PROSE_ROWS);
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(readerBody.replace(/\s+/g, ' '));
    expect(pages.join('')).not.toContain('…');
  });

  it('re-splits page arrays the backend built too tall', () => {
    const tall = paginateText(readerBody + ' ' + readerBody)[0]!;
    const w = widget({ id: 'r', type: 'reader', title: 'invoice', pages: ['short page', tall], page: 0 });
    const pages = readerPages(w);
    expect(pages[0]).toBe('short page');
    for (const p of pages) expect(measureTextWrap(p, INNER_W).lineCount).toBeLessThanOrEqual(PROSE_ROWS);
    expect(stateIndicator({ ...w, page: 1 }, now)).toBe(`2/${pages.length}`);
  });

  it('shows the page the widget asks for and holds the last one', () => {
    const w = widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody, page: 1 });
    const pages = readerPages(w);
    expect(bodyText(w, now)).toBe(pages[1]);
    expect(bodyText({ ...w, page: 99 }, now)).toBe(pages.at(-1));
  });

  it('keeps every row of a short body untouched', () => {
    expect(fitRows('call the plumber')).toBe('call the plumber');
    expect(paginateText('')).toEqual(['']);
  });
});

describe('the menu is data', () => {
  const plugin = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } as const;
  const withRows = () => widget({
    id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }],
    menu: [{ label: 'Archive', action: plugin }, { label: 'open next', action: plugin }],
  });
  const labels = (w: Widget) => renderPage(w, now).menuObject?.menuItems.map((m) => m.itemName);

  it('puts the widget own rows first, in widget.menu order, then Save, Reset, Close', () => {
    expect(labels(withRows())).toEqual(['Archive', 'open next', 'Save', 'Reset', 'Close']);
  });

  it('is exactly the three constants when the widget has no plugin rows', () => {
    expect(labels(checklist())).toEqual(['Save', 'Reset', 'Close']);
    expect(labels(widget({ id: 'x', type: 'text', title: 'notes', body: 'hi' }))).toEqual(['Save', 'Reset', 'Close']);
  });

  it('mints one id per row, numbered from 1, and maps each id to the row it draws', () => {
    const page = renderPage(withRows(), now);
    expect(page.menuObject?.menuItems.map((m) => m.itemID)).toEqual([1, 2, 3, 4, 5]);
    expect(page.menuMap[1]).toEqual({ label: 'Archive', action: plugin });
    expect(page.menuMap[3]).toEqual({ label: 'Save', action: { op: 'widget.save' } });
    expect(page.menuMap[4]).toEqual({ label: 'Reset', action: { op: 'widget.reset' } });
    expect(page.menuMap[5]).toEqual({ label: 'Close', action: { op: 'widget.close' } });
  });

  it('carries the lifecycle ops as ordinary widget ops, with no reserved close id', () => {
    const page = renderPage(checklist(), now);
    const ids = Object.keys(page.menuMap).map(Number);
    expect(ids).toEqual([1, 2, 3]);
    // No reserved id anywhere: the old hard-coded Close row and its `99 -> 'close'`
    // case are gone, so no id outside 1..rows exists to pick.
    expect(page.menuMap[99]).toBeUndefined();
    expect(page.menuObject?.menuItems.some((m) => m.itemID === 99)).toBe(false);
    expect(page.menuObject?.menuItems.map((m) => m.itemID)).toEqual(ids);
  });

  it('draws no menu at all on the home page, which is not a widget', () => {
    const page = renderPage(widget({ id: 'idle', type: 'text', title: 'lens on demand', body: 'hi' }), now, 0, { menu: false });
    expect(page.menuObject).toBeUndefined();
    expect(page.menuMap).toEqual({});
  });

  it('never names menu press, on home or on a widget: home has no menu to open', () => {
    expect(HOME_HINT).not.toContain('menu');
    expect(HOME_HINT_ROWS).not.toContain('menu');
    for (const w of [checklist(), withRows()]) {
      expect(hintText(w, {}, now, 0)).not.toContain('menu');
      expect(hintText(w, {}, now, 0)).not.toContain(`${glyphFor('hold')}`);
    }
  });
});

describe('page shape', () => {
  it('fits every widget in three containers with one event capture', () => {
    const page = renderPage(checklist(), now);
    expect(page.containerTotalNum).toBe(3);
    const captures = [...page.textObject, ...(page.listObject ?? [])].filter((c) => c.isEventCapture === 1);
    expect(captures).toHaveLength(1);
    expect(page.textObject[0]!.width).toBe(CANVAS.width);
    expect(page.menuObject?.menuItems.at(-1)?.itemName).toBe('Close');
  });

  it('fits the hint band for every widget type', () => {
    const widgets: Widget[] = [
      checklist(),
      widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } }),
      widget({ id: 'n', type: 'counter', title: 'score', counters: [{ id: 'c0', label: 'me', value: 1 }, { id: 'c1', label: 'sam', value: 2 }] }),
      widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody }),
      widget({ id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }] }),
      widget({ id: 'x', type: 'text', title: 'notes', body: 'hi' }),
    ];
    for (const w of widgets) {
      const page = renderPage(w, now);
      expect(getTextWidth(page.textObject[0]!.content)).toBeLessThanOrEqual(INNER_W);
      expect(getTextWidth(page.textObject.at(-1)!.content)).toBeLessThanOrEqual(INNER_W);
    }
  });
});
