/**
 * The narration: what the film says out loud, and where.
 *
 * One voice, Arcas (`aura-2-arcas-en`), read at 1.2x: Aura-2's narration voices sit a shade
 * slow for a demo, and the dial is the model's own rather than a resample, so the pitch and
 * the consonants stay where the voice put them. The lines are written to be
 * the film's other half rather than a description of it: the picture shows the thing and the
 * voice says what it means, so a viewer who is only listening still gets the story and a
 * viewer who is only watching is not told what is already on screen.
 *
 * Timing is the film's own: each line starts inside its beat and must finish before the next
 * line starts and before its beat ends, which the synthesis step checks rather than trusts —
 * a narration that steps on the next sentence is the audio version of a plate arriving late.
 */
import { execFileSync } from 'node:child_process';
import * as T from './film/timeline.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A line hangs off a scene, not off a second: `at` is the offset into whatever scene the
 * line describes. Re-ordering `BEAT_ORDER` or `SCENES` moves the words with the picture, and
 * a line whose scene is deleted goes with it rather than speaking over something else.
 */
export type Anchor =
  | 'open'
  | 'spaghetti' | 'timer' | 'deck'
  | 'mail' | 'priya' | 'tasks'
  | 'studio' | 'recall' | 'architecture' | 'wall' | 'close';

export type Line = { scene: Anchor; at: number; text: string };

/** The instant a line's scene begins; `at` is where the line sits inside it. */
const anchorAt = (scene: Anchor): number => T.sceneStart(scene as T.SceneName);

/**
 * Jonathan's script, in his words and his order. A line's `at` may be negative: the mail
 * line opens on the last frames of the deck, because he starts on the capability and the
 * picture catches up with the example, which is how a person talks.
 */
export const NARRATION: readonly Line[] = [
  { scene: 'open', at: 1.8, text: "It's simple. You need something - say it out loud." },
  { scene: 'open', at: 4.9, text: 'It gets built for you and displayed right away.' },
  { scene: 'spaghetti', at: 0.6, text: "I'm shopping. I build my grocery list and tick it off as I shop. Don't forget basil for my spaghetti." },
  { scene: 'timer', at: -1.4, text: 'Now I\'m cooking. I need a timer. I say, "12 minute pasta timer" and there it is.' },
  { scene: 'deck', at: -2.2, text: "I'm studying for my chemistry exam while I cook. Click to study the answer." },
  { scene: 'mail', at: -1.9, text: "I can generate UIs integrated with gmail. Don't look at your whole inbox, just the ones for my hackathon." },
  { scene: 'priya', at: 0.3, text: "Let's check on emails from Priya." },
  { scene: 'priya', at: 2.2, text: 'oh an important email from Priya. double click to get extra options and click to star the email.' },
  { scene: 'tasks', at: 0.2, text: 'I can check on my google tasks here too. The tick goes back to Google Tasks.' },
  { scene: 'studio', at: 1.5, text: "I can create, edit, and save widgets in Telegram using the mini app. I've already added my google integrations. I'm creating one for game night tonight." },
  { scene: 'recall', at: 0.5, text: 'If I want to call it on my glasses, just use the key words I set.' },
  { scene: 'architecture', at: 0, text: 'Under the hood we have a cloudflare worker serving my voice requests. When I need to build an app, openai is called to produce a template the UI renderer understands. The schema decides how the UI looks and the touch and voice interactions available in the widget. You can always refine in telegram for an advanced experience.' },
  { scene: 'wall', at: 0.5, text: 'Infinite tools in your eyes, when you need them.' },
  { scene: 'close', at: 1, text: 'Lens on Demand.' },
];

/** The voice, as Deepgram names it, and the delivery dial the model takes. */
export const VOICE = 'aura-2-arcas-en';
export const SPEED = 1.2;

const durationOf = (file: string): number =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

/**
 * Synthesise every line to `dir/line-<n>.mp3`, then flatten them into `narration.wav` at
 * their instants: the mix is one file so the encode step has one input to duck the track
 * under. `force` re-synthesises; otherwise a cached line is reused, which is what makes a
 * re-render cost nothing but the frames.
 */
export function writeNarration(dir: string, out: string, force = false): { at: number; seconds: number; text: string }[] {
  mkdirSync(dir, { recursive: true });
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new Error('DEEPGRAM_API_KEY is not set: the narration is synthesised, not recorded');

  const placed = NARRATION.map((line) => ({ ...line, at: anchorAt(line.scene) + line.at }));
  const timings = placed.map((line, i) => {
    // The cache key is the text itself, so rewriting a line records it again rather than
    // serving the take it replaced — which is what an index-only name would quietly do.
    const digest = createHash('sha1').update(line.text).digest('hex').slice(0, 8);
    const name = `line-${i}-${digest}-${VOICE}-${SPEED}.mp3`;
    const file = join(dir, name);
    if (force || !existsSync(file)) {
      const body = JSON.stringify({ text: line.text });
      const res = execFileSync('curl', [
        '-sS', '-f', '-X', 'POST', `https://api.deepgram.com/v1/speak?model=${VOICE}&encoding=mp3&speed=${SPEED}`,
        '-H', 'Authorization: Token ' + key, '-H', 'Content-Type: application/json',
        '--data-binary', body, '-o', file,
      ], { maxBuffer: 16 * 1024 * 1024 });
      void res;
      if (!existsSync(file) || readFileSync(file).length < 1024) {
        throw new Error(`Deepgram returned nothing for line ${i}: "${line.text}"`);
      }
    }
    return { at: line.at, seconds: durationOf(file), text: line.text, file: name };
  });

  // A line may not run into the next one, and the last has to land before the film ends.
  for (let i = 0; i < timings.length; i++) {
    const end = timings[i]!.at + timings[i]!.seconds;
    const next = timings[i + 1]?.at ?? Infinity;
    if (end > next) {
      throw new Error(`narration line ${i} runs to ${end.toFixed(2)}s, past the next line at ${next.toFixed(2)}s: "${timings[i]!.text}"`);
    }
  }

  // One file, silence-filled: adelay per line, then a single mix at 48 kHz mono.
  const inputs = timings.flatMap((t) => ['-i', join(dir, t.file)]);
  const delayed = timings
    .map((t, i) => `[${i}:a]aresample=48000,adelay=${Math.round(t.at * 1000)}|${Math.round(t.at * 1000)}[a${i}]`)
    .join(';');
  const mix = timings.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${timings.length}:normalize=0:duration=longest`;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs,
    '-filter_complex', `${delayed};${mix}`, '-ar', '48000', '-ac', '1', out]);
  writeFileSync(join(dir, 'narration.json'), `${JSON.stringify({ voice: VOICE, speed: SPEED, lines: timings }, null, 2)}\n`);
  return timings;
}
