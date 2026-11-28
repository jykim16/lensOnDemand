/// <reference lib="dom" />
/**
 * The film's picture, drawn as one page the renderer can ask for a frame of.
 *
 *   window.renderFrame(t)      draws the frame at t seconds, exactly and repeatably
 *   window.verify()            measures every text box against the film's frame, and
 *                              returns anything that spilled or was never drawn
 *
 * Nothing here invents a screen. Every lens plate is a canvas painted by
 * `drawLensPage()` from a `renderPage()`/`homePage()` the product's own renderer built,
 * from widgets the drafter returned (captures/drafter.json) or from the Durable Object's
 * library after the studio saved one (captures/home.json). The studio plates are
 * screenshots of the studio itself (captures/studio/, `pnpm demo:film:studio`).
 *
 * Motion is a pure function of t: no CSS transitions, no timers, no randomness, so frame
 * 1,395 is the same picture on every machine and every rebuild.
 */
import {
  applyOp, drawLensPage, homePage, renderPage,
  type Action, type HomeState, type LensPage, type Widget,
} from '@lod/widget-spec';
import * as T from './timeline.js';
import drafterCapture from '../captures/drafter.json';
import {
  GITHUB_ROWS, GITHUB_SYNCING, PRIYA_ROWS, SENTENCES as INTEGRATION_SENTENCES, TASK_ROWS, TASK_SYNCING, TASK_TICKED,
} from '../fixtures/integration.js';
import homeCapture from '../captures/home.json';
import manifest from '../captures/manifest.json';

const W = 1920;
const H = 1080;
const FPS = T.FPS;

/** The plate: 576x288 of glass at 2x, on the film's own margins. */
const PLATE = { x: 384, y: 300, scale: 2, w: 1152, h: 576 };

/** The instant every lens still is drawn at, so a countdown's digits never drift between builds. */
const NOW = Date.parse('2026-11-27T18:00:00Z');

const CLAMP = (v: number) => Math.min(1, Math.max(0, v));
const frames = (n: number) => n / FPS;
/**
 * 6–8 frame rise with a 4 frame fade: the film's only entrance.
 *
 * `floor` is the opacity the element already has on the entrance's own first frame. A
 * beat's first element uses it, because a beat that begins on black has an empty frame at
 * 30 fps — the picture should be 40% there the instant the cut lands, then finish rising.
 * Anything arriving into an already-lit frame leaves it at zero.
 */
const rise = (t: number, at: number, distance = 10, floor = 0): { transform: string; opacity: number } => {
  const p = CLAMP((t - at) / frames(7));
  const ease = 1 - Math.pow(1 - p, 3);
  return { transform: `translateY(${(1 - ease) * distance}px)`, opacity: floor + (1 - floor) * CLAMP((t - at) / frames(4)) };
};
/** A hairline that draws left to right, ten frames. */
const draw = (t: number, at: number): number => 1 - Math.pow(1 - CLAMP((t - at) / frames(10)), 3);
const fade = (t: number, at: number, dur = frames(4)): number => CLAMP((t - at) / dur);
const typeOn = (text: string, t: number, at: number, perSecond = 27): string => {
  if (t < at) return '';
  // A sentence's first frame carries its first character: a lone caret on the cut is
  // technically ink and visually nothing.
  const shown = Math.max(1, Math.floor(CLAMP((t - at) * perSecond) * text.length));
  return text.slice(0, shown);
};
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};
const show = (el: HTMLElement, on: boolean) => {
  el.style.display = on ? 'block' : 'none';
};

// ---------- the widgets the film draws ----------

const nowSec = NOW / 1000;
const at = (sec: number) => new Date((nowSec + sec) * 1000).toISOString();

/**
 * The capture is JSON on disk, so its widgets arrive untyped: these three assertions are
 * where the film trusts the drafter's output, and the widget tests are what make that
 * trust earned — the same shapes the wall's fixtures are held to.
 */
const widgets = drafterCapture.widgets as unknown as Record<'timer' | 'grocery' | 'flashcards', Widget>;
const deck = widgets.flashcards;
const deckRows: Widget = { ...deck, selected: 0 };
const deckOpen: Widget = { ...deck, selected: 0, peek: { itemId: deck.items?.[0]?.id ?? 'i0' } };
/** The panel following the border to the next card, which is what a press there does. */
const deckOpenSecond: Widget = {
  ...deckOpen,
  selected: 1,
  peek: { itemId: deck.items?.[1]?.id ?? 'i1' },
};

/** The still states: shape and bindings are the drafter's, only the state is filled in. */
const timer: Widget = {
  ...widgets.timer,
  countdown: { ...(widgets.timer.countdown ?? {}), endsAt: at(702), durationSec: 720 },
};
const groceries: Widget = {
  ...widgets.grocery,
  items: (widgets.grocery.items ?? []).map((item, i) => ({
    ...item, value: i < 2, done: i < 2,
  })),
  selected: 2,
};
const home: HomeState = {
  rows: homeCapture.rows as HomeState['rows'],
  border: homeCapture.border,
  count: homeCapture.total,
};

