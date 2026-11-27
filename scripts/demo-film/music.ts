/**
 * The film's track, generated: no samples, no downloads, nothing from anywhere but this
 * file. 116 BPM at 48 kHz, four-on-the-floor kick with a closed hat on the off-eighths, an
 * arpeggio in E minor through four chords, a bass that follows the kick, one filter sweep
 * that opens into the architecture beat, a resolve at 1:55 and three quiet seconds after it.
 *
 *   pnpm demo:film --music
 *
 * The mix is written to 16-bit PCM, then measured with ffmpeg's ebur128 and re-gained until
 * it sits at -18 LUFS integrated with a true peak at or under -1 dBFS: the film's dial is
 * the picture's, not the track's, so the numbers matter more than the level.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DURATION, MUSIC_START, RESOLVE_AT, SWEEP_AT } from './film/timeline.js';

const SR = 48_000;
const BPM = 116;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const TARGET_LUFS = -18;
const TARGET_PEAK = -1;

type Bus = { left: Float32Array; right: Float32Array; length: number };

const makeBus = (): Bus => ({
  left: new Float32Array(Math.ceil(DURATION * SR)),
  right: new Float32Array(Math.ceil(DURATION * SR)),
  length: Math.ceil(DURATION * SR),
});

const midi = (note: number) => 440 * Math.pow(2, (note - 69) / 12);
/* E minor, four chords a bar each, twice over: i, VI, III, VII. */
const CHORDS = [
  { name: 'Em', root: 40, tones: [52, 55, 59, 64] },
  { name: 'C', root: 36, tones: [48, 52, 55, 60] },
  { name: 'G', root: 43, tones: [55, 59, 62, 67] },
  { name: 'D', root: 38, tones: [50, 54, 57, 62] },
];

const chordAt = (beat: number) => CHORDS[Math.floor(beat / 4) % CHORDS.length]!;

/** Deterministic noise: a rebuild must produce the same hats as the last build. */
let seed = 0x9e3779b9;
const rand = (): number => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >> 17;
  seed ^= seed << 5; seed >>>= 0;
  return (seed / 0xffffffff) * 2 - 1;
};

function add(buf: Bus, index: number, value: number, pan = 0): void {
  if (index < 0 || index >= buf.length) return;
  const left = Math.sqrt(0.5 * (1 - pan));
  const right = Math.sqrt(0.5 * (1 + pan));
  buf.left[index]! += value * left;
  buf.right[index]! += value * right;
}

function kick(buf: Bus, at: number, gain = 0.9): void {
  const start = Math.floor(at * SR);
  const len = Math.floor(0.34 * SR);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const sweep = 46 + 110 * Math.exp(-t * 28);
    const env = Math.exp(-t * 9) * (1 - Math.exp(-t * 900));
    const click = Math.exp(-t * 320) * 0.18;
    add(buf, start + i, Math.sin(2 * Math.PI * sweep * t) * env * gain + click * rand() * 0.4);
  }
}

function hat(buf: Bus, at: number, gain = 0.16, pan = 0.18): void {
  const start = Math.floor(at * SR);
  const len = Math.floor(0.055 * SR);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.exp(-t * 90);
    const noise = rand();
    const high = noise - last * 0.92;
    last = noise;
    add(buf, start + i, high * env * gain, pan);
  }
}

function bass(buf: Bus, at: number, note: number, dur: number, gain = 0.3): void {
  const start = Math.floor(at * SR);
  const len = Math.floor(dur * SR);
  const f = midi(note);
  let low = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.min(1, t * 90) * Math.exp(-t * 2.2);
    const raw = Math.sin(2 * Math.PI * f * t) + 0.28 * Math.sin(4 * Math.PI * f * t);
    low += (raw - low) * 0.22;
    add(buf, start + i, low * env * gain);
  }
}

function pluck(buf: Bus, at: number, note: number, gain = 0.16, pan = 0): void {
  const start = Math.floor(at * SR);
  const len = Math.floor(0.42 * SR);
  const f = midi(note);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.min(1, t * 260) * Math.exp(-t * 9.5);
    const value = Math.sin(2 * Math.PI * f * t) * 0.7
      + Math.sin(2 * Math.PI * f * 2 * t) * 0.18
      + Math.sin(2 * Math.PI * f * 3 * t) * 0.06;
    add(buf, start + i, value * env * gain, pan);
  }
}

