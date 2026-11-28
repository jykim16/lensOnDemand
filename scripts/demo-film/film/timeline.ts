/**
 * The film's clock. One source of truth for the picture and the track: every scene's
 * window, every cut, the frame rate, and the two instants the music has to hit (the
 * filter sweep into the architecture beat, and the resolve).
 *
 * The storyboard's beats are held here so a change to pacing is a change to one number
 * and both the film and the track follow. Total stays under two minutes.
 *
 * The integration beat is three shots at 0:27 — a mailbox narrowed to one sender, a task
 * list, and the same mailbox narrowed to one person. Two sentences are swapped in as they
 * become honest, not rebuilt: `my tasks due this week` now calls `list_tasks` with
 * `dueWithinDays: 7` and returns eight rows under the title `my tasks`, and
 * `emails waiting on a reply from me` searches `is:unread -from:me`. Both replace the
 * third shot when their factory lands; the fixture's source args go with whichever
 * sentence is on screen, which is what `integration.test.ts` holds.
 */
export const FPS = 30;
export const DURATION = 114;

export const BEATS = {
  open: { from: 0, to: 7 },
  sentences: { from: 7, to: 27 },
  integration: { from: 27, to: 43 },
  language: { from: 43, to: 57 },
  studio: { from: 57, to: 74 },
  architecture: { from: 74, to: 94 },
  breadth: { from: 94, to: 104 },
  close: { from: 104, to: 114 },
} as const;

/** The logo lands, and the track starts with it. */
export const MUSIC_START = 1.6;

/** Each of the three sentences starts typing here, on the beat's own boundary frame. */
export const SENTENCES_AT = [7.0, 13.6, 20.2] as const;

/** Inside the third sentence: the deck's card turns over and the panel carries the answer. */
export const SENTENCE_PANEL_AT = 25.0;

/**
 * The integration beat's three shots, and what happens inside the first two. The mailbox
 * shot walks one message: the press opens it on the page, the press again turns the page,
 * two presses back to the list, a double click opens the panel with the two writes Gmail
 * has, and the press on `star` runs it — which is where the title slot says `refreshing`.
 */
export const INTEGRATION_SHOTS_AT = [27.0, 36.5, 40.0] as const;
export const EMAIL_READ_AT = 28.6;
export const EMAIL_TURNS_AT = [30.0, 31.4] as const;
export const EMAIL_BACK_AT = 32.8;
export const EMAIL_MENU_AT = 33.4;
export const EMAIL_STAR_AT = 34.8;
/** The list comes back after the write, which is the last state before the next shot. */
export const EMAIL_DONE_AT = 35.9;
/** The task list: the press ticks the row, the write goes to Google Tasks, the read returns. */
export const TASK_PRESS_AT = 37.4;
export const TASK_SYNCING_AT = 38.2;
export const TASK_READY_AT = 39.3;
/** The third shot browses: the border moves down two rows while the sentence lands. */
export const PRIYA_SWIPES_AT = [41.0, 42.0] as const;

/** The language beat: three callouts, then the deck's two-beat press and double click. */
export const CALLOUTS_AT = [43.8, 44.4, 45.0] as const;
export const DECK_ROWS_AT = 48.0;
export const DECK_PANEL_AT = 51.0;
export const DECK_BACK_AT = 54.0;

/** The studio: the sentence is typed, the draft lands, one refine, then the Save. */
export const STUDIO_AT = 57.0;
export const STUDIO_SCROLL_AT = 61.4;
export const STUDIO_LIBRARY_AT = 68.2;
/** The glasses' own home page, from the library the Save wrote. */
export const STUDIO_HOME_AT = 71.1;

/** The architecture beat builds six nodes, then holds. */
export const NODES_AT = 74.75;
export const NODE_EVERY = 3.0;

/** The wall of fifteen drifts left for the whole beat. */
export const WALL_DRIFT_PX_PER_S = 155;

/** The filter sweeps open into the architecture beat, and lands on this instant. */
export const SWEEP_AT = 74;

/** The music resolves here and holds quiet to the end. */
export const RESOLVE_AT = 111;
