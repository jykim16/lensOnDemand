import { LIFECYCLE_RESULT, withDefaults, type Gesture, type Widget } from '@lod/widget-spec';
import {
  collisionFor, definitionFor, fitsTitle, refine as refineDraft, seedTriggers,
  type ActionAnswer, type DraftAnswer, type LibraryItem, type RefineAnswer, type SendAction,
} from './draft.js';
import {
  diffHtml, esc, menuRowOf, nameFieldHtml, PhraseBox, previewCardHtml, Rehearsal, refineCardHtml,
  sayFieldHtml, specCardHtml,
} from './parts.js';

/**
 * Create: say what you want, watch the draft work, then name it and save it.
 *
 * The draft is never a form. It is the widget itself, drawn by the shared renderer
 * and driven through the backend's stateless draft-action route, so every button is
 * walkable before anything reaches the glasses. The phrases under it are the ones
 * the drafter suggested for this widget, editable one by one, and the box below
 * asks for a change in plain words.
 */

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
  let saving = false;
  let busy = false;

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

  /** One action against the draft, resolved by the backend. Nothing is stored or sent to the lens. */
  const send: SendAction = (body) => deps.api<ActionAnswer>('/draft/action', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  /** The draft as the person has played with it: drawn by the renderer, walked by the backend. */
  const rehearsal = new Rehearsal({
    send,
    haptic: deps.haptic,
    onchange: () => renderSpec(),
  });

  // ---------- phrases ----------

  const clashOf = (phrase: string) => collisionFor(phrase, library, rehearsal.widget?.id);

  const phrases = new PhraseBox({
    get: () => triggers,
    set: (next) => { triggers = next; },
    name: () => name,
    library: () => library,
    selfId: () => rehearsal.widget?.id,
    haptic: deps.haptic,
    onedit: () => { triggersEdited = true; },
    note: () => {
      // An empty list is an answer, not a gap: the drafter looked and had no phrase.
      if (triggers.length === 0) {
        return { text: "No phrases yet. Add how you'd ask for it; its name works on its own.", unshared: !libraryChecked };
      }
      return seededFromDrafter
        ? { text: 'These are the phrases the drafter picked for this widget. Say any of them, or its name.', unshared: !libraryChecked }
        : { text: "The drafter didn't suggest phrases, so these are this studio's fallback by widget type. Edit them to fit.", fallback: true, unshared: !libraryChecked };
    },
    onchange: () => renderSaveState(),
  });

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

  // ---------- the draft ----------

  function showResult(drafted: Widget, answer: Pick<DraftAnswer, 'triggers' | 'description'>, text: string) {
    const widget = withDefaults(drafted);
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
    phrases.editing = null;
    phrases.expanded = false;

    out.innerHTML = `
      ${previewCardHtml()}
      <div class="card form">
        ${nameFieldHtml(name)}
        ${sayFieldHtml()}
        <div class="actions">
          <button class="btn" type="button" data-restart>Start over</button>
          ${deps.hasMainButton ? '' : '<button class="btn primary" type="button" id="page-save">Save</button>'}
        </div>
        <p class="saved" id="saved" role="status" hidden></p>
        <p class="err" id="save-err" hidden></p>
      </div>
      ${refineCardHtml('Make it five items')}
      ${specCardHtml()}`;

    (el<HTMLInputElement>('name'))!.addEventListener('input', (e) => {
      name = (e.target as HTMLInputElement).value.trim();
      nameEdited = true;
      renderSaveState();
    });
    rehearsal.set(widget);
    renderSpec();
    phrases.render();
    reveal(out.querySelector('.card'));
  }

  function renderSpec() {
    const pre = el<HTMLElement>('spec-json');
    const widget = rehearsal.widget;
    if (pre && widget) pre.textContent = JSON.stringify(widget, null, 2);
  }

  function showFailure(reason: string) {
    rehearsal.destroy();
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
    rehearsal.destroy();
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

  // ---------- refine ----------

  async function runRefine() {
    const widget = rehearsal.widget;
    if (!widget || busy) return;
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
    const outcome = await refineDraft(widget, instruction, (body) => deps.api<RefineAnswer>('/draft/refine', {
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
    const revised = withDefaults(outcome.widget);
    sentence = outcome.sentence;
    if (!triggersEdited && Array.isArray(outcome.triggers)) {
      const reseeded = seedTriggers(outcome, revised, name);
      triggers = reseeded.phrases;
      seededFromDrafter = reseeded.fromDrafter;
    }
    if (!nameEdited) {
      // The name follows the widget's new title only when the band can draw that title
      // whole. A title that would be cut is not quietly shortened here: the person's
      // name stays what it was, and anything they type is refused with its reason by
      // the same measurement the save uses.
      const proposed = (revised.title || '').trim();
      if (fitsTitle(proposed, revised)) {
        name = proposed;
        const nameInput = el<HTMLInputElement>('name');
        if (nameInput) nameInput.value = name;
      }
    }
    if (box) box.value = '';
    if (diff) {
      diff.innerHTML = diffHtml(before, sentence);
      diff.hidden = false;
    }
    deps.haptic.success();
    rehearsal.set(revised);
    phrases.render();
    renderSpec();
  }

  // ---------- save ----------

  async function save() {
    const widget = rehearsal.widget;
    if (!widget || saving) return;
    if (!fitsTitle(name)) {
      deps.haptic.error();
      el<HTMLInputElement>('name')?.focus();
      return;
    }
    const clash = triggers.find((t) => clashOf(t));
    if (clash) {
      deps.haptic.error();
      phrases.error(`“${clash}” already opens ${clashOf(clash)}. Remove it, or rename that widget.`);
      return;
    }
    // A definition is the widget's content, not a session: the creation snapshot and the
    // undo ring stay out of it, and the saved name is the title the glasses draw.
    const spec = definitionFor(widget, name);
    saving = true;
    renderSaveState();
    try {
      const saved = await deps.api<{ id: string }>('/saved', {
        method: 'POST',
        body: JSON.stringify({ name, triggers, description: sentence, params: [], spec }),
      });
      deps.haptic.success();
      rehearsal.flash(LIFECYCLE_RESULT.saved(name));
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
    if (target.closest('[data-restart]')) {
      rehearsal.destroy();
      out.innerHTML = '';
      deps.showMain('Draft it', () => void run());
      pageDraft(true);
      desc.focus();
      return;
    }
    const gesture = target.closest<HTMLButtonElement>('[data-gesture]');
    if (gesture) {
      void rehearsal.input({ kind: 'gesture', gesture: gesture.dataset.gesture as Gesture });
      return;
    }
    const row = target.closest<HTMLElement>('[data-menu]');
    if (row) {
      void rehearsal.input({ kind: 'menu', row: menuRowOf(row) });
      return;
    }
    if (target.closest('#step-back')) {
      rehearsal.back();
      return;
    }
    if (target.closest('[data-refine]')) {
      void runRefine();
      return;
    }
    if (target.closest('[data-draft]')) {
      void run();
      return;
    }
    if (target.closest('#page-save')) {
      void save();
    }
  }
  function onKeydown(e: KeyboardEvent) {
    const input = e.target as HTMLInputElement;
    if (input?.id === 'instruction' && e.key === 'Enter') {
      e.preventDefault();
      void runRefine();
    }
  }

  app.addEventListener('click', onClick);
  app.addEventListener('keydown', onKeydown);
  const redraw = () => rehearsal.draw();
  window.addEventListener('resize', redraw);

  deps.showMain('Draft it', () => void run());
  desc.focus();

  return {
    destroy() {
      phrases.unmount();
      rehearsal.destroy();
      app.removeEventListener('click', onClick);
      app.removeEventListener('keydown', onKeydown);
      window.removeEventListener('resize', redraw);
    },
  };
}
