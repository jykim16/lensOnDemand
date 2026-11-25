import {
  CANVAS, drawLensPage, fitWords, glyph, hintVerb, HINT_ORDER, INNER_W, LENS_TYPE, LIFECYCLE_REPORT_MS,
  renderPage, withDefaults, type Gesture, type GlyphName, type Widget,
} from '@lod/widget-spec';
import {
  addPhrase, collisionFor, replacePhrase, selectRow, walk, widgetActions,
  type LibraryItem, type MenuRow, type SendAction, type WalkInput, type WalkState,
} from './draft.js';

/**
 * What Create and the library editor both draw: the lens frame and its rehearsal,
 * the phrase chips, the one-sentence diff and the cards around them. Creating a
 * widget and improving one are the same widget seen twice, so the pieces live here
 * once instead of twice.
 */

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const GESTURE_GLYPH: Record<Gesture, GlyphName> = {
  press: 'press', swipeUp: 'swipeUp', swipeDown: 'swipeDown', doublePress: 'doublePress',
};

// ---------- cards ----------

/** The lens frame, the widget's keys and its own rows, in the order the glasses draw them. */
export function previewCardHtml(): string {
  return `
    <div class="card preview">
      <div class="lens-frame" role="img" aria-label="How this looks on your glasses"><div id="lens-host"></div></div>
      <div class="gestures" id="gestures"></div>
      <div class="menu-block">
        <span class="field-label">Its own actions</span>
        <div class="menu-rows" id="menu"></div>
        <p class="hint">The widget's menu rows, in the glasses' order. Pressing one is a rehearsal.</p>
      </div>
      <p class="notice" id="notice" hidden></p>
      <p class="err" id="walk-err" hidden></p>
      <div class="actions"><button class="btn" type="button" id="step-back" hidden>Step back</button></div>
    </div>`;
}

/** The name, which is what the glasses say back: the one place in the product it can be typed. */
export function nameFieldHtml(name: string): string {
  return `
    <label class="field" for="name">
      <span class="field-label">Name</span>
      <input id="name" maxlength="40" autocomplete="off" value="${esc(name)}" />
    </label>
    <p class="err" id="name-err" hidden></p>`;
}

/** The phrase chips, the box that adds one, and the line that says whose phrases these are. */
export function sayFieldHtml(): string {
  return `
    <div class="field">
      <span class="field-label">Say</span>
      <div class="chips" id="chips"></div>
      <p class="err" id="phrase-err" hidden></p>
      <div class="add-row">
        <input id="add-phrase" placeholder="Add a phrase" autocomplete="off" />
        <button class="btn" type="button" id="add-btn">Add</button>
      </div>
      <p class="hint" id="phrase-note"></p>
    </div>`;
}

/** One sentence in, one sentence out, shown as what it changed rather than as a form. */
export function refineCardHtml(placeholder: string): string {
  return `
    <div class="card form">
      <label class="field" for="instruction">
        <span class="field-label">Change it</span>
        <input id="instruction" placeholder="${esc(placeholder)}" autocomplete="off" />
      </label>
      <div class="actions"><button class="btn" type="button" data-refine>Revise it</button></div>
      <p class="diff" id="diff" hidden></p>
      <p class="err" id="refine-err" hidden></p>
    </div>`;
}

/** The spec behind a debug toggle, so the internal shape never sits in the main copy. */
export function specCardHtml(): string {
  return '<details class="spec"><summary>Developer view: the widget\'s JSON</summary><pre id="spec-json"></pre></details>';
}

export function diffHtml(before: string, after: string): string {
  return `<span class="diff-label">Before</span><span class="diff-old">${esc(before)}</span>
    <span class="diff-label">Now</span><span class="diff-new">${esc(after)}</span>`;
}

// ---------- the rehearsal ----------

export type RehearsalDeps = {
  send: SendAction;
  haptic: { error(): void };
  /** The widget changed: anything else showing it (the debug spec, the save button) repaints. */
  onchange?: () => void;
};

/**
 * One widget, drawn by the shared renderer and driven through the backend's
 * stateless action route, so every key is pressable before anything reaches the
 * glasses. Nothing here throws and nothing here loses the widget: a failed call
 * comes back as the widget it was called with, plus the reason.
 */
export class Rehearsal {
  readonly #deps: RehearsalDeps;
  #state: WalkState | null = null;
  #history: { state: WalkState; notice: string }[] = [];
  #line = '';
  #busy = false;
  #flash: number | undefined;
  #tick: number | undefined;
  #host: HTMLElement | null = null;