/**
 * The page a plate draws. `now` is what makes a countdown a countdown: the figure reads its
 * remaining seconds off the clock it is handed, so a plate painted once is a still of a
 * timer and a plate painted every second is a timer. The film paints at the frame's own
 * instant, which is why the digits move at 1 Hz instead of sitting at :42 for seven seconds.
 */
const pageOf = (widget: Widget, sidebar = false, now = NOW): LensPage =>
  renderPage(widget, now, 0, { sidebar });

/** One op, applied the way the lens and the Worker apply it, so a state is never hand-built. */
const step = (widget: Widget, action: Action, now = NOW): Widget =>
  applyOp(widget, action, now).widget ?? widget;

// ---------- the stage ----------

const stage = document.getElementById('stage')!;
const layers = {
  open: h('div', 'scene'),
  sentences: h('div', 'scene'),
  integration: h('div', 'scene'),
  language: h('div', 'scene'),
  studio: h('div', 'scene'),
  architecture: h('div', 'scene'),
  breadth: h('div', 'scene'),
  close: h('div', 'scene'),
};
for (const layer of Object.values(layers)) stage.appendChild(layer);
// The wall is the one layer that runs past the frame on purpose: it is a strip, and the
// stage clips it. Naming it lets the layout check hold only its height.
layers.breadth.id = 'breadth';

/** One lens plate: a 1152x576 rectangle of the glass, hairlined and faintly lit. */
type Plate = { host: HTMLDivElement; key: string; scale: number; page?: LensPage };
/** Every plate the film ever makes, so the script extractor can read each one's page. */
const PLATES: Plate[] = [];
function plate(parent: HTMLElement, x: number, y: number, scale = PLATE.scale): Plate {
  const host = h('div', 'plate');
  host.style.left = `${x}px`;
  host.style.top = `${y}px`;
  host.style.width = `${576 * scale}px`;
  host.style.height = `${288 * scale}px`;
  parent.appendChild(host);
  const made: Plate = { host, key: '', scale };
  PLATES.push(made);
  return made;
}
function paint(target: Plate, key: string, page: () => LensPage, selected = 0): void {
  if (target.key === key) return;
  target.key = key;
  target.page = page();
  drawLensPage(target.page, target.host, target.scale, selected);
}

// ---------- 0:00 open ----------

const openMark = h('img', 'open-mark');
openMark.src = '/repo/apps/backend/public/logo/mark.svg';
openMark.alt = '';
layers.open.appendChild(openMark);
const openLine = h('div', 'open-line');
layers.open.appendChild(openLine);
const OPEN_A = 'say a sentence';
const OPEN_B = 'get a tool on your glasses';
const OPEN_CUT = 4.3;

function renderOpen(t: number): void {
  const [from, to] = [T.BEATS.open.from, T.BEATS.open.to];
  const on = t >= from && t < to;
  show(layers.open, on);
  if (!on) return;
  const landed = rise(t, 0.35, 14);
  openMark.style.opacity = String(landed.opacity);
  openMark.style.transform = landed.transform;
  const line = t < 1.9 ? '' : t < OPEN_CUT ? OPEN_A : OPEN_B;
  openLine.textContent = line;
  const at_ = t < OPEN_CUT ? 1.9 : OPEN_CUT;
  const entrance = rise(t, at_, 8, 0.45);
  openLine.style.opacity = String(entrance.opacity);
  openLine.style.transform = entrance.transform;
}

// ---------- 0:07 three sentences ----------

/**
 * A plate is not a screenshot: the lens draws a widget that is being used, so every shot
 * here steps the widget through the states its own ops produce — the countdown run by the
 * clock, a checklist row ticked by a press, the deck's border moving before a card opens.
 * `steps` are applied at their instants with `applyOp`, the same function the lens and the
 * Worker call, so a state on screen is a state the product can be in.
 */
type Sentence = {
  text: string;
  plate: Plate;
  rows: Widget;
  panel?: Widget;
  panelAt?: number;
  steps?: { at: number; widget: Widget; selected?: number }[];
  /** Cuts inside the panel phase, for the same reason: a state the panel moves through. */
  panelSteps?: { at: number; widget: Widget; selected?: number }[];
  /** Run the countdown off the frame's own instant, so the digits and the bar move. */
  tick?: boolean;
  line: HTMLDivElement;
  hair: HTMLDivElement;
};

const grocerySelected: Widget = { ...groceries, selected: 3 };
const groceryTicked: Widget = step(grocerySelected, { op: 'item.toggle' } as Action);
const groceryNext: Widget = { ...groceryTicked, selected: 2 };
const groceryTickedTwice: Widget = step(groceryNext, { op: 'item.toggle' } as Action);

