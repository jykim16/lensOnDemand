/**
 * The integration beat's data: invented content in the shapes the real tools return.
 *
 * This file is the beat's script. Nothing here is a mockup of a screen — every row is a
 * legal `Widget` that `renderPage()` draws, and the film calls the renderer with it exactly
 * as it does for the drafter's own output. What is invented is the content, deliberately:
 * the product's mailbox and task list belong to a person, and a film does not put them on
 * screen. The same discipline as `wall-fixtures.ts`, one layer out.
 *
 * The shapes are measured, not guessed:
 *
 *   gmail.search / tasks.list_tasks return tools whose rows carry a `ref` and an `open`, and
 *   whose labels are `<sender> — <subject>` (a real capture's labels run 46–63 characters
 *   with an em dash), so a row here does too. `gmail.search {query:"from:github",max:10}`
 *   returns ten rows; the film shows ten, because a beat that shows four is claiming a
 *   narrower tool than the product has.
 *
 * Two sentences are deliberately absent, both because the product cannot say them yet:
 * `my tasks due this week` (the drafter returns an unfiltered list under a filtered title,
 * JON-130) and `emails waiting on a reply` (the query built is "mail not from you", which
 * is a different thing). When JON-130 lands, the task shot's sentence can be narrowed to a
 * filtered one here and the reply beat becomes a swap, not a rebuild.
 */
import type { Widget } from '@lod/widget-spec';

export const SENTENCES = {
  github: 'show me emails from github',
  tasks: 'my tasks',
  priya: 'emails from priya',
} as const;

/**
 * The call each plate represents: the plugin, the tool, and the arguments the widget was
 * minted from. A live run of the github sentence returned `{query:"from:github",max:10}`
 * twice and an empty argument object once, over the same ten filtered rows — a plate can
 * be a photograph of a filtered fetch whose own call carries no filter (JON-131). Stating
 * the source beside the rows is what lets `integration.test.ts` refuse a plate and a call
 * that disagree.
 */
export type ToolSource = {
  plugin: 'gmail' | 'tasks';
  tool: string;
  args: Record<string, unknown>;
};

export const SOURCES: Record<keyof typeof SENTENCES, ToolSource> = {
  github: { plugin: 'gmail', tool: 'search', args: { query: 'from:github', max: 10 } },
  tasks: { plugin: 'tasks', tool: 'list_tasks', args: {} },
  priya: { plugin: 'gmail', tool: 'search', args: { query: 'from:priya', max: 10 } },
};

/**
 * A row of a plugin-backed list: the label Gmail shows, a ref, and the prose it opens. The
 * prose opens on the page (the drill-in), not in the panel, because a message is read and
 * not glanced at: `target: 'body'` is what the product does for a long body, and `pages` is
 * how the reader paginates it.
 */
const mailRow = (id: string, label: string, body: string, ref: string, pages?: string[]) => ({
  id,
  label,
  ref,
  open: { body, pages, target: 'body' as const },
});

/**
 * The panel's own rows for the mailbox: the two writes Gmail offers on a message, in the
 * shape `sidebar-row.test.ts` holds — a `plugin.call` whose argument is the bordered row's
 * ref, so the press acts on whatever the wearer has selected and nothing else.
 */
/* eslint-disable-next-line -- a mail widget's double click is the sidebar's, so it binds
   only the press; the schema refuses a widget that binds both. */
export const MAIL_SIDEBAR = {
  rows: [
    { label: 'archive', action: { op: 'plugin.call' as const, plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: false } },
    { label: 'star', action: { op: 'plugin.call' as const, plugin: 'gmail', tool: 'star', args: { id: '$selected.ref' }, confirm: false } },
  ],
};

