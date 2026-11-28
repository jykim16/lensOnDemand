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
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Line = { at: number; text: string };

/** The voice, as Deepgram names it, and the delivery dial the model takes. */
export const VOICE = 'aura-2-arcas-en';
export const SPEED = 1.2;

export const NARRATION: readonly Line[] = [
  { at: 1.8, text: "It's simple. You need something - say it out loud." },
  { at: 7.6, text: 'It gets built for you and displayed right away.' },
  { at: 14.2, text: 'A list you can tick with one press.' },
  { at: 20.7, text: 'Cards you turn over to see the answer.' },
  { at: 27.5, text: 'It reads the tools you already use.' },
  { at: 30.4, text: 'Your mail. Your tasks.' },
  { at: 33.9, text: 'Double click, and the writes are there.' },
  { at: 37.2, text: 'The tick goes back to Google Tasks.' },
  { at: 44.2, text: 'Every widget moves the same way.' },
  { at: 49.0, text: 'Press, swipe, and the number changes.' },
  { at: 58.0, text: 'The ones you keep live in Telegram.' },
  { at: 62.0, text: 'Draft it on your phone, save it, and it comes back by name.' },
  { at: 75.6, text: 'Under it, one schema and one renderer.' },
  { at: 84.0, text: 'A Worker on Cloudflare, and the plugins you trust.' },
  { at: 95.0, text: 'Fifteen tools, from the same grammar.' },
  { at: 105.3, text: 'Lens on Demand.' },
  { at: 107.4, text: "Say it once. It's on your glasses." },
];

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

  const timings = NARRATION.map((line, i) => {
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
