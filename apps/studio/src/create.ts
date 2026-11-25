import {
  CANVAS, drawLensPage, fitWords, glyph, hintVerb, HINT_ORDER, INNER_W, LENS_TYPE, LIFECYCLE_REPORT_MS,
  renderPage, withDefaults, type Gesture, type GlyphName, type Widget,
} from '@lod/widget-spec';
import {
  addPhrase, BAND, collisionFor, fitsTitle, homeWidget, refine as refineDraft, replacePhrase,
  rehearsalMenu, seedTriggers, selectRow, walk,
  type ActionAnswer, type DraftAnswer, type LibraryItem, type MenuRow, type RefineAnswer, type SendAction,
  type WalkInput, type WalkState,
} from './draft.js';

/**
 * Create: say what you want, watch the draft work, then name it and save it.
 *
 * The draft is never a form. It is the widget itself, drawn by the shared renderer
 * and driven through the backend's stateless draft-action route, so every button is
 * walkable before anything reaches the glasses. The phrases under it are the ones
 * the drafter suggested for this widget, editable one by one, and the box below
 * asks for a change in plain words.
 */

const GESTURE_GLYPH: Record<Gesture, GlyphName> = {
  press: 'press', swipeUp: 'swipeUp', swipeDown: 'swipeDown', doublePress: 'doublePress',
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export type CreateDeps = {
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  why: (e: unknown, action: string) => string;
  haptic: { error(): void; success(): void };
  showMain: (text: string, onClick: () => void, active?: boolean) => void;
  hideMain: () => void;
  /** Telegram's MainButton carries Draft and Save; a browser has none, so the page draws its own. */
  hasMainButton: boolean;
  /** A saved widget's id, so Library can point at it when it opens. */
  onSaved: (id: string) => void;
};

export type CreateScreen = {
  /** The Create tab was left: stop its clock and its listeners. */
  destroy(): void;
};

/** A name in the words the person used, not the widget's title lowercased. */
function spokenName(description: string): string {
  const first = description.split(/[,.;\n]/)[0]!.trim();
  let cut = first.length > 40 ? first.slice(0, 40).replace(/\s+\S*$/, '') : first;
  // Don't leave a dangling "the" or "for" where the name was cut.
  cut = cut.replace(/\s+(the|a|an|of|for|to|and|in|on|with|my|that|at)$/i, '');
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** What went wrong, in plain words a person can act on. */
function draftReason(error: string): string {
  if (/rate|quota|429|too many/i.test(error)) return 'Too many drafts at once. Wait a minute, then try again.';
  if (/timeout|timed out|abort/i.test(error)) return 'The draft took too long and gave up.';
  if (/fetch|network|HTTP 5/i.test(error)) return "The studio couldn't reach the drafter.";
  return "It didn't come back as something your glasses can show.";
}

/** A lens frame with nothing in it yet, in the glass's own greens. */
const lensSkeleton = () => `
  <div class="card preview">
    <div class="lens-frame skeleton-lens" role="img" aria-label="Drafting">
      <i style="top:9%;width:46%"></i><i style="top:36%;width:60%"></i>
      <i style="top:52%;width:48%"></i><i style="top:68%;width:54%"></i>
      <i style="bottom:11%;width:32%"></i>
    </div>
  </div>`;

export function create(deps: CreateDeps): CreateScreen {
  const app = document.getElementById('app')!;
  app.innerHTML = `
    <p class="lead">Say what you want on your glasses. You'll see it working before you save it.</p>
    <textarea id="desc" rows="3" placeholder="Game night scorer, 4 players, first to 10 wins"></textarea>
    ${deps.hasMainButton ? '' : '<div class="actions"><button class="btn primary" type="button" data-draft>Draft it</button></div>'}
    <div id="result"></div>`;
  const desc = document.getElementById('desc') as HTMLTextAreaElement;
  const out = document.getElementById('result')!;

  let state: WalkState | null = null;
  /** The one sentence the draft answers to, revised by each change. */
  let sentence = '';
  let name = '';
  let nameEdited = false;
  let triggers: string[] = [];
  let seededFromDrafter = true;
  /** Hand edits outrank a revision's suggestions: the person's words are theirs. */
  let triggersEdited = false;
  let library: LibraryItem[] = [];
  let libraryChecked = true;
  let expanded = false;
  let editing: number | null = null;
  /** The band line a lifecycle action showed for a moment. */
  let line = '';
  let flashTimer: number | undefined;
  let tick: number | undefined;
  let saving = false;
  let busy = false;
  const history: { state: WalkState; notice: string }[] = [];

  const stopTick = () => {
    if (tick !== undefined) window.clearInterval(tick);
    tick = undefined;
  };

  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

  /** The page's own Draft button, for a screen with no Telegram MainButton to carry it. */
  const pageDraft = (show: boolean) => {
    const button = app.querySelector<HTMLElement>('[data-draft]');
    if (button) button.hidden = !show;
  };

  /** Put the new card under the sticky header, so the lens is what the person sees. */
  function reveal(card: Element | null) {
    if (!card) return;
    const quiet = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 96, behavior: quiet ? 'auto' : 'smooth' });
  }

  // ---------- drawing ----------

  function draw() {
    const host = el<HTMLDivElement>('lens-host');
    if (!host || !state) return;
    const w = state.widget ?? homeWidget();
    const page = renderPage(w, Date.now(), 0, state.pending ? { confirm: state.pending.label } : {});
    const hint = page.textObject.find((t) => t.containerName === 'hint');
    if (line && hint && !state.pending) {
      // The band is where the lens shows a transient line, so the rehearsal puts it there.
      hint.content = fitWords(line, INNER_W);
    }
    drawLensPage(page, host, host.clientWidth / CANVAS.width, state.widget ? (w.selected ?? 0) : 0);
    // The frame is a picture; its label is what the band and title actually say, for
    // anyone reading the screen without seeing it.
    host.closest('.lens-frame')?.setAttribute('aria-label', `${w.title} on the glasses. Band: ${hint?.content.trim() ?? ''}`);
  }

  function flash(text: string) {
    line = text;
    draw();
    if (flashTimer !== undefined) window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      line = '';
      draw();
    }, LIFECYCLE_REPORT_MS.done);
  }

  function gestureKeys(w: Widget): string {
    const bound = withDefaults(w).bindings;
    return HINT_ORDER
      .filter((g) => bound[g])
      .map((g) => `<button class="key" type="button" data-gesture="${g}">${esc(glyph(GESTURE_GLYPH[g]))} ${esc(hintVerb(bound[g]!, w))}</button>`)
      .join('');
  }

  function menuRows(w: Widget): string {
    return rehearsalMenu(w)
      .map((r) => `<button class="menu-row" type="button" data-menu="${r.kind}" data-id="${r.menuItemId ?? ''}">${esc(r.label)}</button>`)
      .join('');
  }

  /** The rehearsal furniture under the frame: the same keys and rows the glasses have. */
  function renderWalk() {
    const keys = el<HTMLElement>('gestures');
    const menu = el<HTMLElement>('menu');
    const back = el<HTMLButtonElement>('step-back');
    const home = el<HTMLButtonElement>('home-back');
    if (!keys || !menu || !state) return;
    const w = state.widget;
    keys.innerHTML = w ? gestureKeys(w) : '';
    keys.hidden = !w || !keys.innerHTML;
    menu.innerHTML = w ? menuRows(w) : '';
    menu.closest<HTMLElement>('.menu-block')!.hidden = !w;
    if (back) back.hidden = history.length === 0;
    if (home) home.hidden = w !== null;
    draw();
  }

  function setNotice(text: string | undefined) {
    const note = el<HTMLElement>('notice');
    if (!note) return;
    note.textContent = text ?? '';
    note.hidden = !text;
  }

  function setWalkError(text: string | undefined) {
    const err = el<HTMLElement>('walk-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }

  // ---------- phrases ----------

  const clashOf = (phrase: string) => collisionFor(phrase, library, state?.widget?.id);

  function chipHtml(phrase: string, index: number): string {
    const owner = clashOf(phrase);
    return `<span class="chip-wrap">
      <button class="chip" type="button" data-edit="${index}" aria-label="Edit “${esc(phrase)}”">${esc(phrase)}</button>
      <button class="chip-x" type="button" data-drop="${index}" aria-label="Remove “${esc(phrase)}”">×</button>
      ${owner ? `<span class="chip-clash">already opens ${esc(owner)}</span>` : ''}
    </span>`;
  }

  function renderPhrases() {
    const box = el<HTMLElement>('chips');
    if (!box) return;
    const shown = expanded ? triggers : triggers.slice(0, 3);
    box.innerHTML = shown
      .map((p, i) => (editing === i
        ? `<input class="chip-input" id="chip-input" value="${esc(p)}" autocomplete="off" aria-label="Phrase" />`
        : chipHtml(p, i)))
      .join('');
    const rest = triggers.length - shown.length;
    box.insertAdjacentHTML('beforeend', rest > 0 ? `<button class="chip more-chip" type="button" data-expand>+${rest} more</button>` : '');
    if (expanded && triggers.length > 3) {
      box.insertAdjacentHTML('beforeend', '<button class="chip more-chip" type="button" data-collapse>Fewer</button>');
    }
    if (editing !== null) {
      const input = el<HTMLInputElement>('chip-input');
      input?.focus();
      input?.select();
    }
    const note = el<HTMLElement>('phrase-note');
    if (note) {
      const unshared = libraryChecked ? '' : ' (Couldn’t check your other widgets for clashes just now.)';
      // An empty list is an answer, not a gap: the drafter looked and had no phrase.
      note.textContent = (triggers.length === 0
        ? "No phrases yet. Add how you'd ask for it; its name works on its own."
        : seededFromDrafter
          ? 'These are the phrases the drafter picked for this widget. Say any of them, or its name.'
          : "The drafter didn't suggest phrases, so these are this studio's fallback by widget type. Edit them to fit.") + unshared;
      note.dataset.fallback = String(!seededFromDrafter);
    }
    renderSaveState();
  }

  function phraseError(text: string | undefined) {
    const err = el<HTMLElement>('phrase-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }

  /** The one rule for an edit: what you change, the glasses can still draw and say. */
  function renderSaveState() {
    const nameOk = fitsTitle(name);
    const clash = triggers.some((t) => clashOf(t));
    const err = el<HTMLElement>('name-err');
    if (err) {
      err.textContent = name && !nameOk ? 'That name is too long for the glass’s title band. Shorten it.' : '';
      err.hidden = !(name && !nameOk);
    }
    const ok = nameOk && !clash;
    const pageSave = el<HTMLButtonElement>('page-save');
    if (pageSave) pageSave.disabled = !ok || saving;
    if (!nameOk) {
      deps.showMain(name ? 'Name too long' : 'Add a name', () => {}, false);
      return;
    }
    const short = name.length > 26 ? `${name.slice(0, 26).trimEnd()}…` : name;
    deps.showMain(saving ? 'Saving…' : clash ? 'Fix a phrase' : `Save as ${short}`, () => void save(), ok && !saving);
  }

  function addCurrentPhrase(input: HTMLInputElement) {
    const raw = input.value;
    if (!raw.trim()) return;
    const added = addPhrase(triggers, raw, { name, library, selfId: state?.widget?.id });
    triggersEdited = true;
    if (!added.ok) {
      phraseError(added.reason);
      deps.haptic.error();
      return;
    }
    triggers = added.phrases;
    input.value = '';
    phraseError(undefined);
    renderPhrases();
  }

  function commitEdit(input: HTMLInputElement) {
    const index = editing;
    if (index === null) return;
    editing = null;
    const replaced = replacePhrase(triggers, index, input.value, { name, library, selfId: state?.widget?.id });
    triggersEdited = true;
    if (!replaced.ok) {
      editing = index;
      renderPhrases();
      phraseError(replaced.reason);
      el<HTMLInputElement>('chip-input')?.focus();
      return;
    }
    triggers = replaced.phrases;
    phraseError(undefined);
    renderPhrases();
  }

  // ---------- the draft ----------

  function showResult(drafted: Widget, answer: Pick<DraftAnswer, 'triggers' | 'description'>, text: string) {
    const widget = withDefaults(drafted);
    state = { widget, start: widget, pending: null };
    // The drafter's own sentence where it wrote one; the person's words otherwise.
    sentence = answer.description?.trim() || text;
    // The widget's title is already a name; the person's own words stand in when it
    // is missing or too long for the band.
    name = widget.title && fitsTitle(widget.title) ? widget.title : spokenName(text);
    nameEdited = false;
    const seeded = seedTriggers(answer, widget, name);
    triggers = seeded.phrases;
    seededFromDrafter = seeded.fromDrafter;
    triggersEdited = false;
    history.length = 0;
    line = '';
    editing = null;
    expanded = false;

    out.innerHTML = `
      <div class="card preview">
        <div class="lens-frame" role="img" aria-label="How this looks on your glasses"><div id="lens-host"></div></div>
        <div class="gestures" id="gestures"></div>
        <div class="menu-block">
          <span class="field-label">Menu</span>
          <div class="menu-rows" id="menu"></div>
          <p class="hint">The glasses' menu, in their order. Everything here is a rehearsal except Save.</p>
        </div>
        <p class="notice" id="notice" hidden></p>
        <p class="err" id="walk-err" hidden></p>
        <div class="actions">
          <button class="btn" type="button" id="step-back" hidden>Step back</button>
          <button class="btn" type="button" id="home-back" hidden>Back to the draft</button>
        </div>
      </div>
      <div class="card form">
        <label class="field" for="name">
          <span class="field-label">Name</span>
          <input id="name" maxlength="40" autocomplete="off" value="${esc(name)}" />
        </label>
        <p class="err" id="name-err" hidden></p>
        <div class="field">
          <span class="field-label">Say</span>
          <div class="chips" id="chips"></div>
          <p class="err" id="phrase-err" hidden></p>
          <div class="add-row">
            <input id="add-phrase" placeholder="Add a phrase" autocomplete="off" />
            <button class="btn" type="button" id="add-btn">Add</button>
          </div>
          <p class="hint" id="phrase-note"></p>
        </div>
        <div class="actions">
          <button class="btn" type="button" data-restart>Start over</button>
          ${deps.hasMainButton ? '' : '<button class="btn primary" type="button" id="page-save">Save</button>'}
        </div>
        <p class="saved" id="saved" role="status" hidden></p>
        <p class="err" id="save-err" hidden></p>
      </div>
      <div class="card form">
        <label class="field" for="instruction">
          <span class="field-label">Change it</span>
          <input id="instruction" placeholder="Make it five items" autocomplete="off" />
        </label>
        <div class="actions"><button class="btn" type="button" data-refine>Revise it</button></div>
        <p class="diff" id="diff" hidden></p>
        <p class="err" id="refine-err" hidden></p>
      </div>
      <details class="spec"><summary>Developer view: the widget's JSON</summary><pre id="spec-json"></pre></details>`;

    (el<HTMLInputElement>('name'))!.addEventListener('input', (e) => {
      name = (e.target as HTMLInputElement).value.trim();
      nameEdited = true;
      renderSaveState();
    });
    (el<HTMLInputElement>('add-phrase'))!.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Enter') return;
      e.preventDefault();
      addCurrentPhrase(e.target as HTMLInputElement);
    });
    renderSpec();
    renderPhrases();
    renderWalk();
    stopTick();
    if (widget.type === 'countdown') tick = window.setInterval(draw, 1000);
    reveal(out.querySelector('.card'));
  }

  function renderSpec() {
    const pre = el<HTMLElement>('spec-json');
    if (pre && state?.widget) pre.textContent = JSON.stringify(state.widget, null, 2);
  }

  function showFailure(reason: string) {
    state = null;
    stopTick();
    deps.haptic.error();
    out.innerHTML = `
      <div class="card">
        <h2>Couldn't build that</h2>
        <p class="meta">${esc(reason)}</p>
        <p class="hint">Try rephrasing it: one job, said the way you'd say it out loud.</p>
      </div>`;
    deps.showMain('Draft it', () => void run());
    pageDraft(true);
    reveal(out.querySelector('.card'));
  }

  /** Other saved widgets' names and phrases, so a new phrase can't steal an old one. */
  async function loadLibrary() {
    try {
      const saved = await deps.api<LibraryItem[]>('/saved');
      library = saved.map((s) => ({ id: s.id, name: s.name, triggers: s.triggers }));
      libraryChecked = true;
    } catch {
      libraryChecked = false;
    }
  }

  async function run() {
    const text = desc.value.trim();
    if (!text) {
      deps.haptic.error();
      desc.focus();
      return;
    }
    state = null;
    line = '';
    stopTick();
    out.innerHTML = lensSkeleton();
    deps.hideMain();
    pageDraft(false);
    const stop = new AbortController();
    const giveUp = window.setTimeout(() => stop.abort(), 45_000);
    try {
      const [, answer] = await Promise.all([
        loadLibrary(),
        deps.api<DraftAnswer>('/draft', {
          method: 'POST',
          body: JSON.stringify({ description: text }),
          signal: stop.signal,
        }),
      ]);
      // The backend hands back a placeholder titled "Couldn't build that" when it
      // fails; that must never reach the screen as a widget someone can save.
      if (answer.error || !answer.widget || /^couldn't build that/i.test(answer.widget.title)) {
        showFailure(draftReason(answer.error ?? 'no widget'));
        return;
      }
      showResult(answer.widget, answer, text);
    } catch (e) {
      showFailure(stop.signal.aborted ? 'The draft took too long and gave up.' : deps.why(e, 'draft the widget'));
    } finally {
      window.clearTimeout(giveUp);
    }
  }

  // ---------- rehearsal ----------

  const send: SendAction = (body) => deps.api<ActionAnswer>('/draft/action', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  async function onWalk(input: WalkInput) {
    if (!state || busy) return;
    busy = true;
    setNotice(undefined);
    setWalkError(undefined);
    const before = state;
    const step = await walk(state, input, send);
    busy = false;
    if (step.error) {
      deps.haptic.error();
      setWalkError(step.unsupported ? `${step.error} The preview still works; only the rehearsal needs it.` : step.error);
      return;
    }
    if (step.save) {
      await save();
      return;
    }
    history.push({ state: before, notice: step.notice ?? '' });
    if (history.length > 8) history.shift();
    state = step.state;
    if (step.line) flash(step.line);
    setNotice(step.notice);
    renderWalk();
    renderSpec();
  }

  function stepBack() {
    const previous = history.pop();
    if (!previous) return;
    state = previous.state;
    setNotice(previous.notice || undefined);
    setWalkError(undefined);
    renderWalk();
    renderSpec();
  }

  // ---------- refine ----------

  async function runRefine() {
    if (!state?.widget || busy) return;
    const box = el<HTMLInputElement>('instruction');
    const button = out.querySelector<HTMLButtonElement>('[data-refine]');
    const err = el<HTMLElement>('refine-err');
    const diff = el<HTMLElement>('diff');
    const instruction = box?.value.trim() ?? '';
    if (!instruction) {
      deps.haptic.error();
      box?.focus();
      return;
    }
    busy = true;
    if (button) {
      button.disabled = true;
      button.textContent = 'Revising…';
    }
    if (err) err.hidden = true;
    const outcome = await refineDraft(state.widget, instruction, (body) => deps.api<RefineAnswer>('/draft/refine', {
      method: 'POST',
      body: JSON.stringify(body),
    }));
    busy = false;
    if (button) {
      button.disabled = false;
      button.textContent = 'Revise it';
    }
    if (!outcome.ok) {
      // The draft is exactly where it was; only the reason is new.
      deps.haptic.error();
      if (err) {
        err.textContent = `${outcome.error} Your draft is unchanged.`;
        err.hidden = false;
      }
      return;
    }
    const before = sentence;
    const widget = withDefaults(outcome.widget);
    sentence = outcome.sentence;
    state = { widget, start: widget, pending: null };
    history.length = 0;
    if (!triggersEdited && Array.isArray(outcome.triggers)) {
      const reseeded = seedTriggers(outcome, widget, name);
      triggers = reseeded.phrases;
      seededFromDrafter = reseeded.fromDrafter;
    }
    if (!nameEdited) {
      name = (widget.title || name).slice(0, 40);
      const nameInput = el<HTMLInputElement>('name');
      if (nameInput) nameInput.value = name;
    }
    if (box) box.value = '';
    if (diff) {
      diff.innerHTML = `<span class="diff-label">Before</span><span class="diff-old">${esc(before)}</span>
        <span class="diff-label">Now</span><span class="diff-new">${esc(sentence)}</span>`;
      diff.hidden = false;
    }
    deps.haptic.success();
    renderPhrases();
    renderWalk();
    renderSpec();
    stopTick();
    if (widget.type === 'countdown') tick = window.setInterval(draw, 1000);
  }

  // ---------- save ----------

  async function save() {
    if (!state?.widget || saving) return;
    if (!fitsTitle(name)) {
      deps.haptic.error();
      el<HTMLInputElement>('name')?.focus();
      return;
    }
    const clash = triggers.find((t) => clashOf(t));
    if (clash) {
      deps.haptic.error();
      phraseError(`“${clash}” already opens ${clashOf(clash)}. Remove it, or rename that widget.`);
      return;
    }
    // A definition is the widget's content, not a session: the creation snapshot and the
    // undo ring stay out of it, and the opened widget records its own snapshot.
    const { id: _id, start: _start, undo: _undo, ...spec } = state.widget;
    saving = true;
    renderSaveState();
    try {
      const saved = await deps.api<{ id: string }>('/saved', {
        method: 'POST',
        body: JSON.stringify({ name, triggers, description: sentence, params: [], spec }),
      });
      deps.haptic.success();
      flash(BAND.saved(name));
      const note = el<HTMLElement>('saved');
      if (note) {
        note.textContent = 'Saved. Opening your widgets…';
        note.hidden = false;
      }
      window.setTimeout(() => deps.onSaved(saved.id), 900);
    } catch (e) {
      saving = false;
      renderSaveState();
      deps.haptic.error();
      const err = el<HTMLElement>('save-err');
      if (err) {
        err.textContent = deps.why(e, 'save it');
        err.hidden = false;
      }
    }
  }

  // ---------- events ----------

  function onClick(e: Event) {
    const target = e.target as HTMLElement;
    const startOver = target.closest('[data-restart]');
    if (startOver) {
      state = null;
      stopTick();
      out.innerHTML = '';
      deps.showMain('Draft it', () => void run());
      pageDraft(true);
      desc.focus();
      return;
    }
    const gesture = target.closest<HTMLButtonElement>('[data-gesture]');
    if (gesture) {
      void onWalk({ kind: 'gesture', gesture: gesture.dataset.gesture as Gesture });
      return;
    }
    const row = target.closest<HTMLButtonElement>('[data-menu]');
    if (row) {
      const label = row.textContent ?? '';
      const menuRow: MenuRow = {
        label,
        kind: row.dataset.menu as MenuRow['kind'],
        menuItemId: row.dataset.id ? Number(row.dataset.id) : undefined,
      };
      void onWalk({ kind: 'menu', row: menuRow });
      return;
    }
    if (target.closest('#step-back')) {
      stepBack();
      return;
    }
    if (target.closest('#home-back') && state) {
      state = { ...state, widget: state.start };
      setNotice(undefined);
      renderWalk();
      return;
    }
    if (target.closest('[data-refine]')) {
      void runRefine();
      return;
    }
    if (target.closest('#add-btn')) {
      const input = el<HTMLInputElement>('add-phrase');
      if (input) addCurrentPhrase(input);
      return;
    }
    if (target.closest('[data-draft]')) {
      void run();
      return;
    }
    if (target.closest('#page-save')) {
      void save();
      return;
    }
    const edit = target.closest<HTMLButtonElement>('[data-edit]');
    if (edit) {
      if (editing !== null) {
        const open = el<HTMLInputElement>('chip-input');
        if (open) commitEdit(open);
      }
      editing = Number(edit.dataset.edit);
      phraseError(undefined);
      renderPhrases();
      return;
    }
    const drop = target.closest<HTMLButtonElement>('[data-drop]');
    if (drop) {
      triggers = triggers.filter((_, i) => i !== Number(drop.dataset.drop));
      editing = null;
      phraseError(undefined);
      renderPhrases();
      return;
    }
    if (target.closest('[data-expand]')) {
      expanded = true;
      renderPhrases();
      return;
    }
    if (target.closest('[data-collapse]')) {
      expanded = false;
      renderPhrases();
      return;
    }
    // A tap on the preview moves the border, exactly as the wearer's swipe does.
    const canvas = target.closest<HTMLCanvasElement>('#lens-host canvas');
    if (canvas && state?.widget && (state.widget.type === 'checklist' || state.widget.type === 'list')) {
      const list = renderPage(state.widget).listObject?.[0];
      const count = list?.itemContainer.itemName.length ?? 0;
      if (!list || !count) return;
      const rect = canvas.getBoundingClientRect();
      const y = ((e as MouseEvent).clientY - rect.top) / (rect.height / CANVAS.height);
      const top = list.yPosition + Math.max(0, (list.height - count * LENS_TYPE.rowHeight) / 2);
      const rowIndex = Math.floor((y - top) / LENS_TYPE.rowHeight);
      if (rowIndex < 0 || rowIndex >= count) return;
      state = { ...state, widget: selectRow(state.widget, rowIndex) };
      draw();
    }
  }

  function onKeydown(e: KeyboardEvent) {
    const input = e.target as HTMLInputElement;
    if (input?.id === 'chip-input') {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitEdit(input);
      } else if (e.key === 'Escape') {
        editing = null;
        phraseError(undefined);
        renderPhrases();
      }
      return;
    }
    if (input?.id === 'instruction' && e.key === 'Enter') {
      e.preventDefault();
      void runRefine();
    }
  }

  function onFocusOut(e: FocusEvent) {
    const input = e.target as HTMLInputElement;
    if (input?.id !== 'chip-input' || editing === null) return;
    // A blur commits too, so a tap elsewhere keeps what was typed rather than dropping it.
    commitEdit(input);
  }

  app.addEventListener('click', onClick);
  app.addEventListener('keydown', onKeydown);
  app.addEventListener('focusout', onFocusOut);
  const redraw = () => draw();
  window.addEventListener('resize', redraw);

  deps.showMain('Draft it', () => void run());
  desc.focus();

  return {
    destroy() {
      stopTick();
      if (flashTimer !== undefined) window.clearTimeout(flashTimer);
      app.removeEventListener('click', onClick);
      app.removeEventListener('keydown', onKeydown);
      app.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', redraw);
    },
  };
}
