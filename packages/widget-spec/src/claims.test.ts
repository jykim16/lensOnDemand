import { describe, expect, it } from 'vitest';
import { unbackedClaim, unfilledArgs } from './claims.js';

/**
 * The live probes of Nov 27, held to the rule that a title names only what the call applies:
 * "my tasks due this week" shipped nine unfiltered rows and "emails waiting on a reply" shipped
 * `in:anywhere -from:me`. Each case below is a heading the drafter could write, and the source
 * args that would have to sit under it for the heading to be true.
 */

const sourced = (title: string, plugin: string, tool: string, args: Record<string, unknown>) => ({ title, source: { plugin, tool, args } });

describe('a title that names a filter its source does not carry', () => {
  it('refuses a due claim over a task list read with no due filter', () => {
    const claim = unbackedClaim(sourced('my tasks due this week', 'tasks', 'list_tasks', { list: 'L1' }));
    expect(claim).toContain('due or date filter');
    expect(claim).toContain('{"list":"L1"}');
  });

  it('accepts the same title once the call carries the due window', () => {
    expect(unbackedClaim(sourced('my tasks due this week', 'tasks', 'list_tasks', { list: 'L1', dueWithinDays: 7 }))).toBeNull();
  });

  it('refuses a waiting-on-a-reply claim over mail that is merely "not from me"', () => {
    const claim = unbackedClaim(sourced('emails waiting on a reply', 'gmail', 'search', { query: 'in:anywhere -from:me', max: 10 }));
    expect(claim).toContain('waiting on a reply');
  });

  it('accepts the reply title when the query narrows to unread mail from others', () => {
    expect(unbackedClaim(sourced('emails waiting on a reply', 'gmail', 'search', { query: 'is:unread -from:me', max: 10 }))).toBeNull();
  });

  it('refuses "unread" over a query with no unread operator, and accepts it with one', () => {
    expect(unbackedClaim(sourced('unread mail', 'gmail', 'search', { query: 'in:inbox' }))).toContain('unread mail');
    expect(unbackedClaim(sourced('unread mail', 'gmail', 'search', { query: 'is:unread' }))).toBeNull();
    expect(unbackedClaim(sourced('unread mail', 'gmail', 'search', { query: 'label:unread' }))).toBeNull();
  });

  it('refuses a date claim over a query with no date operator, and accepts one with it', () => {
    expect(unbackedClaim(sourced('emails today', 'gmail', 'search', { query: 'from:github' }))).toContain('due or date filter');
    expect(unbackedClaim(sourced('emails today', 'gmail', 'search', { query: 'newer_than:1d' }))).toBeNull();
    expect(unbackedClaim(sourced('emails this week', 'gmail', 'search', { query: 'after:2026/11/21' }))).toBeNull();
  });

  it('leaves a claim-free title alone, and a widget with no source claims nothing', () => {
    // The path that was already right, kept as the regression it must stay: a sender filter is
    // in the query and the title names no date or reply narrowing.
    expect(unbackedClaim(sourced('emails from github', 'gmail', 'search', { query: 'from:github', max: 10 }))).toBeNull();
    expect(unbackedClaim(sourced('my tasks', 'tasks', 'list_tasks', { list: 'L1' }))).toBeNull();
    expect(unbackedClaim({ title: 'my tasks due this week' })).toBeNull();
  });

  it('holds a source with no way to express the filter to the claim', () => {
    expect(unbackedClaim(sourced('tasks due today', 'notes', 'list', { folder: 'x' }))).toContain('due or date filter');
  });
});

/**
 * The source is the fetch, and the tool's schema says which arguments it cannot be called
 * without. A required argument left empty is the same lie as an unbacked title: the rows on
 * glass came from a filter the refresh will not apply. c3f6ab3f shipped ten github rows over
 * `source.args === {}` once in three drafts, because a failed `argsJson` parse became `{}`.
 */
describe('a source that cannot be called with its own arguments', () => {
  it('names every required argument a source leaves out', () => {
    expect(unfilledArgs({}, ['query', 'max'])).toEqual(['query', 'max']);
    expect(unfilledArgs({ query: 'from:github' }, ['query', 'max'])).toEqual(['max']);
  });

  it('counts a blank string as absent, and a carried argument as filled', () => {
    expect(unfilledArgs({ query: '   ', max: 10 }, ['query', 'max'])).toEqual(['query']);
    expect(unfilledArgs({ query: 'from:github', max: 10 }, ['query', 'max'])).toEqual([]);
    expect(unfilledArgs({ list: 'L1' }, ['list'])).toEqual([]);
  });
});