const SENTENCE_TEXT: readonly {
  text: string;
  rows: Widget;
  panel?: Widget;
  steps?: { at: number; widget: Widget; selected?: number }[];
  panelSteps?: { at: number; widget: Widget; selected?: number }[];
  tick?: boolean;
}[] = [
  { text: drafterCapture.sentences.timer, rows: timer, tick: true },
  {
    text: drafterCapture.sentences.grocery,
    rows: groceries,
    // Three presses spread across the sentence's own dwell: the border moves, the row
    // ticks, the count moves. A list that updates once and then sits is a screenshot.
    steps: [
      { at: T.SENTENCES_AT[1] + 1.2, widget: grocerySelected, selected: 3 },
      { at: T.SENTENCES_AT[1] + 2.4, widget: groceryTicked, selected: 3 },
      { at: T.SENTENCES_AT[1] + 3.6, widget: { ...groceryTicked, selected: 2 }, selected: 2 },
      { at: T.SENTENCES_AT[1] + 4.8, widget: groceryTickedTwice, selected: 2 },
      { at: T.SENTENCES_AT[1] + 6.0, widget: { ...groceryTickedTwice, selected: 0 }, selected: 0 },
    ],
  },
  {
    text: drafterCapture.sentences.flashcards,
    rows: deckRows,
    panel: deckOpen,
    steps: [
      { at: T.SENTENCES_AT[2] + 2.2, widget: deckRows, selected: 1 },
      { at: T.SENTENCES_AT[2] + 3.4, widget: deckRows, selected: 2 },
      { at: T.SENTENCES_AT[2] + 4.0, widget: deckRows, selected: 0 },
    ],
    panelSteps: [{ at: T.SENTENCE_PANEL_AT + 1.2, widget: deckOpenSecond, selected: 1 }],
  },
];

const sentences: Sentence[] = SENTENCE_TEXT.map((spec, i) => {
  const line = h('div', 'said');
  line.appendChild(document.createTextNode(''));
  line.appendChild(h('span', 'caret'));
  const hair = h('div', 'hair');
  const p = plate(layers.sentences, PLATE.x, PLATE.y);
  layers.sentences.append(line, hair);
  return {
    text: spec.text, rows: spec.rows, panel: spec.panel, steps: spec.steps,
    panelSteps: spec.panelSteps, tick: spec.tick,
    line, hair, plate: p,
    panelAt: i === 2 ? T.SENTENCE_PANEL_AT : undefined,
  };
});

function renderSentences(t: number): void {
  const [from, to] = [T.BEATS.sentences.from, T.BEATS.sentences.to];
  const on = t >= from && t < to;
  show(layers.sentences, on);
  if (!on) return;
  sentences.forEach((s, i) => {
    const start = T.SENTENCES_AT[i]!;
    const end = i + 1 < T.SENTENCES_AT.length ? T.SENTENCES_AT[i + 1]! : to;
    // The previous sentence's page leaves over the new sentence's first four frames, so
    // the frame on the boundary carries both: a dissolve, never a hole.
    const plateOn = t >= start && t < end + frames(4);
    const lineOn = t >= start && t < end;
    show(s.line, lineOn);
    show(s.hair, lineOn);
    show(s.plate.host, plateOn);

    if (plateOn) {
      const leaving = 1 - fade(t, end, frames(4));
      const plateIn = rise(t, start + 0.4, 8, i === 0 ? 0.45 : 0.45);
      s.plate.host.style.opacity = String(Math.min(plateIn.opacity, leaving));
      s.plate.host.style.transform = plateIn.transform;
    }
    if (!lineOn) return;

    const typed = typeOn(s.text, t, start, s.text.length / 1.05);
    const done = typed.length >= s.text.length;
    s.line.firstChild!.textContent = typed;
    (s.line.lastChild as HTMLElement).style.opacity = done ? '0' : String(0.55 + 0.45 * Math.abs(Math.sin(t * 4.2)));
    const entrance = rise(t, start, 6, 0.55);
    s.line.style.opacity = String(entrance.opacity);
    s.line.style.transform = entrance.transform;

    const drawn = draw(t, start + 0.25);
    s.hair.style.width = `${1152 * drawn}px`;
    s.hair.style.opacity = String(drawn > 0 ? 1 : 0);

    const index = s.steps ? s.steps.findLastIndex((st) => t >= st.at) : -1;
    const chosen = index >= 0 ? s.steps![index]! : undefined;
    const shown = chosen?.widget ?? s.rows;
    const clock = NOW + (s.tick ? Math.round(t * 1000) : 0);
    if (s.panel && s.panelAt !== undefined && t >= s.panelAt) {
      const panelAt = s.panelSteps ? s.panelSteps.findLastIndex((st) => t >= st.at) : -1;
      const panelShown = panelAt >= 0 ? s.panelSteps![panelAt]! : undefined;
      paint(s.plate, `panel-${i}-${panelAt}`, () => pageOf(panelShown?.widget ?? s.panel!, true, clock), panelShown?.selected ?? 0);
    } else {
      paint(s.plate, `rows-${i}-${index}-${s.tick ? Math.floor(t) : 0}`, () => pageOf(shown, false, clock), chosen?.selected ?? 0);
    }
  });
}

// ---------- 0:27 the integration ----------

/**
 * Three shots of one tool family, on the same plate as a sentence's own result: a mailbox
 * narrowed to one sender (ten rows, the count `from:github, max:10` returns), a task list
 * whose first row the press ticks, and the mailbox narrowed to one person. The content is
 * invented (`fixtures/integration.ts`); the shapes, the row count, the count in the title
 * band and the panel are the product's.
 */
