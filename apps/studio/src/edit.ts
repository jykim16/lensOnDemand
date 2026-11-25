import { fillParams, LIFECYCLE_RESULT, withDefaults, type Gesture, type SavedWidget, type Widget } from '@lod/widget-spec';
import {
  addPhrase, definitionFor, oldNameOffer, planSave, refine as refineDraft, seedTriggers,
  type ActionAnswer, type LibraryItem, type RefineAnswer, type SavePlan, type SendAction,
} from './draft.js';
import { HttpError } from './live.js';
import {
  diffHtml, esc, menuRowOf, nameFieldHtml, PhraseBox, previewCardHtml, Rehearsal, refineCardHtml,
  sayFieldHtml, specCardHtml,
} from './parts.js';

/**
 * The library editor: one saved widget, opened from Library, changed the way a draft
 * is changed and written back to the entry it came from.
 *
 * Its name is what voice matches on the glasses, so it is editable here — the studio
 * is the only place a name can be typed — and it is measured against the title band
 * before it can be saved. Its phrases follow the same rules as a draft's. One
 * sentence in the box revises the widget itself, shown as a diff of what that
 * sentence now says, and nothing a failed call does can cost the person their work.
 */

export type EditDeps = {
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  why: (e: unknown, action: string) => string;
  haptic: { error(): void; success(): void };
  showMain: (text: string, onClick: () => void, active?: boolean) => void;
  /** Telegram's MainButton carries Save; a browser has none, so the page draws its own. */
  hasMainButton: boolean;
  /** The library entry this editor opened. */
  id: string;
  /** Saved, and the entry to point at in the library. */
  onSaved: (id: string) => void;
  /** Leave the editor without saving: back to the library. */
  onClose: () => void;
};

export type EditScreen = {
  /** The editor was left: stop its clock and drop its listeners. */
  destroy(): void;
};

