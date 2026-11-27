/**
 * The film's clock. One source of truth for the picture and the track: every scene's
 * window, every cut, the frame rate, and the two instants the music has to hit (the
 * filter sweep into the architecture beat, and the resolve).
 *
 * The storyboard's beats are held here so a change to pacing is a change to one number
 * and both the film and the track follow. Total stays under two minutes.
 */
export const FPS = 30;
export const DURATION = 118;

export const BEATS = {
  open: { from: 0, to: 7 },
  sentences: { from: 7, to: 32 },
  language: { from: 32, to: 52 },
  studio: { from: 52, to: 72 },
  architecture: { from: 72, to: 94 },
  breadth: { from: 94, to: 106 },
  close: { from: 106, to: 118 },
} as const;

/** The logo lands, and the track starts with it. */
export const MUSIC_START = 1.6;

/** Each of the three sentences starts typing here, on the beat's own boundary frame. */
export const SENTENCES_AT = [7.0, 15.3, 23.3] as const;

/** Inside the third sentence: the deck's card turns over and the panel carries the answer. */
export const SENTENCE_PANEL_AT = 29.4;

/** The language beat: three callouts, then the deck's two-beat press and double click. */
export const CALLOUTS_AT = [32.8, 33.4, 34.0] as const;
export const DECK_ROWS_AT = 40.4;
export const DECK_PANEL_AT = 44.0;
export const DECK_BACK_AT = 48.2;

/** The studio: the sentence is typed, the draft lands, one refine, then the Save. */
export const STUDIO_AT = 52.0;
export const STUDIO_SCROLL_AT = 56.6;
export const STUDIO_LIBRARY_AT = 63.2;
/** The glasses' own home page, from the library the Save wrote. Two frames early, so the
 * saved row is held rather than glimpsed. */
export const STUDIO_HOME_AT = 66.1;

/** The architecture beat builds six nodes, then holds. */
export const NODES_AT = 72.75;
export const NODE_EVERY = 2.7;

/** The wall of fifteen drifts left for the whole beat. */
export const WALL_DRIFT_PX_PER_S = 168;

/** The filter sweeps open into the architecture beat, and lands on this instant. */
export const SWEEP_AT = 72;

/** The music resolves here and holds quiet to the end. */
export const RESOLVE_AT = 115;