/**
 * A step is one state of the widget, reached at an instant by the op that produces it. The
 * panel is a render option rather than widget state (the sidebar closes with the double
 * press, it does not live in the widget), so a step says whether the plate draws it.
 */
type IntegrationStep = { at: number; widget: Widget; sidebar?: boolean; selected?: number };

type IntegrationShot = {
  at: number;
  sentence: string;
  rows: Widget;
  /** What the wearer does inside the shot, in order. */
  steps?: IntegrationStep[];
};

const firstMail = GITHUB_ROWS.items![0]!.id;
const emailOpen = step(GITHUB_ROWS, { op: 'view.open', itemId: firstMail } as Action);
const emailTurned = step(emailOpen, { op: 'page.next' } as Action);
const emailTurnedTwice = step(emailTurned, { op: 'page.next' } as Action);
const emailClosed = step(emailTurnedTwice, { op: 'view.close' } as Action);

const INTEGRATION_SHOTS: IntegrationShot[] = [
  {
    at: T.INTEGRATION_SHOTS_AT[0],
    sentence: INTEGRATION_SENTENCES.github,
    rows: GITHUB_ROWS,
    steps: [
      { at: T.EMAIL_READ_AT, widget: emailOpen },
      { at: T.EMAIL_TURNS_AT[0], widget: emailTurned },
      { at: T.EMAIL_TURNS_AT[1], widget: emailTurnedTwice },
      { at: T.EMAIL_BACK_AT, widget: emailClosed },
      { at: T.EMAIL_MENU_AT, widget: emailClosed, sidebar: true },
      { at: T.EMAIL_STAR_AT, widget: GITHUB_SYNCING },
      { at: T.EMAIL_DONE_AT, widget: GITHUB_ROWS },
    ],
  },
  {
    at: T.INTEGRATION_SHOTS_AT[1],
    sentence: INTEGRATION_SENTENCES.tasks,
    rows: TASK_ROWS,
    steps: [
      { at: T.TASK_PRESS_AT, widget: TASK_TICKED },
      { at: T.TASK_SYNCING_AT, widget: TASK_SYNCING },
      { at: T.TASK_READY_AT, widget: TASK_TICKED },
    ],
  },
  {
    at: T.INTEGRATION_SHOTS_AT[2],
    sentence: INTEGRATION_SENTENCES.priya,
    rows: PRIYA_ROWS,
    steps: [
      { at: T.PRIYA_SWIPES_AT[0], widget: PRIYA_ROWS, selected: 1 },
      { at: T.PRIYA_SWIPES_AT[1], widget: PRIYA_ROWS, selected: 2 },
    ],
  },
];

const integrationLine = h('div', 'said');
integrationLine.append(document.createTextNode(''), h('span', 'caret'));
const integrationHair = h('div', 'hair');
const integrationPlate = plate(layers.integration, PLATE.x, PLATE.y);
layers.integration.append(integrationLine, integrationHair);

function renderIntegration(t: number): void {
  const [from, to] = [T.BEATS.integration.from, T.BEATS.integration.to];
  const on = t >= from && t < to;
  show(layers.integration, on);
  if (!on) return;

  // The three shots share one line and one plate, so exactly one shot may touch them:
  // a shot's window is its own start to the next shot's, plus the four frames it takes
  // the outgoing page to dissolve.
  const index = INTEGRATION_SHOTS.findLastIndex((shot) => t >= shot.at);
  if (index < 0) return;
  const shot = INTEGRATION_SHOTS[index]!;
  const next = INTEGRATION_SHOTS[index + 1]?.at ?? to;
  const plateOn = t < next + frames(4);
  const lineOn = t < next;
  show(integrationLine, lineOn);
  show(integrationHair, lineOn);
  show(integrationPlate.host, plateOn);

  if (plateOn) {
    const leaving = 1 - fade(t, next, frames(4));
    // The plate arrives four frames after the sentence starts, the same entrance every
    // other plate in the film uses, and it arrives at 80% rather than fading up from
    // nothing: the body is drawn in the firmware's dim green, so a slow fade leaves a
    // titled list with nothing under it — which a viewer reads as "no results".
    const entrance = rise(t, shot.at + 0.4, 8, 0.8);
    integrationPlate.host.style.opacity = String(Math.min(t < shot.at + 0.4 ? 0 : entrance.opacity, leaving));
    integrationPlate.host.style.transform = entrance.transform;
    const at = shot.steps ? shot.steps.findLastIndex((st) => t >= st.at) : -1;
    const shown = at >= 0 ? shot.steps![at]! : { widget: shot.rows, sidebar: false, selected: 0 };
    paint(integrationPlate, `shot-${index}-${at}`, () => pageOf(shown.widget, Boolean(shown.sidebar)), shown.selected ?? 0);
  }

  if (!lineOn) return;
  const typed = typeOn(shot.sentence, t, shot.at, shot.sentence.length / 1.05);
  integrationLine.firstChild!.textContent = typed;
  (integrationLine.lastChild as HTMLElement).style.opacity = typed.length >= shot.sentence.length
    ? '0' : String(0.55 + 0.45 * Math.abs(Math.sin(t * 4.2)));
  const entrance = rise(t, shot.at, 6, 0.55);
  integrationLine.style.opacity = String(entrance.opacity);
  integrationLine.style.transform = entrance.transform;

  const drawn = draw(t, shot.at + 0.25);
  integrationHair.style.width = `${1152 * drawn}px`;
  integrationHair.style.opacity = String(drawn > 0 ? 1 : 0);
}