export function editSavedWidget(deps: EditDeps): EditScreen {
  const app = document.getElementById('app')!;
  app.innerHTML = '<div class="card skeleton"><span></span><span></span></div>';

  let entry: SavedWidget | null = null;
  let library: LibraryItem[] = [];
  /** The name the entry answers to right now: what a rename is a change from. */
  let savedName = '';
  let name = '';
  let triggers: string[] = [];
  /** The entry's one sentence, revised by each change. */
  let sentence = '';
  /** The definition as it was opened: what an untouched screen would save back. */
  let opened: Record<string, unknown> = {};
  let saving = false;
  let busy = false;

  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

  const send: SendAction = (body) => deps.api<ActionAnswer>('/draft/action', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  /** The saved widget, drawn and pressed exactly as the draft is. */
  const rehearsal = new Rehearsal({
    send,
    haptic: deps.haptic,
    onchange: () => {
      renderSpec();
      renderSaveState();
    },
  });

  const phrases = new PhraseBox({
    get: () => triggers,
    set: (next) => { triggers = next; },
    name: () => name,
    library: () => library,
    selfId: () => deps.id,
    haptic: deps.haptic,
    note: () => triggers.length === 0
      // An empty list is an answer: the name alone opens this widget.
      ? { text: "No phrases yet. Add how you'd ask for it; its name works on its own." }
      : { text: 'These are the phrases saved with this widget. Say any of them, or its name.' },
    onchange: () => {
      renderOffer();
      renderSaveState();
    },
  });

  // ---------- what a save would do ----------

  /**
   * The body a save would post, or the one reason it cannot — the same check the
   * Save button and the save itself read, so they can never disagree.
   */
  function plan(): SavePlan | null {
    const widget = rehearsal.widget;
    if (!widget || !entry) return null;
    return planSave({ entry, opened, name, triggers, description: sentence, widget, library });
  }

  /** The one rule for an edit: what you change, the glasses can still draw and say. */
  function renderSaveState() {
    const p = plan();
    const bad = p && !p.ok ? p : null;
    const err = el<HTMLElement>('name-err');
    if (err) {
      err.textContent = bad?.field === 'name' ? bad.reason : '';
      err.hidden = bad?.field !== 'name';
    }
    const ok = Boolean(p?.ok);
    const pageSave = el<HTMLButtonElement>('page-save');
    if (pageSave) pageSave.disabled = !ok || saving;
    deps.showMain(
      saving ? 'Saving…' : ok ? 'Save changes' : bad?.field === 'phrase' ? 'Fix a phrase' : 'Fix the name',
      () => void save(),
      ok && !saving,
    );
  }

  /**
   * After a rename the old name is still how the wearer has been asking for this
   * widget, so it is offered as a phrase — never kept silently, and only while no
   * other widget answers to it.
   */
  function renderOffer() {
    const box = el<HTMLElement>('old-name');
    if (!box || !entry) return;
    const offer = oldNameOffer(savedName, name, triggers, library, deps.id);
    box.hidden = !offer;
    if (!offer) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `
      <span class="field-label">It used to be called</span>
      <div class="chips"><button class="chip" type="button" data-offer="${esc(offer)}">Also say “${esc(offer)}”</button></div>
      <p class="hint">If you've been asking for it by the old name, add it so that still works.</p>`;
  }

  // ---------- drawing ----------

  function render(widget: Widget) {
    app.innerHTML = `
      <p class="lead">Change this widget and save it. It keeps its place in your library.</p>
      ${previewCardHtml()}
      <div class="card form">
        ${nameFieldHtml(name)}
        <p class="meta" id="sentence">${esc(sentence)}</p>
        ${sayFieldHtml()}
        <div class="field" id="old-name" hidden></div>
        <div class="actions">
          <button class="btn" type="button" data-back>Back to your widgets</button>
          ${deps.hasMainButton ? '' : '<button class="btn primary" type="button" id="page-save">Save changes</button>'}
        </div>
        <p class="saved" id="saved" role="status" hidden></p>
        <p class="err" id="save-err" hidden></p>
      </div>
      ${refineCardHtml('Make it five items')}
      ${specCardHtml()}`;

    el<HTMLInputElement>('name')!.addEventListener('input', (e) => {
      name = (e.target as HTMLInputElement).value.trim();
      // The title band is where a name is seen, so the frame shows the typing.
      rehearsal.retitle(name);
      renderOffer();
      renderSaveState();
    });
    rehearsal.set(widget);
    phrases.render();
    renderSpec();
    renderOffer();
    renderSaveState();
  }

  function renderSpec() {
    const pre = el<HTMLElement>('spec-json');
    const widget = rehearsal.widget;
    if (pre && widget) pre.textContent = JSON.stringify(widget, null, 2);
  }

  function setSaved(text: string | undefined) {
    const note = el<HTMLElement>('saved');
    if (!note) return;
    note.textContent = text ?? '';
    note.hidden = !text;
  }

  function setSaveError(text: string | undefined) {
    const err = el<HTMLElement>('save-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }

  function setRefineError(text: string | undefined) {
    const err = el<HTMLElement>('refine-err');
    if (!err) return;
    err.textContent = text ?? '';
    err.hidden = !text;
  }

  // ---------- load ----------

  /** The entry, and every other entry's name and phrases, so an edit cannot steal one. */
  async function load() {
    let saved: SavedWidget[];
    try {
      saved = await deps.api<SavedWidget[]>('/saved');
    } catch (e) {
      showCard('Nothing came back', deps.why(e, 'open this widget'), true);
      return;
    }
    library = saved.map((s) => ({ id: s.id, name: s.name, triggers: s.triggers }));
    entry = saved.find((s) => s.id === deps.id) ?? null;
    if (!entry) {
      showCard('This widget is gone', 'It was deleted, so there is nothing to edit here.', false);
      return;
    }
    const widget = withDefaults(fillParams(entry, entry.id));
    opened = definitionFor(widget, entry.name);
    savedName = entry.name;
    name = entry.name;
    sentence = entry.description;
    triggers = seedTriggers({ triggers: entry.triggers }, widget, name).phrases;
    render(widget);
  }

  /** A screen with nothing to edit on it: one sentence and the way back. */
  function showCard(title: string, message: string, retry: boolean) {
    deps.showMain('Back to your widgets', () => deps.onClose(), true);
    app.innerHTML = `
      <div class="card">
        <h2>${esc(title)}</h2>
        <p class="meta">${esc(message)}</p>
        <div class="actions">
          ${retry ? '<button class="btn primary" type="button" data-retry>Try again</button>' : ''}
          <button class="btn" type="button" data-back>Back to your widgets</button>
        </div>
      </div>`;
  }

  // ---------- refine ----------

  /** What went wrong with a revision, in plain words a person can act on. */
  function changeReason(error: string): string {
    if (/rate|quota|429|too many/i.test(error)) return 'Too many changes at once. Wait a minute, then try again.';
    if (/timeout|timed out|abort/i.test(error)) return 'The change took too long and gave up.';
    if (/fetch|network|HTTP 5|returned nothing|returned no|bad gateway/i.test(error)) {
      return "The studio couldn't reach the drafter.";
    }
    return error.replace(/[.!?]*$/, '.');
  }

  async function runRefine() {
    const widget = rehearsal.widget;
    if (!widget || busy) return;
    const box = el<HTMLInputElement>('instruction');
    const button = app.querySelector<HTMLButtonElement>('[data-refine]');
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
    setRefineError(undefined);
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
      // The widget is exactly where it was, and so are the name and the phrases: a
      // failed revision costs the person nothing but the sentence it could not apply.
      deps.haptic.error();
      setRefineError(`${changeReason(outcome.error)} Nothing changed, and your edits are still here.`);
      return;
    }
    const before = sentence;
    sentence = outcome.sentence;
    if (box) box.value = '';
    if (diff) {
      diff.innerHTML = diffHtml(before, sentence);
      diff.hidden = false;
    }
    const meta = el<HTMLElement>('sentence');
    if (meta) meta.textContent = sentence;
    // The revision is the widget's own; the name and the phrases are the person's. A
    // revision is not allowed to rewrite what voice matches on, and the phrases in the
    // entry were saved deliberately, so its suggestions are not taken here.
    rehearsal.set(withDefaults(outcome.widget));
    rehearsal.retitle(name);
    deps.haptic.success();
    renderSpec();
    renderSaveState();
  }

  // ---------- save ----------

  /** Why a save the route refused failed, in words the person can act on. */
  function saveReason(e: unknown): string {
    if (e instanceof HttpError && e.status === 400) {
      return "Your glasses couldn't show this version, so nothing was saved. Your changes are still here.";
    }
    return deps.why(e, 'save it');
  }

  async function save() {
    const p = plan();
    if (!p || saving) return;
    if (!p.ok) {
      deps.haptic.error();
      if (p.field === 'name') el<HTMLInputElement>('name')?.focus();
      else phrases.error(p.reason);
      return;
    }
    if (!p.changed) {
      // Nothing to write: the entry already holds this, and a version that climbed on
      // an invisible save would make the library's history lie.
      deps.haptic.success();
      setSaved('Nothing changed. Opening your widgets…');
      window.setTimeout(() => deps.onSaved(p.body.id), 900);
      return;
    }
    saving = true;
    setSaveError(undefined);
    setSaved(undefined);
    renderSaveState();
    try {
      // An edit is an update: the body carries this entry's id, so the Worker keeps the
      // one entry and bumps its version instead of making a second widget.
      const saved = await deps.api<SavedWidget>('/saved', {
        method: 'POST',
        body: JSON.stringify(p.body),
      });
      deps.haptic.success();
      rehearsal.flash(LIFECYCLE_RESULT.savedAgain(p.body.name));
      setSaved('Saved. Opening your widgets…');
      window.setTimeout(() => deps.onSaved(saved.id), 900);
    } catch (e) {
      saving = false;
      renderSaveState();
      deps.haptic.error();
      setSaveError(saveReason(e));
    }
  }

  // ---------- events ----------

  function onClick(e: Event) {
    const target = e.target as HTMLElement;
    if (target.closest('[data-back]')) {
      deps.onClose();
      return;
    }
    if (target.closest('[data-retry]')) {
      void load();
      return;
    }
    const offer = target.closest<HTMLElement>('[data-offer]');
    if (offer) {
      const added = addPhrase(triggers, offer.dataset.offer ?? '', { name, library, selfId: deps.id });
      if (!added.ok) {
        deps.haptic.error();
        phrases.error(added.reason);
        return;
      }
      triggers = added.phrases;
      phrases.error(undefined);
      phrases.render();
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
    if (target.closest('#page-save')) void save();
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
  void load();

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
