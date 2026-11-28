/**
 * The film's clock, as data. `BEAT_ORDER` and `BEAT_LENGTHS` decide the picture, and every
 * instant the film or the track uses is derived from them: re-ordering the story is a
 * permutation of one list, and deleting a scene is a delete. A scene is a named anchor — the
 * sentence the wearer says and the plate it builds — so the narration hangs off the scene it
 * describes rather than off a second, and the two move together.
 *
 * The running order is Jonathan's: shopping first, then cooking, then studying, then the
 * mailbox and the task list, then the studio, the keyword recall on the glasses, the stack,
 * the wall, the mark.
 */
export const FPS = 30;

/** How long each beat runs, in seconds. */
export const BEAT_LENGTHS = {
  open: 7,
  sentences: 20.4,
  mail: 19.0,
  studio: 14.5,
  recall: 5.6,
  architecture: 21,
  wall: 8.5,
  close: 10,
} as const;

export type BeatName = keyof typeof BEAT_LENGTHS;

export const BEAT_ORDER: readonly BeatName[] = [
  'open',
  'sentences',
  'mail',
  'studio',
  'recall',
  'architecture',
  'wall',
  'close',
];

export const BEATS = ((): Record<BeatName, { from: number; to: number }> => {
  const windows = {} as Record<BeatName, { from: number; to: number }>;
  let at = 0;
  for (const name of BEAT_ORDER) {
    windows[name] = { from: at, to: at + BEAT_LENGTHS[name] };
    at += BEAT_LENGTHS[name];
  }
  return windows;
})();

export const DURATION = BEAT_ORDER.reduce((sum, name) => sum + BEAT_LENGTHS[name], 0);

export const into = (beat: BeatName, offset: number): number => BEATS[beat].from + offset;

/**
 * Every scene the film cuts to, and when it starts. The three sentence scenes sit inside the
 * sentences beat; the rest open their beats. A scene is what a narration line hangs off, and
 * what a plate is built for.
 */
export const SCENE_STARTS = {
  open: BEATS.open.from,
  spaghetti: into('sentences', 0),
  timer: into('sentences', 7.6),
  deck: into('sentences', 14.2),
  mail: BEATS.mail.from,
  priya: into('mail', 6.2),
  tasks: into('mail', 14.0),
  studio: BEATS.studio.from,
  recall: BEATS.recall.from,
  architecture: BEATS.architecture.from,
  wall: BEATS.wall.from,
  close: BEATS.close.from,
} as const;

export type SceneName = keyof typeof SCENE_STARTS;

/** The instant a scene begins. */
export const sceneStart = (scene: SceneName): number => SCENE_STARTS[scene];

/** The logo lands, and the track starts with it. */
export const MUSIC_START = 1.6;

/** Inside the timer scene: the countdown runs off the frame's clock; nothing to schedule. */
/** The sentences beat's three scenes, in order: what the wearer says, and what it builds. */
export const SENTENCE_SCENES = ['spaghetti', 'timer', 'deck'] as const;

/** Inside the deck scene, in seconds from its own start: the border, then the answer. */
export const DECK_BORDER_OFFSETS = [1.6, 2.6] as const;
export const DECK_OPEN_OFFSET = 3.6;

/** The mail beat's three shots, and the presses inside them. */
export const MAIL_SHOTS_AT = [sceneStart('mail'), sceneStart('priya'), sceneStart('tasks')] as const;
export const MAIL_OPEN_AT = into('mail', 2.4);
export const MAIL_CLOSE_AT = into('mail', 4.4);
/** The Priya shot: the border browses, then the double click opens the panel's writes. */
export const PRIYA_BROWSE_AT = [into('mail', 7.4), into('mail', 8.6)] as const;
export const PRIYA_MENU_AT = into('mail', 10.2);
export const PRIYA_STAR_AT = into('mail', 12.0);
export const PRIYA_BACK_AT = into('mail', 13.2);
/** The task list: the press ticks the row, the write goes to Google Tasks, the read returns. */
export const TASK_PRESS_AT = into('mail', 15.1);
export const TASK_SYNCING_AT = into('mail', 15.9);
export const TASK_READY_AT = into('mail', 16.9);

/** The studio: Connections would be shown here, then Create, the draft, one refine, the Save. */
export const STUDIO_AT = BEATS.studio.from;
export const STUDIO_SCROLL_AT = into('studio', 3.4);
export const STUDIO_LIBRARY_AT = into('studio', 9.4);
/** The glasses' own home page, from the library the Save wrote. */
export const STUDIO_HOME_AT = into('studio', 12.4);

/** The recall: the shelf the glasses draw, then the widget coming back by its own name. */
export const RECALL_AT = BEATS.recall.from;
/** The keyword call lands here, and the wearer scores three times with the widget it brings. */
export const RECALL_OPEN_AT = into('recall', 1.6);
export const RECALL_SCORES_AT = [into('recall', 3.0), into('recall', 4.0), into('recall', 5.0)] as const;

/** The architecture beat builds six nodes as the voice names the parts, then holds. */
export const NODES_AT = into('architecture', 0.5);
export const NODE_TIMES = [0.5, 4.6, 8.6, 12.2, 14.6, 16.4] as const;

/** The wall drifts left for the whole beat. */
export const WALL_DRIFT_PX_PER_S = 155;

/** The filter sweeps open into the architecture beat, and lands on this instant. */
export const SWEEP_AT = BEATS.architecture.from;

/** The music resolves here and holds quiet to the end. */
export const RESOLVE_AT = into('close', 2.6);