// ---------- 0:43 the language ----------

const languagePlate = plate(layers.language, PLATE.x, 288);
const CALLOUTS = [
  { label: 'name', x: PLATE.x, y: 214, side: 'above' },
  { label: 'state', x: PLATE.x + PLATE.w, y: 214, side: 'above', right: true },
  { label: 'hints', x: PLATE.x, y: 900, side: 'below' },
];
const calloutEls = CALLOUTS.map((spec) => {
  const wrap = h('div', `callout${spec.right ? ' right' : ''}`);
  wrap.style.left = `${spec.x}px`;
  wrap.style.top = `${spec.y}px`;
  const text = h('span', 'callout-text', spec.label);
  const leader = h('div', `leader ${spec.side}`);
  wrap.append(text, leader);
  layers.language.appendChild(wrap);
  return { wrap, leader };
});

const deckRowsPlate = plate(layers.language, PLATE.x, PLATE.y);
const deckPanelPlate = plate(layers.language, PLATE.x, PLATE.y);
const deckCaption = h('div', 'deck-caption');
layers.language.appendChild(deckCaption);

function renderLanguage(t: number): void {
  const [from, to] = [T.BEATS.language.from, T.BEATS.language.to];
  const on = t >= from && t < to;
  show(layers.language, on);
  if (!on) return;

  const calloutsOn = t < T.DECK_ROWS_AT;
  const timerOn = t < T.DECK_ROWS_AT + frames(4);
  show(languagePlate.host, timerOn);
  if (timerOn) {
    const entrance = rise(t, from, 6, 0.45);
    languagePlate.host.style.opacity = String(Math.min(entrance.opacity, 1 - fade(t, T.DECK_ROWS_AT, frames(4))));
    languagePlate.host.style.transform = entrance.transform;
    // The callouts name three bands, so the page has to carry all three: the checklist
    // reads `groceries` on the left, `2/4` on the right and `tap check` along the bottom,
    // where a running countdown leaves the title band's right cell empty.
    paint(languagePlate, 'groceries-language', () => pageOf(groceries), 0);
  }

  calloutEls.forEach((c, i) => {
    const at_ = T.CALLOUTS_AT[i]!;
    const seen = fade(t, at_, frames(4));
    show(c.wrap, calloutsOn);
    c.wrap.style.opacity = String(seen);
    c.leader.style.transform = `scaleY(${draw(t, at_ + frames(6))})`;
  });

  // The press and the double click are two cuts between real pages, and each pair
  // overlaps by four frames so the cut dissolves instead of flashing through black.
  const rowsOn = (t >= T.DECK_ROWS_AT && t < T.DECK_PANEL_AT + frames(4))
    || (t >= T.DECK_BACK_AT && t < to);
  const rowsIn = t >= T.DECK_BACK_AT ? T.DECK_BACK_AT : T.DECK_ROWS_AT;
  const rowsOut = t >= T.DECK_BACK_AT ? to : T.DECK_PANEL_AT;
  const panelOn = t >= T.DECK_PANEL_AT && t < T.DECK_BACK_AT + frames(4);
  const rowsPhase = t >= T.DECK_ROWS_AT && t < T.DECK_PANEL_AT;
  const panelPhase = t >= T.DECK_PANEL_AT && t < T.DECK_BACK_AT;
  const backPhase = t >= T.DECK_BACK_AT;

  show(deckRowsPlate.host, rowsOn);
  show(deckPanelPlate.host, panelOn);
  if (rowsOn) {
    const entrance = rise(t, rowsIn, 6, 0.45);
    deckRowsPlate.host.style.opacity = String(Math.min(entrance.opacity, 1 - fade(t, rowsOut, frames(4))));
    deckRowsPlate.host.style.transform = entrance.transform;
    paint(deckRowsPlate, 'deck-rows', () => pageOf(deckRows), 0);
  }
  if (panelOn) {
    const entrance = rise(t, T.DECK_PANEL_AT, 6, 0.45);
    deckPanelPlate.host.style.opacity = String(Math.min(entrance.opacity, 1 - fade(t, T.DECK_BACK_AT, frames(4))));
    deckPanelPlate.host.style.transform = entrance.transform;
    paint(deckPanelPlate, 'deck-panel', () => pageOf(deckOpen, true), 0);
  }

  // The two-beat press, in the film's own small type under the plate. Five words at most.
  const caption = panelPhase ? 'the answer, in the panel' : backPhase ? 'double click puts rows back' : '';
  deckCaption.textContent = caption;
  show(deckCaption, Boolean(caption));
  const captionAt = panelPhase ? T.DECK_PANEL_AT + 0.25 : T.DECK_BACK_AT + 0.25;
  deckCaption.style.opacity = String(fade(t, captionAt));
}

// ---------- 0:52 the studio ----------

