import {
  bodyRows, BRIGHTNESS, centre, fitWords, glyphFor, HINT_SEPARATOR, INNER_W, LIFECYCLE_RESULT, NO_MATCH_RESULT,
  type Widget,
} from '@lod/widget-spec';

/**
 * The hint band's state channel, and the idle page it falls back to. The title
 * band always belongs to the widget — the renderer owns it, status slot included —
 * so listening, thinking, errors and offline are hint-band states with a lifetime
 * (LENS-6 section 3, refinement 2).
 */

/** How long a transient state stays before the widget's own hint comes back. */
export const TRANSIENT_MS = 3000;
/** Errors get longer, because they are the only reason the lens is doing nothing. */
export const ERROR_MS = 4000;

export type Hint = { text: string; color: number };

const fit = (text: string) => fitWords(text, INNER_W);

export const HINTS = {
  listening: (): Hint => ({ text: fit(`${glyphFor('listening')} listening`), color: BRIGHTNESS.chrome }),
  thinking: (): Hint => ({ text: fit(`${glyphFor('thinking')} thinking`), color: BRIGHTNESS.chrome }),
  /** What the mic heard, while the agent works: the wearer can see whether it listened. */
  heard: (text: string): Hint => ({ text: fit(`${glyphFor('thinking')} ${text}`), color: BRIGHTNESS.chrome }),
  offline: (): Hint => ({ text: fit(`offline${HINT_SEPARATOR}retrying`), color: BRIGHTNESS.chrome }),
  error: (reason: string): Hint => ({ text: fit(`${glyphFor('error')} ${reason}`), color: BRIGHTNESS.content }),
  /**
   * Save reports itself under the widget's own title: the glasses have no text
   * input, so Save never asks for a name (glasses-interaction.md §3). A widget that
   * is already saved re-saves and says so; it is never an error. The words are
   * lens-style.ts's, so the band and the voice matcher cannot disagree.
   */
  saved: (name: string): Hint => ({ text: fit(LIFECYCLE_RESULT.saved(name)), color: BRIGHTNESS.chrome }),
  savedAgain: (name: string): Hint => ({ text: fit(LIFECYCLE_RESULT.savedAgain(name)), color: BRIGHTNESS.chrome }),
  /**
   * A refused Save says why in its own words ("can't save this · it's live view"): the
   * route sends a code and SAVE_REFUSAL maps it to the line the band shows.
   */
  refusal: (line: string): Hint => ({ text: fit(line), color: BRIGHTNESS.content }),
  /**
   * A widget that is open heard something it has no action for. It stays as it is:
   * a widget never silently becomes a different widget.
   */
  noMatch: (): Hint => ({ text: fit(NO_MATCH_RESULT), color: BRIGHTNESS.content }),
  /**
   * `more…` was picked: the app cannot open the firmware menu (§2), so the band says
   * where the complete list is instead. The words are lens-style.ts's, like the rest.
   */
  result: (line: string): Hint => ({ text: fit(line), color: BRIGHTNESS.chrome }),
};

export const IDLE_TITLE = 'lens on demand';
export const IDLE_EXAMPLES = ['12-minute pasta timer', 'show my grocery list', 'keep score, me vs sam'];
export const IDLE_ROTATE_MS = 4000;

/** The idle page: the renderer has no widget to work from, so main.ts hands it this one. */
export function idleWidget(index = 0): Widget {
  return { id: 'idle', type: 'text', title: IDLE_TITLE, body: idleBody(index), bindings: {} };
}

/**
 * One example sentence, centred by measurement, on the body's middle row.
 * The pad comes after the fit, because fitWords would collapse it.
 */
export function idleBody(index = 0): string {
  const line = centre(fit(IDLE_EXAMPLES[index % IDLE_EXAMPLES.length]!));
  return '\n'.repeat(Math.max(0, Math.floor(bodyRows() / 2) - 1)) + line;
}

/**
 * One hint band, three layers: a transient flash wins, then a held state, then the
 * widget's own hint. Nothing here touches the title band.
 */
export class HintChannel {
  private held: Hint | null = null;
  private flashed: Hint | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly paint: (hint: Hint) => void,
    private readonly base: () => string,
  ) {}

  /** Show a state for `ms`, then fall back to the held state or the widget's hint. */
  flash(hint: Hint, ms = TRANSIENT_MS): void {
    this.flashed = hint;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flashed = null;
      this.repaint();
    }, ms);
    this.repaint();
  }

  /** A state that stays until release() or a new widget. */
  hold(hint: Hint): void {
    this.held = hint;
    this.repaint();
  }

  /** Back to the widget's own hint. */
  release(): void {
    this.held = null;
    this.repaint();
  }

  /** A new widget ends every state: what was said about the old one is stale. */
  clear(): void {
    this.held = null;
    this.flashed = null;
    clearTimeout(this.timer);
    this.repaint();
  }

  /** Repaint after the widget changed underneath an unchanged state. */
  refresh(): void {
    this.repaint();
  }

  current(): Hint {
    return this.flashed ?? this.held ?? { text: fit(this.base()), color: BRIGHTNESS.chrome };
  }

  private repaint(): void {
    this.paint(this.current());
  }
}
