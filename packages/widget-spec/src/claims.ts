import type { Widget } from './schema.js';

/**
 * A widget's title is a claim about its fetch (widget-types.md §2): the header says what the
 * rows are, so a title that names a filter the source's arguments do not apply is the screen
 * telling the wearer something the data does not carry — the same defect as drawing rows under
 * a source that is not connected. Two live probes of Nov 27 hit it: "my tasks due this week"
 * shipped every task in the list because tasks.list_tasks was called with `{list}` alone, and
 * "emails waiting on a reply" shipped `in:anywhere -from:me`, which is "mail not from me".
 *
 * The vocabulary below is deliberately small: the words a title can use to claim a narrowing,
 * and the argument each of them needs from the tool that was actually called. A source with no
 * way to express the filter cannot back the claim, so the title has to stop making it.
 */

type Source = NonNullable<Widget['source']>;

type Claim = {
  /** What the title is claiming, for the refusal the drafter gets back. */
  says: string;
  pattern: RegExp;
  /** Whether the call the widget will make again carries the filter the title names. */
  backed: (source: Source) => boolean;
};

const query = (source: Source): string => (typeof source.args.query === 'string' ? source.args.query : '');
const gmailSearch = (source: Source): boolean => source.plugin === 'gmail' && source.tool === 'search';

/** Gmail's own date operators: the only way a search can narrow by when. */
const DATED = /\b(newer_than|older_than|after|before):/i;
const UNREAD = /\b(is:unread|label:unread)\b/i;
/** Mail from somebody else: what makes an unread message one the wearer has not answered. */
const NOT_FROM_ME = /(^|\s)-from:me\b/i;

const CLAIMS: Claim[] = [
  {
    says: 'a due or date filter',
    pattern: /\b(due|overdue|deadline|today|tonight|tomorrow|this week|next week|this month)\b/i,
    backed: (source) =>
      source.plugin === 'tasks' ? Number(source.args.dueWithinDays) > 0 : gmailSearch(source) && DATED.test(query(source)),
  },
  {
    says: 'unread mail',
    pattern: /\bunread\b/i,
    backed: (source) => gmailSearch(source) && UNREAD.test(query(source)),
  },
  {
    says: 'mail waiting on a reply',
    pattern: /waiting (on|for) (a |my )?reply|waiting on me|awaiting (a |an |my )?reply|needs? (a )?reply|unanswered/i,
    backed: (source) => gmailSearch(source) && UNREAD.test(query(source)) && NOT_FROM_ME.test(query(source)),
  },
];

/**
 * The arguments a tool's own schema requires that a source does not carry, by name. A required
 * argument is one the schema says cannot be `undefined`; the schema is the authority, so there
 * is no list of filters here to grow. A blank string counts as absent, because a search with an
 * empty query is the whole mailbox and a task call with an empty list id is no list at all.
 *
 * This is the same defect as an unbacked title, one layer down: on c3f6ab3f, one draft in three
 * of "show me emails from github" shipped ten filtered rows over `source.args === {}` — the
 * `argsJson` the drafter wrote did not parse, and the widget would refetch the whole mailbox
 * under a title naming a sender filter.
 */
export function unfilledArgs(args: Record<string, unknown>, required: string[]): string[] {
  return required.filter((name) => {
    const value = args[name];
    return value == null || (typeof value === 'string' && !value.trim());
  });
}

/**
 * The claim a widget's title makes that its source's arguments do not apply, or null. A widget
 * with no source claims nothing about data, and a connection draft is not claiming rows either:
 * its one row is the press that connects, so its title has nothing to be wrong about yet.
 */
export function unbackedClaim(w: Pick<Widget, 'title' | 'source'>): string | null {
  const source = w.source;
  if (!source) return null;
  for (const claim of CLAIMS) {
    if (!claim.pattern.test(w.title) || claim.backed(source)) continue;
    return `the title "${w.title}" names ${claim.says} that ${source.plugin}.${source.tool} is not called with: ${JSON.stringify(source.args)}`;
  }
  return null;
}