function pad(buf: Bus, at: number, notes: number[], dur: number, gain = 0.05): void {
  const start = Math.floor(at * SR);
  const len = Math.floor(dur * SR);
  for (const note of notes) {
    const f = midi(note);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const env = Math.min(1, t * 1.6) * Math.min(1, (len / SR - t) * 1.2);
      const value = Math.sin(2 * Math.PI * f * t) * 0.6 + Math.sin(2 * Math.PI * f * 1.003 * t) * 0.4;
      add(buf, start + i, value * env * gain, (note % 2 ? 0.3 : -0.3));
    }
  }
}

/** A one-pole lowpass whose cutoff moves, applied to the whole mix for the sweep. */
function sweep(buf: Bus, from: number, to: number): void {
  const startIndex = Math.floor((from - 1.2) * SR);
  const endIndex = Math.floor((to + 0.6) * SR);
  let lowL = 0;
  let lowR = 0;
  for (let i = startIndex; i < endIndex && i < buf.length; i++) {
    const t = i / SR;
    // The opening: 700 Hz a fifth of the way in, 13 kHz as the beat lands.
    const progress = Math.min(1, Math.max(0, (t - from) / (to - from)));
    const cutoff = 700 * Math.pow(13_000 / 700, Math.pow(progress, 1.5));
    const a = 1 - Math.exp((-2 * Math.PI * cutoff) / SR);
    lowL += (buf.left[i]! - lowL) * a;
    lowR += (buf.right[i]! - lowR) * a;
    const wet = Math.min(1, Math.max(0, (t - (from - 1.2)) / 0.8)) * Math.min(1, Math.max(0, (to + 0.6 - t) / 0.8));
    buf.left[i] = buf.left[i]! * (1 - wet) + lowL * wet;
    buf.right[i] = buf.right[i]! * (1 - wet) + lowR * wet;
  }
}

/** A short ping-pong delay on the arpeggio: width without a competing melody. */
function delay(input: Bus, seconds: number, feedback: number, mix: number): Bus {
  const out = makeBus();
  const d = Math.floor(seconds * SR);
  for (let i = 0; i < input.length; i++) {
    const past = i - d;
    const wetL = past >= 0 ? out.left[past]! : 0;
    const wetR = past >= 0 ? out.right[past]! : 0;
    out.left[i] = input.left[i]! * (1 - mix) + wetR * feedback;
    out.right[i] = input.right[i]! * (1 - mix) + wetL * feedback;
  }
  return out;
}

function sum(into: Bus, add: Bus, gain = 1): void {
  for (let i = 0; i < into.length; i++) {
    into.left[i]! += add.left[i]! * gain;
    into.right[i]! += add.right[i]! * gain;
  }
}

/** The arrangement, in beats from the first kick. */
function arrange(): Bus {
  const drums = makeBus();
  const low = makeBus();
  const arp = makeBus();
  const air = makeBus();

  const beatTime = (n: number) => MUSIC_START + n * BEAT;
  const architecture = SWEEP_AT;
  const breadth = 94;
  const outro = 106;

  const totalBeats = Math.floor((DURATION - MUSIC_START) / BEAT);
  for (let b = 0; b < totalBeats; b++) {
    const t = beatTime(b);
    if (t >= RESOLVE_AT) break;
    const chord = chordAt(b);

    // Kick: four on the floor, thinning out at the close.
    const quiet = t > outro + 4;
    if (!quiet || b % 2 === 0) kick(drums, t, quiet ? 0.5 : 0.9);
    // Hats on the off-eighths, the only thing that keeps the bar breathing.
    hat(drums, t + BEAT / 2, 0.16);
    if (b % 4 === 3) hat(drums, t + BEAT / 4, 0.08, -0.3);

    // Bass on every kick, the root of the bar's chord.
    if (b >= 4) bass(low, t, chord.root, BEAT * 0.9, 0.3);

    // The arpeggio: four sixteenths a beat, chord tones, up and back.
    const arpOn = b >= 8 && !(t >= architecture && t < architecture + 8 * BEAT);
    if (arpOn) {
      const tones = chord.tones;
      const pattern = [0, 2, 1, 3];
      for (let step = 0; step < 4; step++) {
        const note = tones[pattern[step]! % tones.length]! + (step === 2 ? 12 : 0);
        pluck(arp, t + (step * BEAT) / 4, note + 12, 0.13, step % 2 ? 0.25 : -0.25);
      }
    }

    // A pad for the second half of the film, low enough to sit under the type.
    if (b >= 24 && b % 4 === 0) pad(air, t, chord.tones.map((n) => n - 12), BAR, 0.035);
  }

  // The resolve: an E minor chord at 1:55, and the drums simply stop.
  const resolve = RESOLVE_AT;
  pad(air, resolve, [40, 52, 55, 59, 64], 3.4, 0.07);
  pluck(air, resolve, 76, 0.1, -0.2);
  pluck(air, resolve + 0.28, 83, 0.07, 0.2);
  kick(drums, resolve, 0.42);

  const mixed = makeBus();
  sum(mixed, drums, 0.85);
  sum(mixed, low, 0.9);
  sum(mixed, delay(arp, BEAT * 0.75, 0.28, 0.55), 0.9);
  sum(mixed, air, 1);
  sweep(mixed, SWEEP_AT - 3.5, SWEEP_AT);

  // Cut the picture's last three seconds to almost nothing: the resolve holds, then air.
  const tail = Math.floor((RESOLVE_AT + 3.2) * SR);
  for (let i = tail; i < mixed.length; i++) {
    const fade = Math.max(0, 1 - (i - tail) / (0.8 * SR));
    mixed.left[i]! *= fade;
    mixed.right[i]! *= fade;
  }
  return mixed;
}