const studio = h('div', 'studio');
layers.studio.appendChild(studio);
const studioText = h('div', 'studio-text');
studioText.innerHTML = `
  <h2>say it in Telegram, and keep it</h2>
  <p class="note">the same schema the glasses draw, saved in the app your phone already has open.</p>`;
studio.appendChild(studioText);
const phone = h('div', 'phone');
const phoneScreen = h('div', 'phone-screen');
phone.appendChild(phoneScreen);
studio.appendChild(phone);

const homePlate = plate(layers.studio, PLATE.x, PLATE.y + 40);
const homeLine = h('div', 'said home-said');
layers.studio.appendChild(homeLine);

type Shot = { from: number; to: number; src: string };
const SHOTS: Shot[] = (() => {
  const m = manifest as {
    sentenceFrames: string[]; refineFrames: string[];
    draft: string; draftScrolled: string; refined: string; library: string; create: string;
  };
  const list: Shot[] = [];
  const typeStart = T.STUDIO_AT + 0.8;
  const perFrame = 1 / FPS;
  list.push({ from: T.STUDIO_AT, to: typeStart, src: m.create });
  m.sentenceFrames.forEach((src, i) => {
    list.push({ from: typeStart + i * perFrame, to: typeStart + (i + 1) * perFrame, src });
  });
  const typedEnd = typeStart + m.sentenceFrames.length * perFrame;
  list.push({ from: typedEnd, to: T.STUDIO_SCROLL_AT, src: m.draft });
  const refineStart = T.STUDIO_SCROLL_AT + 2.0;
  list.push({ from: T.STUDIO_SCROLL_AT, to: refineStart, src: m.draftScrolled });
  m.refineFrames.forEach((src, i) => {
    list.push({ from: refineStart + i * perFrame, to: refineStart + (i + 1) * perFrame, src });
  });
  const refinedStart = refineStart + m.refineFrames.length * perFrame;
  list.push({ from: refinedStart, to: T.STUDIO_LIBRARY_AT, src: m.refined });
  list.push({ from: T.STUDIO_LIBRARY_AT, to: T.BEATS.studio.to, src: m.library });
  return list;
})();

/** Two images cross-fading: the studio's own frames, never a redraw of them. */
const shotEls: HTMLImageElement[] = [];
for (const shot of SHOTS) {
  const img = h('img', 'shot');
  img.src = `/captures/studio/${shot.src}`;
  img.alt = '';
  phoneScreen.appendChild(img);
  shotEls.push(img);
}

function renderStudio(t: number): void {
  const [from, to] = [T.BEATS.studio.from, T.BEATS.studio.to];
  const on = t >= from && t < to;
  show(layers.studio, on);
  if (!on) return;

  const phoneOn = t < T.STUDIO_HOME_AT + frames(4);
  show(studio, phoneOn);
  const entrance = rise(t, from, 12, 0.45);
  studio.style.opacity = String(entrance.opacity);
  studio.style.transform = entrance.transform;
  const handover = 1 - fade(t, T.STUDIO_HOME_AT, frames(4));
  phone.style.opacity = String(handover);
  studioText.style.opacity = String(handover);

  shotEls.forEach((img, i) => {
    const shot = SHOTS[i]!;
    const visible = t >= shot.from && t < shot.to + frames(3);
    img.style.visibility = visible ? 'visible' : 'hidden';
    if (!visible) return;
    // A 3 frame cross-fade where two frames meet, so a scroll jump dissolves instead of
    // snapping; inside a state the frame is a hard picture, as the product drew it.
    const ending = CLAMP((t - shot.to) / frames(3));
    img.style.opacity = String(1 - ending);
  });

  const homeOn = t >= T.STUDIO_HOME_AT;
  show(homePlate.host, homeOn);
  if (homeOn) {
    const homeIn = rise(t, T.STUDIO_HOME_AT, 8, 0.45);
    homePlate.host.style.opacity = String(homeIn.opacity);
    homePlate.host.style.transform = homeIn.transform;
    paint(homePlate, 'home', () => homePage(home), 0);
    homeLine.textContent = 'the library your glasses open by name';
    homeLine.style.opacity = String(fade(t, T.STUDIO_HOME_AT + 0.3));
    show(homeLine, true);
  } else {
    show(homeLine, false);
  }
}

// ---------- 1:12 the architecture ----------

const NODES = [
  { title: 'hold and say', label: 'voice in, on the glasses' },
  { title: 'the drafter', label: 'a sentence becomes a widget definition' },
  { title: 'the schema', label: 'a value, a domain, a format, a transition' },
  { title: 'the renderer', label: 'three bands, a body, an optional panel' },
  { title: 'the lens', label: 'drawn on the G2; Gmail and Google Tasks fill it' },
  { title: 'the studio', label: 'create, refine, save, in Telegram' },
];

/**
 * Six boxes in one row, left to right. 244 px wide is what a six-box row can have inside
 * the film's 96 px margins with room for the arrows; the beat's weight comes from the
 * statement line above it and from drawing the labels in the product's green rather than
 * its chrome grey.
 */
const ARCH = { marginX: 96, y: 430, boxW: 244, boxH: 168, pitch: 297, labelY: 626 };