  constructor(deps: RehearsalDeps) {
    this.#deps = deps;
  }

  /** The widget as the person last left it. */
  get widget(): Widget | null {
    return this.#state?.widget ?? null;
  }

  /** Start over on a widget: a fresh draft, a revision, or the entry the editor opened. */
  set(widget: Widget) {
    this.#state = { widget, pending: null };
    this.#history.length = 0;
    this.#line = '';
    this.#bind();
    this.#render();
    this.#clock();
  }

  /** The same widget under a different name: the title band is where a name is seen. */
  retitle(title: string) {
    if (!this.#state) return;
    this.#state = { ...this.#state, widget: { ...this.#state.widget, title } };
    this.draw();
  }

  /** One input: a gesture or one of the widget's own rows. */
  async input(input: WalkInput) {
    if (!this.#state || this.#busy) return;
    this.#busy = true;
    this.#notice(undefined);
    this.#error(undefined);
    const before = this.#state;
    const step = await walk(this.#state, input, this.#deps.send);
    this.#busy = false;
    if (step.error) {
      this.#deps.haptic.error();
      this.#error(step.unsupported ? `${step.error} The preview still works; only the rehearsal needs it.` : step.error);
      return;
    }
    this.#history.push({ state: before, notice: step.notice ?? '' });
    if (this.#history.length > 8) this.#history.shift();
    this.#state = step.state;
    if (step.line) this.flash(step.line);
    this.#notice(step.notice);
    this.#render();
    this.#deps.onchange?.();
  }

  back() {
    const previous = this.#history.pop();
    if (!previous) return;
    this.#state = previous.state;
    this.#notice(previous.notice || undefined);
    this.#error(undefined);
    this.#render();
    this.#deps.onchange?.();
  }

  /** A transient line in the hint band, where the glasses show one. */
  flash(text: string) {
    this.#line = text;
    this.draw();
    if (this.#flash !== undefined) window.clearTimeout(this.#flash);
    this.#flash = window.setTimeout(() => {
      this.#line = '';
      this.draw();
    }, LIFECYCLE_REPORT_MS.done);
  }

  draw() {
    const host = document.getElementById('lens-host');
    if (!host || !this.#state) return;
    const w = this.#state.widget;
    const page = renderPage(w, Date.now(), 0, this.#state.pending ? { confirm: this.#state.pending.label } : {});
    const hint = page.textObject.find((t) => t.containerName === 'hint');
    if (this.#line && hint && !this.#state.pending) hint.content = fitWords(this.#line, INNER_W);
    drawLensPage(page, host, host.clientWidth / CANVAS.width, w.selected ?? 0);
    // The frame is a picture; its label is what the band and title actually say, for
    // anyone reading the screen without seeing it.
    host.closest('.lens-frame')?.setAttribute('aria-label', `${w.title} on the glasses. Band: ${hint?.content.trim() ?? ''}`);
  }

  destroy() {
    this.#stopClock();
    if (this.#flash !== undefined) window.clearTimeout(this.#flash);
    this.#host?.removeEventListener('click', this.#onTap);
    this.#host = null;
  }

  // A tap on the body moves the border, exactly as the wearer's scroll does.
  #onTap = (e: Event) => {
    const canvas = (e.target as HTMLElement).closest<HTMLCanvasElement>('canvas');
    const w = this.#state?.widget;
    if (!canvas || !w || (w.type !== 'checklist' && w.type !== 'list')) return;
    const list = renderPage(w).listObject?.[0];
    const count = list?.itemContainer.itemName.length ?? 0;
    if (!list || !count) return;
    const rect = canvas.getBoundingClientRect();
    const y = ((e as MouseEvent).clientY - rect.top) / (rect.height / CANVAS.height);
    const top = list.yPosition + Math.max(0, (list.height - count * LENS_TYPE.rowHeight) / 2);
    const row = Math.floor((y - top) / LENS_TYPE.rowHeight);
    if (row < 0 || row >= count) return;
    this.#state = { ...this.#state!, widget: selectRow(w, row) };
    this.draw();
    this.#deps.onchange?.();
  };

  #bind() {
    const host = document.getElementById('lens-host');
    if (this.#host === host) return;
    this.#host?.removeEventListener('click', this.#onTap);
    this.#host = host;
    host?.addEventListener('click', this.#onTap);
  }

  #render() {
    this.#bind();
    const keys = document.getElementById('gestures');
    const menu = document.getElementById('menu');
    const back = document.getElementById('step-back') as HTMLButtonElement | null;
    if (!keys || !menu || !this.#state) return;
    const w = this.#state.widget;
    const actions = widgetActions(w);
    keys.innerHTML = gestureKeys(w);
    keys.hidden = !keys.innerHTML;
    menu.innerHTML = menuRows(w);
    menu.closest<HTMLElement>('.menu-block')!.hidden = actions.length === 0;
    if (back) back.hidden = this.#history.length === 0;
    this.draw();
  }

  #clock() {
    this.#stopClock();
    if (this.#state?.widget.type === 'countdown') this.#tick = window.setInterval(() => this.draw(), 1000);
  }

  #stopClock() {
    if (this.#tick !== undefined) window.clearInterval(this.#tick);
    this.#tick = undefined;
  }

  #notice(text: string | undefined) {
    const note = document.getElementById('notice');
    if (!note) return;
    note.textContent = text ?? '';
    note.hidden = !text;
  }

  #error(text: string | undefined) {
    const err = document.getElementById('walk-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }
}

/** The keys the widget binds, in the order the hint band advertises them. */
function gestureKeys(w: Widget): string {
  const bound = withDefaults(w).bindings;
  return HINT_ORDER
    .filter((g) => bound[g])
    .map((g) => `<button class="key" type="button" data-gesture="${g}">${esc(glyph(GESTURE_GLYPH[g]))} ${esc(hintVerb(bound[g]!, w))}</button>`)
    .join('');
}

function menuRows(w: Widget): string {
  return widgetActions(w)
    .map((r) => `<button class="menu-row" type="button" data-menu="${r.menuItemId}">${esc(r.label)}</button>`)
    .join('');
}

/** The row a tuned press names, for the screen's own handler. */
export function menuRowOf(button: HTMLElement): MenuRow {
  return { label: button.textContent ?? '', menuItemId: Number(button.dataset.menu) };
}

// ---------- phrases ----------

export type PhraseBoxDeps = {
  /** The phrases this screen is holding. */
  get: () => string[];
  set: (phrases: string[]) => void;
  /** The widget's name right now: saying it already opens this widget. */
  name: () => string;
  /** Other saved widgets, so one phrase cannot open two of them. */
  library: () => LibraryItem[];
  selfId: () => string | undefined;
  haptic: { error(): void };
  /** The person changed the phrases by hand. */
  onedit?: () => void;
  /** The line under the chips, and whether these phrases are a fallback. */
  note: () => { text: string; fallback?: boolean; unshared?: boolean };
  /** The list changed: the save button and its reason repaint. */
  onchange?: () => void;
};

/**
 * The phrase chips, editable one at a time, three visible with the rest behind a
 * `more` affordance. Every edit goes through the same rules the lens's voice matcher
 * observes: lowercase, punctuation gone, no duplicate, never the widget's own name,
 * never a phrase another saved widget already answers to.
 */
export class PhraseBox {
  expanded = false;
  editing: number | null = null;
  readonly #d: PhraseBoxDeps;
  #chips: HTMLElement | null = null;

  constructor(deps: PhraseBoxDeps) {
    this.#d = deps;
  }

  render() {
    this.#bind();
    const box = this.#chips;
    if (!box) return;
    const phrases = this.#d.get();
    const shown = this.expanded ? phrases : phrases.slice(0, 3);
    box.innerHTML = shown
      .map((p, i) => (this.editing === i
        ? `<input class="chip-input" id="chip-input" value="${esc(p)}" autocomplete="off" aria-label="Phrase" />`
        : this.#chipHtml(p, i)))
      .join('');
    const rest = phrases.length - shown.length;
    box.insertAdjacentHTML('beforeend', rest > 0 ? `<button class="chip more-chip" type="button" data-expand>+${rest} more</button>` : '');
    if (this.expanded && phrases.length > 3) {
      box.insertAdjacentHTML('beforeend', '<button class="chip more-chip" type="button" data-collapse>Fewer</button>');
    }
    if (this.editing !== null) {
      const input = document.getElementById('chip-input') as HTMLInputElement | null;
      input?.focus();
      input?.select();
    }
    const note = document.getElementById('phrase-note');
    if (note) {
      const { text, fallback, unshared } = this.#d.note();
      note.textContent = text + (unshared ? ' (Couldn’t check your other widgets for clashes just now.)' : '');
      note.dataset.fallback = String(Boolean(fallback));
    }
    this.#d.onchange?.();
  }

  /** Keep what was typed in an open chip rather than dropping it when the screen moves on. */
  commitOpen() {
    const input = document.getElementById('chip-input') as HTMLInputElement | null;
    if (input) this.#commit(input);
  }

  add(input: HTMLInputElement) {
    const raw = input.value;
    if (!raw.trim()) return;
    const added = addPhrase(this.#d.get(), raw, this.#options());
    this.#d.onedit?.();
    if (!added.ok) {
      this.error(added.reason);
      this.#d.haptic.error();
      return;
    }
    this.#d.set(added.phrases);
    input.value = '';
    this.error(undefined);
    this.render();
  }

  /** The reason a phrase cannot stand, in the same words a chip shows. */
  error(text: string | undefined) {
    const err = document.getElementById('phrase-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }

  unmount() {
    const box = this.#chips;
    box?.removeEventListener('click', this.#onClick);
    box?.removeEventListener('keydown', this.#onKey);
    box?.removeEventListener('focusout', this.#onBlur);
    const add = document.getElementById('add-btn');
    add?.removeEventListener('click', this.#onAddClick);
    const field = document.getElementById('add-phrase');
    field?.removeEventListener('keydown', this.#onAddKey);
    this.#chips = null;
  }

  #options() {
    return { name: this.#d.name(), library: this.#d.library(), selfId: this.#d.selfId() };
  }

  #chipHtml(phrase: string, index: number): string {
    const owner = collisionFor(phrase, this.#d.library(), this.#d.selfId());
    return `<span class="chip-wrap">
      <button class="chip" type="button" data-edit="${index}" aria-label="Edit “${esc(phrase)}”">${esc(phrase)}</button>
      <button class="chip-x" type="button" data-drop="${index}" aria-label="Remove “${esc(phrase)}”">×</button>
      ${owner ? `<span class="chip-clash">already opens ${esc(owner)}</span>` : ''}
    </span>`;
  }

  #commit(input: HTMLInputElement) {
    const index = this.editing;
    if (index === null) return;
    this.editing = null;
    const replaced = replacePhrase(this.#d.get(), index, input.value, this.#options());
    this.#d.onedit?.();
    if (!replaced.ok) {
      this.editing = index;
      this.render();
      this.error(replaced.reason);
      (document.getElementById('chip-input') as HTMLInputElement | null)?.focus();
      return;
    }
    this.#d.set(replaced.phrases);
    this.error(undefined);
    this.render();
  }

  #bind() {
    const box = document.getElementById('chips');
    if (this.#chips !== box) {
      this.unmount();
      this.#chips = box;
      box?.addEventListener('click', this.#onClick);
      box?.addEventListener('keydown', this.#onKey);
      box?.addEventListener('focusout', this.#onBlur);
      document.getElementById('add-btn')?.addEventListener('click', this.#onAddClick);
      document.getElementById('add-phrase')?.addEventListener('keydown', this.#onAddKey);
    }
  }

  #onClick = (e: Event) => {
    const target = e.target as HTMLElement;
    const edit = target.closest<HTMLButtonElement>('[data-edit]');
    if (edit) {
      if (this.editing !== null) {
        const open = document.getElementById('chip-input') as HTMLInputElement | null;
        if (open) this.#commit(open);
      }
      this.editing = Number(edit.dataset.edit);
      this.error(undefined);
      this.render();
      return;
    }
    const drop = target.closest<HTMLButtonElement>('[data-drop]');
    if (drop) {
      this.#d.set(this.#d.get().filter((_, i) => i !== Number(drop.dataset.drop)));
      this.#d.onedit?.();
      this.editing = null;
      this.error(undefined);
      this.render();
      return;
    }
    if (target.closest('[data-expand]')) {
      this.expanded = true;
      this.render();
      return;
    }
    if (target.closest('[data-collapse]')) {
      this.expanded = false;
      this.render();
    }
  };

  #onKey = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input?.id !== 'chip-input') return;
    const key = (e as KeyboardEvent).key;
    if (key === 'Enter') {
      e.preventDefault();
      this.#commit(input);
    } else if (key === 'Escape') {
      this.editing = null;
      this.error(undefined);
      this.render();
    }
  };

  // A blur commits too, so a tap elsewhere keeps what was typed rather than dropping it.
  #onBlur = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input?.id !== 'chip-input' || this.editing === null) return;
    this.#commit(input);
  };

  #onAddClick = () => {
    const input = document.getElementById('add-phrase') as HTMLInputElement | null;
    if (input) this.add(input);
  };

  #onAddKey = (e: Event) => {
    if ((e as KeyboardEvent).key !== 'Enter') return;
    e.preventDefault();
    this.add(e.target as HTMLInputElement);
  };
}