function writeWav(bus: Bus, file: string, gain = 1): void {
  const data = Buffer.alloc(bus.length * 4);
  for (let i = 0; i < bus.length; i++) {
    const l = Math.max(-1, Math.min(1, bus.left[i]! * gain));
    const r = Math.max(-1, Math.min(1, bus.right[i]! * gain));
    data.writeInt16LE(Math.round(l * 32767), i * 4);
    data.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}

/** Integrated loudness and true peak, as ffmpeg measures them. */
function measure(file: string): { lufs: number; peak: number } {
  const out = execFileSync('sh', [
    '-c', `ffmpeg -hide_banner -nostats -i '${file}' -af ebur128=peak=true -f null - 2>&1 | tail -14`,
  ]).toString();
  const integrated = [...out.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].pop();
  const peak = [...out.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].pop();
  if (!integrated || !peak) throw new Error('could not measure loudness');
  return { lufs: Number(integrated[1]), peak: Number(peak[1]) };
}

export function writeMusic(file: string): void {
  const mix = arrange();
  const scratch = mkdtempSync(join(tmpdir(), 'lod-music-'));
  const temp = join(scratch, 'mix.wav');

  const peakOf = (bus: Bus) => {
    let peak = 0;
    for (let i = 0; i < bus.length; i++) peak = Math.max(peak, Math.abs(bus.left[i]!), Math.abs(bus.right[i]!));
    return peak;
  };
  const ceiling = Math.pow(10, TARGET_PEAK / 20);

  // The loudest this mix can be without touching the peak ceiling, and what that measures.
  const masterGain = ceiling / peakOf(mix);
  writeWav(mix, temp, masterGain);
  const headroom = measure(temp);
  const liftDb = TARGET_LUFS - headroom.lufs;

  let gain = masterGain;
  if (liftDb <= 0) {
    // Quieter than the target once the peak is at the ceiling: attenuate, exactly.
    gain = masterGain * Math.pow(10, liftDb / 20);
  } else {
    // Louder than the target: lift, then let a soft limiter hold the peak.
    const lifted = masterGain * Math.pow(10, liftDb / 20);
    const shaped = makeBus();
    for (let i = 0; i < mix.length; i++) {
      const soft = (v: number) => (Math.abs(v) <= 0.6 ? v : Math.sign(v) * (0.6 + 0.4 * Math.tanh((Math.abs(v) - 0.6) / 0.4)));
      shaped.left[i] = soft(mix.left[i]! * lifted);
      shaped.right[i] = soft(mix.right[i]! * lifted);
    }
    writeWav(shaped, temp, ceiling / Math.max(peakOf(shaped), 1e-9));
    const limited = measure(temp);
    const residual = Math.pow(10, (TARGET_LUFS - limited.lufs) / 20);
    const finalGain = (ceiling / peakOf(shaped)) * Math.min(residual, 1);
    const final = makeBus();
    for (let i = 0; i < shaped.length; i++) {
      final.left[i] = shaped.left[i]! * finalGain;
      final.right[i] = shaped.right[i]! * finalGain;
    }
    writeWav(final, file);
    report(file);
    return;
  }

  writeWav(mix, file, gain);
  report(file);
}

function report(file: string): void {
  const verified = measure(file);
  console.log(`  ${file}: ${verified.lufs.toFixed(1)} LUFS integrated, true peak ${verified.peak.toFixed(1)} dBFS`);
}