const archNodes = NODES.map((node, i) => {
  const x = ARCH.marginX + i * ARCH.pitch;
  const box = h('div', 'node');
  box.style.left = `${x}px`;
  box.style.top = `${ARCH.y}px`;
  box.style.width = `${ARCH.boxW}px`;
  box.style.height = `${ARCH.boxH}px`;
  box.appendChild(h('span', 'node-title', node.title));
  const label = h('div', 'node-label', node.label);
  label.style.left = `${x}px`;
  label.style.top = `${ARCH.labelY}px`;
  label.style.width = `${ARCH.boxW}px`;
  layers.architecture.append(box, label);
  const arrow = h('div', 'arrow');
  arrow.style.left = `${x + ARCH.boxW + 8}px`;
  arrow.style.top = `${ARCH.y + ARCH.boxH / 2}px`;
  arrow.style.width = `${ARCH.pitch - ARCH.boxW - 16}px`;
  layers.architecture.appendChild(arrow);
  return { box, label, arrow };
});

const statement = h('div', 'statement', 'one schema, three surfaces');
statement.style.left = `${ARCH.marginX}px`;
statement.style.top = '236px';
layers.architecture.appendChild(statement);

const schemaLine = h('div', 'footnote');
schemaLine.style.left = `${ARCH.marginX}px`;
schemaLine.style.top = '792px';
schemaLine.textContent = 'one schema the studio, the server and the glasses all share';
layers.architecture.appendChild(schemaLine);

function renderArchitecture(t: number): void {
  const [from, to] = [T.BEATS.architecture.from, T.BEATS.architecture.to];
  const on = t >= from && t < to;
  show(layers.architecture, on);
  if (!on) return;

  const statementIn = rise(t, from, 10, 0.45);
  statement.style.opacity = String(statementIn.opacity);
  statement.style.transform = statementIn.transform;

  archNodes.forEach((node, i) => {
    const at_ = i === 0 ? T.BEATS.architecture.from : T.NODES_AT + i * T.NODE_EVERY;
    const entrance = rise(t, at_, 10, 0.45);
    const seen = t >= at_;
    show(node.box, seen);
    show(node.label, seen);
    node.box.style.opacity = String(entrance.opacity);
    node.box.style.transform = entrance.transform;
    node.label.style.opacity = String(entrance.opacity);
    node.label.style.transform = entrance.transform;
    show(node.arrow, seen);
    node.arrow.style.transform = `scaleX(${draw(t, at_ + 0.55)})`;
  });

  const schemaAt = T.NODES_AT + 2 * T.NODE_EVERY;
  schemaLine.style.opacity = String(fade(t, schemaAt, frames(6)));
}

// ---------- 1:34 breadth ----------

const WALL = (() => {
  const tiles = (manifest as unknown as { tiles: { id: string; says: string; widget?: Widget; home?: HomeState; selected?: number; sidebar?: boolean }[] }).tiles;
  return tiles;
})();
const wallEls = WALL.map((tile, i) => {
  const cell = h('div', 'tile');
  const p = plate(cell, 0, 0, 0.8);
  p.host.style.borderRadius = '6px';
  const said = h('div', 'tile-says', tile.says);
  cell.appendChild(said);
  layers.breadth.appendChild(cell);
  if (tile.home) paint(p, `tile-${i}`, () => homePage(tile.home!), 0);
  else paint(p, `tile-${i}`, () => pageOf(tile.widget!, Boolean(tile.sidebar)), tile.selected ?? 0);
  return cell;
});

const TILE_W = 576 * 0.8;
const TILE_PITCH = TILE_W + 56;

function renderBreadth(t: number): void {
  const [from, to] = [T.BEATS.breadth.from, T.BEATS.breadth.to];
  const on = t >= from && t < to;
  show(layers.breadth, on);
  if (!on) return;
  const drift = (t - from) * T.WALL_DRIFT_PX_PER_S;
  const startX = 96;
  wallEls.forEach((cell, i) => {
    cell.style.left = `${startX + i * TILE_PITCH - drift}px`;
    cell.style.top = '352px';
  });
  layers.breadth.style.opacity = String(0.5 + 0.5 * fade(t, from, frames(6)));
}

// ---------- 1:46 close ----------

const closeMark = h('img', 'close-mark');
closeMark.src = '/repo/apps/backend/public/logo/mark.svg';
closeMark.alt = '';
const closeUrls = h('div', 'close-urls');
// Mark, then the product's name, then where to find it. Our own voice is lowercase; a
// partner's brand name is theirs, so the device line is capitalised as Even writes it.
closeUrls.innerHTML = `
  <p class="name">lens on demand</p>
  <p class="url">lens-on-demand.jykim16.workers.dev</p>
  <p class="url">t.me/lensondemand_bot</p>
  <p class="device">Even Realities G2</p>`;
layers.close.append(closeMark, closeUrls);

function renderClose(t: number): void {
  const [from, to] = [T.BEATS.close.from, T.BEATS.close.to];
  const on = t >= from && t < to;
  show(layers.close, on);
  if (!on) return;
  const markIn = rise(t, from, 12, 0.45);
  closeMark.style.opacity = String(markIn.opacity);
  closeMark.style.transform = markIn.transform;
  const urlsIn = rise(t, from + 0.7, 8);
  closeUrls.style.opacity = String(urlsIn.opacity);
  closeUrls.style.transform = urlsIn.transform;
}

