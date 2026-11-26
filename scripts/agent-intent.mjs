#!/usr/bin/env node
/**
 * The intent eval (§4.8) against the real drafter: what a sentence becomes.
 *
 *   OPENAI_API_KEY=… pnpm agent:intent
 *   EVAL_RUNS=5 OPENAI_API_KEY=… pnpm agent:intent   # more runs per phrasing, to see stability
 *
 * It runs `apps/backend/test/agent-intent.test.ts`, which calls `requestWidget` — the same
 * function the Worker's create endpoint calls — with a handful of phrasings a wearer would
 * actually say, and checks the widget each one produced against the shape the design language
 * says it becomes (widget-types.md §4.8). Run it before shipping a change to the guide in
 * `apps/backend/src/agent.ts`: the shipped build got "make math flashcards" as an eight-page
 * reader, and that is a prompt bug a unit test cannot catch.
 *
 * Every phrasing's outcome is printed as a table, pass or fail, so the report is readable even
 * when one row is wrong. The model is nondeterministic, so each phrasing runs EVAL_RUNS times
 * (default 3) and a phrasing that only sometimes lands fails with its count printed.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

if (!process.env.OPENAI_API_KEY) {
  console.error('agent:intent needs OPENAI_API_KEY in the environment. It spends real tokens.');
  process.exit(2);
}

const run = spawnSync(
  'npx',
  ['vitest', 'run', 'apps/backend/test/agent-intent.test.ts', '--reporter=verbose'],
  { cwd: root, stdio: 'inherit', env: { ...process.env, AGENT_EVAL: '1' } },
);

process.exit(run.status ?? 1);