/** Ten rows, the count `gmail.search {query: "from:github", max: 10}` actually returns. */
export const GITHUB_ROWS: Widget = {
  id: 'film-github',
  type: 'list',
  title: 'emails from github',
  items: [
    mailRow('g0', 'GitHub — [lensOnDemand] pull request #84 merged',
      'Merged into main by jykim16. 12 files changed, 3 commits. The demo film generator ships as a build artifact, so the repo stays a source tree.',
      '4f2a91c0e7',
      ['Merged into main by jykim16.',
       '12 files changed, 3 commits.',
       'The demo film generator ships as a build artifact, so the repo stays a source tree and the video is rebuilt by one command.']),
    mailRow('g1', 'GitHub — Security alert: new sign-in to your account',
      'A new sign-in to your GitHub account was recorded from San Francisco, CA. If this was you, no action is needed.', '9b71d2f4aa'),
    mailRow('g2', 'GitHub — [lensOnDemand] workflow run failed on main',
      'Run 1180 failed at the typecheck step. 1 error in scripts/demo-film: cannot find module widget-spec.', '1c88e05b3d'),
    mailRow('g3', 'GitHub — You were mentioned in even-realities/sdk#212',
      'sam-evenson mentioned you: "does the text host keep its border across a rebuild on 0.0.16?"', '7d0f42ae18'),
    mailRow('g4', 'GitHub — Your Dependabot alerts for widget-spec',
      'One moderate alert in a development dependency. Dependabot opens a pull request when a patched version ships.', 'b3e6a19c72'),
    mailRow('g5', 'GitHub — [lensOnDemand] a new review on #84',
      'A review was submitted on your pull request: 2 comments, neither blocking. Both are about the wall fixtures.', 'e58c201b90'),
    mailRow('g6', 'GitHub — Personal access token expiring in 5 days',
      'The token lens-ci expires on 3 December. Generate a replacement before then to keep the workflow running.', '2ad47f6b1c'),
    mailRow('g7', 'GitHub — [lensOnDemand] 2 issues need triage',
      'Two issues were opened without a label. The template asks for the unit and the evidence before triage.', '6f1b9d0a53'),
    mailRow('g8', 'GitHub — Weekly digest: 14 pull requests touched',
      'Your repositories had 3 merges, 2 reviews and 9 comments in the last seven days.', 'c9041ea7b6'),
    mailRow('g9', 'GitHub — [lensOnDemand] branch protection bypassed',
      'A push to main skipped the required review. The rule is enforced again on the next push.', '83b2f0c41d'),
  ],
  selected: 0,
  sidebar: MAIL_SIDEBAR,
  bindings: { press: { op: 'view.open' } },
};

/** Nine rows in `tasks.list_tasks` shape, none done, so the count reads 0/9. */
const task = (id: string, label: string, ref: string) => ({
  id,
  label,
  ref,
  domain: { kind: 'bool' as const },
  value: false,
  done: false,
});

export const TASK_ROWS: Widget = {
  id: 'film-tasks',
  type: 'checklist',
  title: 'my tasks',
  items: [
    task('t0', 'renew passport before march', 'a71f0c93'),
    task('t1', 'reply to sam about the lease', 'b05e2d18'),
    task('t2', 'book the dentist', '3c9a74ee'),
    task('t3', 'order new lens cloths', 'd2b1605f'),
    task('t4', 'send jonathan the film by friday', '58e7c3a2'),
    task('t5', 'cancel the storage unit', '6a0d81b4'),
    task('t6', 'ask framer about the invoice', '9f47b2c6'),
    task('t7', 'get the bike serviced', 'e12c0a87'),
    task('t8', 'pay the water bill', '07b3f5d9'),
  ],
  bindings: { press: { op: 'item.toggle' } },
};

/**
 * The same mailbox while the star runs: `refreshing` is the product's own word for it
 * (`apps/backend/src/data.ts`), drawn in the title slot while the rows the wearer is
 * reading stay exactly where they are — the panel never blanks for a write.
 */
export const GITHUB_SYNCING: Widget = { ...GITHUB_ROWS, dataState: { state: 'refreshing' } };

/** The same list after the wearer's press on the first row: the count moves to 1/9. */
export const TASK_TICKED: Widget = {
  ...TASK_ROWS,
  items: TASK_ROWS.items!.map((item, index) => (index === 0 ? { ...item, value: true, done: true } : item)),
};

/**
 * The tick on its way back to Google Tasks: the write goes to the plugin and the list is
 * re-read, which is what `refreshing` in the title slot is — the same state the mailbox
 * shows while the star runs.
 */
export const TASK_SYNCING: Widget = { ...TASK_TICKED, dataState: { state: 'refreshing' } };

/** Four rows from one sender: the same tool, narrowed, which is the point of the shot. */
export const PRIYA_ROWS: Widget = {
  id: 'film-priya',
  type: 'list',
  title: 'emails from priya',
  items: [
    mailRow('p0', 'Priya Raman — invoice for the november shoot',
      'Invoice 0148 attached in your shared folder. Payment by the 30th keeps us ahead of the quarter.', '1174b0e9dc'),
    mailRow('p1', 'Priya Raman — re: lens copy, two edits',
      'Changed "say a sentence" to "say it once" in the second paragraph. The rest reads well to me.', '92c6f310a4'),
    mailRow('p2', 'Priya Raman — can you send the cut by friday',
      'The client screens on Monday morning, so a link by Friday gives us the weekend for notes.', '4de8017b35'),
    mailRow('p3', 'Priya Raman — photos from the launch',
      'Two hundred frames in the shared album, the sharp ones are sorted to the front.', 'a0b5c72e18'),
  ],
  selected: 0,
  sidebar: MAIL_SIDEBAR,
  bindings: { press: { op: 'view.open' } },
};

/** The Priya list while the star runs: the product's own word for a write in flight. */
export const PRIYA_SYNCING: Widget = { ...PRIYA_ROWS, dataState: { state: 'refreshing' } };