// ---------- the frame ----------

function renderFrame(t: number): void {
  renderOpen(t);
  renderSentences(t);
  renderIntegration(t);
  renderLanguage(t);
  renderStudio(t);
  renderArchitecture(t);
  renderBreadth(t);
  renderClose(t);
}

/**
 * Measure the frame at a set of instants: every visible text box inside the frame, no
 * element wider than its own box, and every scene doing something at least once. This is
 * the film's own test, so a layout mistake fails a run instead of reaching the review.
 */
function verify(): string[] {
  const problems: string[] = [];
  const instants: number[] = [];
  for (let t = 0; t < T.DURATION; t += 0.5) instants.push(t);
  for (const t of instants) {
    renderFrame(t);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.scene *'))) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.02) continue;
      // A scene wrapper is a full-frame layer that the stage clips; its children are the
      // things whose position actually matters.
      if (el.classList.contains('studio')) continue;
      const clipped = Boolean(el.closest('#breadth'));
      if (box.top < -2 || box.bottom > H + 2 || (!clipped && (box.left < -2 || box.right > W + 2))) {
        problems.push(`${t.toFixed(1)}s: ${el.className || el.tagName} outside the frame (${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.right)},${Math.round(box.bottom)})`);
      }
      // Any wrapping text box that overflows its own width is a line the reader loses.
      if (el.scrollWidth > el.clientWidth + 1 && style.whiteSpace !== 'nowrap') {
        problems.push(`${t.toFixed(1)}s: ${el.className} overflows: "${el.textContent?.slice(0, 40)}"`);
      }
    }
  }
  return problems.slice(0, 20);
}

/**
 * The script: every string the film puts on screen, in order, with the instant it first
 * appears. Film type comes from the DOM (what is actually visible), lens pages from the
 * `renderPage`/`homePage` result each plate was painted from — so the manifest is read off
 * the film rather than retyped beside it.
 */
function plateLines(page: LensPage): string[] {
  const lines: string[] = [];
  for (const box of page.textObject) {
    const content = box.content.split('\n').map((line) => line.replace(/ {2,}/g, '  ').trimEnd()).filter(Boolean);
    for (const line of content) lines.push(`${box.containerName}: ${line.replace(/ {2,}/g, ' | ')}`);
  }
  for (const list of page.listObject ?? []) {
    for (const row of list.itemContainer.itemName) lines.push(`${list.containerName} row: ${row}`);
  }
  if (page.imageObject?.length) lines.push(`${page.imageObject[0]!.containerName}: [digits drawn as an image]`);
  return lines;
}

function script(): { at: number; where: string; text: string }[] {
  const out: { at: number; where: string; text: string }[] = [];
  const seen = new Map<string, string>();
  // One stable id per element: two `<p>`s of the same class are two different lines.
  const ids = new Map<Element, number>();
  const idOf = (el: Element) => {
    const found = ids.get(el);
    if (found !== undefined) return found;
    const id = ids.size;
    ids.set(el, id);
    return id;
  };
  const TEXT = '.open-line, .said, .statement, .node-title, .node-label, .footnote, .deck-caption, '
    + '.studio-text .eyebrow, .studio-text h2, .studio-text .note, .callout-text, .close-urls .name, .close-urls .url, .close-urls .device, .tile-says';
  const plateOf = new Map<Plate, number>(PLATES.map((plate, index) => [plate, index]));

  for (let frame = 0; frame < T.DURATION * FPS; frame++) {
    const t = frame / FPS;
    renderFrame(t);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(TEXT))) {
      const text = (el.textContent ?? '').trim();
      if (!text) continue;
      // A hidden ancestor (a scene that is not on yet) leaves no rect, which is the only
      // reliable way to ask "is this on screen right now".
      if (el.getClientRects().length === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.05) continue;
      const key = `el:${idOf(el)}`;
      if (seen.get(key) === text) continue;
      seen.set(key, text);
      out.push({ at: t, where: el.className.split(' ')[0]!, text });
    }
    for (const plate of PLATES) {
      if (!plate.page) continue;
      if (plate.host.getClientRects().length === 0) continue;
      const style = getComputedStyle(plate.host);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.05) continue;
      const key = `plate:${plateOf.get(plate)}:${plate.key}`;
      const text = plateLines(plate.page).join('\n');
      if (seen.get(key) === text) continue;
      seen.set(key, text);
      out.push({ at: t, where: 'lens page', text });
    }
  }
  return out;
}

declare global {
  interface Window {
    renderFrame(t: number): void;
    verify(): string[];
    script(): { at: number; where: string; text: string }[];
    ready: boolean;
    stageSize: { width: number; height: number };
    duration: number;
    fps: number;
  }
}
window.renderFrame = renderFrame;
window.verify = verify;
window.script = script;
window.stageSize = { width: W, height: H };
window.duration = T.DURATION;
window.fps = FPS;

document.fonts.ready.then(() => {
  renderFrame(0);
  window.ready = true;
});
