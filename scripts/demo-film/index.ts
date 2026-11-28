/**
 * The demo film's build: capture, bundle, render, score, encode, contact sheet.
 *
 *   pnpm demo:film                 # everything below, in order
 *   pnpm demo:film --frames        # just the picture (reuses today's captures)
 *   pnpm demo:film --capture       # just the captures: drafter, studio, home library
 *   pnpm demo:film --sheet         # just the poster and the keyframe sheet
 *
 * The captures need a local Worker (`pnpm --filter @lod/backend dev`); the drafter and the
 * studio are the real ones, and the film draws what they returned. PNG frames land in
 * `renders/<code>/frames/` (a source input, never committed); the deliverable is
 * `lens-demo.mp4`, `poster.png` and `keyframes.png` beside them.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import * as T from './film/timeline.js';
import { goto, launchBrowser } from './chrome.js';
import { captureDrafter, readDrafter } from './capture-drafter.js';
import { captureStudio } from './capture-studio.js';
import { writeMusic } from './music.js';
import { writeNarration } from './voice.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const threadCode = process.env.FILM_CODE ?? 'JON-129';
const outDir = process.env.FILM_OUT ?? join(here, '..', '..', 'renders', threadCode);
const framesDir = join(outDir, 'frames');
const buildDir = join(here, '.build');
const capturesDir = join(here, 'captures');
const chromeBin = process.env.CHROME_BIN;

const args = process.argv.slice(2);
const only = (flag: string) => args.includes(flag);

const TOTAL_FRAMES = Math.round(T.DURATION * T.FPS);

function esbuild(args: string[]): void {
  const binary = join(repo, 'node_modules', '.bin', 'esbuild');
  execFileSync(binary, args, { stdio: 'inherit' });
}

/** Bundle the film's page script: the product's renderer, the captures, and the scenes. */
function bundle(): void {
  mkdirSync(buildDir, { recursive: true });
  esbuild([
    join(here, 'film', 'film.ts'),
    '--bundle', '--format=esm', '--target=chrome120', '--platform=browser',
    '--loader:.json=json', `--outfile=${join(buildDir, 'film.js')}`, '--log-level=warning',
  ]);
  console.log(`  bundled ${(statSync(join(buildDir, 'film.js')).size / 1024).toFixed(0)} kB`);
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json',
};

/** The page, its bundle, the studio captures and the brand mark — the whole film's inputs. */
async function serve(): Promise<{ url: string; close(): void }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    const file = path === '/' ? join(here, 'film', 'page.html')
      : path === '/film.js' ? join(buildDir, 'film.js')
        : path.startsWith('/captures/') ? join(capturesDir, path.slice('/captures/'.length))
          : path.startsWith('/repo/') ? join(repo, path.slice('/repo/'.length))
            : null;
    if (!file) { res.writeHead(404).end('not found'); return; }
    try {
      const body = readFileSync(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

/** The capture manifest: the studio's frames in order, and the wall's fifteen tiles. */
function writeManifest(): void {
  const studioDir = join(capturesDir, 'studio');
  const names = readdirSync(studioDir).filter((name) => name.endsWith('.png')).sort();
  const numbered = (prefix: string) => names.filter((name) => new RegExp(`^${prefix}-\\d+\\.png$`).test(name));
  const { TILES } = awaitWall();
  writeFileSync(join(capturesDir, 'manifest.json'), `${JSON.stringify({
    sentenceFrames: numbered('sentence'),
    refineFrames: numbered('refine'),
    create: 'create-empty.png',
    draft: 'draft.png',
    draftScrolled: 'draft-scrolled.png',
    refined: 'refined.png',
    library: 'library.png',
    tiles: TILES.map((tile: any) => ({
      id: tile.id, says: tile.says, provenance: tile.provenance,
      widget: tile.widget, home: tile.home, selected: tile.selected, sidebar: tile.sidebar,
    })),
  }, null, 2)}\n`);
  console.log(`  manifest: ${numbered('sentence').length} typed frames, ${TILES.length} tiles`);
}

/** The wall's tiles, read from the product's own fixture module. */
function awaitWall(): { TILES: any[] } {
  const script = `
    import { TILES } from ${JSON.stringify(join(repo, 'apps/backend/src/site/wall-fixtures.ts').replace(/\.ts$/, '.js'))};
    process.stdout.write(JSON.stringify({ TILES }));
  `;
  const tmp = join(buildDir, 'tiles.ts');
  writeFileSync(tmp, script);
  const out = execFileSync(join(repo, 'node_modules', '.bin', 'tsx'), [tmp], { cwd: repo });
  return JSON.parse(out.toString());
}

async function renderFrames(): Promise<void> {
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const server = await serve();
  const browser = await launchBrowser();
  try {
    await browser.viewport(1920, 1080, 2);
    await goto(browser, server.url, 'window.ready === true');
    const problems = await browser.eval<string[]>('window.verify()');
    if (problems.length) throw new Error(`the film's own layout check failed:\n${problems.join('\n')}`);
    const started = Date.now();
    for (let frame = 0; frame < TOTAL_FRAMES; frame++) {
      await browser.eval(`window.renderFrame(${(frame / T.FPS).toFixed(6)})`);
      const png = await browser.screenshot();
      writeFileSync(join(framesDir, `${String(frame).padStart(5, '0')}.png`), png);
      if (frame % 300 === 0) {
        const rate = (Date.now() - started) / (frame + 1);
        console.log(`  frame ${frame}/${TOTAL_FRAMES} (${rate.toFixed(0)} ms each)`);
      }
    }
    console.log(`  ${TOTAL_FRAMES} frames in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    checkEmptyFrames();
    checkPlateEntrances();
    checkPlateMotion();
  } finally {
    await browser.close();
    server.close();
  }
}

/**
 * The Captain's bar, measured rather than eyeballed: no frame after 0:03 may be empty.
 * ffmpeg's signalstats gives each frame's brightest luma; anything under 60 after the open
 * means a hole at a cut, which is what the first cut did for sixteen frames.
 */
function checkEmptyFrames(): void {
  const out = execFileSync('sh', ['-c',
    `ffmpeg -hide_banner -loglevel error -framerate 30 -i '${join(framesDir, '%05d.png')}' `
    + `-vf "signalstats,metadata=print:key=lavfi.signalstats.YMAX:file=-" -f null - 2>/dev/null`,
  ], { maxBuffer: 64 * 1024 * 1024 }).toString();
  const peaks = [...out.matchAll(/lavfi\.signalstats\.YMAX=([\d.]+)/g)].map((m) => Number(m[1]));
  const holes = peaks
    .map((peak, frame) => ({ frame, peak }))
    .filter(({ frame, peak }) => frame / T.FPS >= 3 && peak < 60);
  if (!peaks.length) throw new Error('the luminance check read no frames');
  if (holes.length) {
    const list = holes.slice(0, 12).map(({ frame, peak }) => `${(frame / T.FPS).toFixed(2)}s (YMAX ${peak})`).join(', ');
    throw new Error(`${holes.length} empty frames after 0:03: ${list}`);
  }
  const dimmest = peaks.reduce((low, peak, frame) => (frame / T.FPS >= 3 && peak < low.peak ? { frame, peak } : low), { frame: 0, peak: 999 });
  console.log(`  no empty frames after 0:03; dimmest is ${(dimmest.frame / T.FPS).toFixed(2)}s at YMAX ${dimmest.peak}`);
}

/**
 * The entrance check, in the same family as `checkEmptyFrames`: a plate may not sit with
 * its title and nothing under it. The body is drawn in the firmware's dim green and the
 * title in the bright one, so a fade makes the title readable while the rows are still
 * under the ink floor — a titled, empty list reads as "no results", not as an entrance.
 *
 * Measured per frame from the frames themselves: the mean luma of a plate's title band and
 * of its body band, at both plate positions the film uses. Six frames is the allowance;
 * anything longer fails the build.
 */
function checkPlateEntrances(): void {
  const bands = (crop: string): number[] => {
    const out = execFileSync('sh', ['-c',
      `ffmpeg -hide_banner -loglevel error -framerate 30 -i '${join(framesDir, '%05d.png')}' `
      + `-vf "crop=${crop},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-" -f null - 2>/dev/null`,
    ], { maxBuffer: 64 * 1024 * 1024 }).toString();
    return [...out.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
  };
  // Device pixels: the plate is 576x288 of glass at 2x CSS and 2x device, so 2304x1152.
  const PLATES = [{ x: 768, y: 600 }, { x: 768, y: 576 }];
  let worst = { run: 0, at: 0 };
  for (const plate of PLATES) {
    const title = bands(`2304:144:${plate.x}:${plate.y}`);
    const body = bands(`2304:864:${plate.x}:${plate.y + 144}`);
    let run = 0;
    for (let frame = 0; frame < title.length; frame++) {
      const titled = (title[frame] ?? 0) > 0.05;
      const empty = (body[frame] ?? 0) < 0.02;
      run = titled && empty ? run + 1 : 0;
      if (run > worst.run) worst = { run, at: frame };
    }
  }
  if (worst.run > 6) {
    throw new Error(`a plate shows its title alone for ${worst.run} frames, ending at ${(worst.at / T.FPS).toFixed(2)}s (allowance 6)`);
  }
  console.log(`  no plate shows a title without its body: longest title-only run ${worst.run} frame${worst.run === 1 ? '' : 's'}`);
}

/**
 * The motion check: a lens plate is a widget being used, not a screenshot of one. A plate
 * that holds still for most of a second reads as a picture pasted into the film, which is
 * exactly what a viewer sees when the product on screen is not moving — so the film is not
 * allowed to do it. Measured from the frames: the mean absolute difference between each
 * frame and the one before, over the plate's own rectangle, through the two beats that are
 * the lens doing its job. 60 frames is the allowance — two seconds, which is more than a
 * 1 Hz countdown's own stillness and more than the pause before a press, and less than
 * anything a viewer would call a photograph — and a longer hold fails the build.
 */
function checkPlateMotion(): void {
  const ALLOWANCE = 60;
  const windows: { from: number; to: number; at: { x: number; y: number } }[] = [
    { from: 7.5, to: 27.2, at: { x: 768, y: 600 } },
    { from: 27.6, to: 44.8, at: { x: 768, y: 600 } },
    { from: 60.0, to: 66.3, at: { x: 768, y: 600 } },
  ];
  let worst = { run: 0, at: 0 };
  for (const window of windows) {
    const out = execFileSync('sh', ['-c',
      `ffmpeg -hide_banner -loglevel error -framerate 30 -start_number ${Math.round(window.from * T.FPS)} `
      + `-i '${join(framesDir, '%05d.png')}' -frames:v ${Math.round((window.to - window.from) * T.FPS)} `
      + `-vf "crop=2304:1152:${window.at.x}:${window.at.y},format=gray,tblend=all_mode=difference,`
      + `signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-" -f null - 2>/dev/null`,
    ], { maxBuffer: 64 * 1024 * 1024 }).toString();
    const diffs = [...out.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    let run = 0;
    for (let i = 0; i < diffs.length; i++) {
      run = (diffs[i] ?? 0) < 0.02 ? run + 1 : 0;
      const at = window.from + i / T.FPS;
      if (run > worst.run) worst = { run, at };
    }
  }
  if (worst.run > ALLOWANCE) {
    throw new Error(`a lens plate holds still for ${worst.run} frames, ending at ${worst.at.toFixed(2)}s (allowance ${ALLOWANCE})`);
  }
  console.log(`  every lens plate moves: longest hold ${worst.run} frames (${(worst.run / T.FPS).toFixed(2)}s), ending at ${worst.at.toFixed(2)}s`);
}

function ffmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
}

/** Encode 3840x2160 captures down to 1080p30 with the track. */
/**
 * The bed and the voice, one track: the music sits under the narration and ducks beneath it,
 * so Cliff is never competing with a pad in the same octave. The bed is eased down before
 * the sidechain and the sum is normalised to a web playout level rather than the music's
 * own, which is what an unaccompanied track was measured at.
 */
function mixedTrack(music: string, voice: string): string {
  const out = join(buildDir, 'mix.wav');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', music, '-i', voice,
    '-filter_complex',
    // The voice track is padded to the film's own length before it is split: the sidechain
    // ends when its key ends, so an unpadded narration would cut the bed — and with it the
    // picture, since the encode is bounded by `-shortest` — at the last spoken word.
    // The voice arrives about 7 dB under the bed out of Deepgram, so the gains are stated
    // rather than left to the ducking: the bed sits 6 dB down and the voice 9 dB up, which
    // puts speech roughly 17 dB over the music at the moment a line is spoken.
    `[0:a]volume=0.5[bed];[1:a]volume=2.8,asplit=2[vo][key];`
    + `[vo]apad=whole_dur=${T.DURATION},atrim=0:${T.DURATION}[vop];`
    + `[key]apad=whole_dur=${T.DURATION},atrim=0:${T.DURATION}[keyp];`
    + '[bed][keyp]sidechaincompress=threshold=0.05:ratio=8:attack=15:release=420[ducked];'
    + '[ducked][vop]amix=inputs=2:duration=longest:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[out]',
    '-map', '[out]', '-ar', '48000', '-ac', '2', out]);
  return out;
}

function encode(): void {
  const music = join(buildDir, 'music.wav');
  if (!existsSync(music)) throw new Error('no track: run the music step');
  const narration = join(buildDir, 'narration.wav');
  const wav = existsSync(narration) ? mixedTrack(music, narration) : music;
  const mp4 = join(outDir, 'lens-demo.mp4');
  ffmpeg([
    '-framerate', String(T.FPS), '-i', join(framesDir, '%05d.png'),
    '-i', wav,
    '-vf', 'scale=1920:1080:flags=lanczos',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-profile:v', 'high', '-level', '4.1', '-g', String(T.FPS * 2), '-movflags', '+faststart',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', String(T.DURATION),
    '-shortest', mp4,
  ]);
  console.log(`  wrote ${mp4}`);
}

/** The still and the contact sheet: the film read at a glance, one frame every five seconds. */
function sheet(): void {
  // The poster is the frame at 0:04 at the film's own size: a still you can drop on a page.
  ffmpeg([
    '-i', join(framesDir, String(Math.round(4 * T.FPS)).padStart(5, '0') + '.png'),
    '-vf', 'scale=1920:1080:flags=lanczos', '-frames:v', '1', join(outDir, 'poster.png'),
  ]);
  const every = 5 * T.FPS;
  const count = Math.floor(T.DURATION / 5);
  ffmpeg([
    '-framerate', String(T.FPS), '-i', join(framesDir, '%05d.png'),
    '-vf', `select='not(mod(n\\,${every}))',scale=480:270:flags=lanczos,tile=4x${Math.ceil(count / 4)}:margin=12:padding=8:color=0x000000`,
    '-frames:v', '1', '-vsync', '0', join(outDir, 'keyframes.png'),
  ]);
  console.log(`  wrote ${join(outDir, 'poster.png')} and ${join(outDir, 'keyframes.png')}`);
}

function probe(): void {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,pix_fmt,sample_rate,channels,bit_rate',
    '-show_entries', 'format=duration', '-of', 'json', join(outDir, 'lens-demo.mp4'),
  ]).toString();
  console.log(out);
}

/** A few named instants to `.build/probe-*.png`, for checking one scene without a render. */
async function probeFrames(): Promise<void> {
  const at = (args.find((a) => a.startsWith('--at=')) ?? '').slice('--at='.length).split(',').filter(Boolean).map(Number);
  bundle();
  const server = await serve();
  const browser = await launchBrowser();
  try {
    await browser.viewport(1920, 1080, 2);
    await goto(browser, server.url, 'window.ready === true');
    const problems = await browser.eval<string[]>('window.verify()');
    console.log(problems.length ? problems.join('\n') : '  layout check: clean');
    for (const t of at) {
      await browser.eval(`window.renderFrame(${t})`);
      const geometry = await browser.eval<string>(`JSON.stringify([...document.querySelectorAll('.scene')].filter((s) => s.style.display !== 'none').map((s) => ({
        scene: s.className,
        plates: [...s.querySelectorAll('.plate')].map((p) => ({ box: [Math.round(p.offsetLeft), Math.round(p.offsetTop), Math.round(p.offsetWidth), Math.round(p.offsetHeight)], canvas: [...p.querySelectorAll('canvas')].map((c) => [c.width, c.height, c.style.width]) })),
        text: [...s.querySelectorAll('.said, .open-line, .node-title, .deck-caption')].map((x) => ({ t: x.textContent.slice(0, 30), box: [Math.round(x.offsetLeft), Math.round(x.offsetTop), Math.round(x.offsetWidth), Math.round(x.offsetHeight)] })),
      })))`);
      console.log(`  ${t}s: ${geometry}`);
      const png = await browser.screenshot();
      writeFileSync(join(buildDir, `probe-${t}.png`), png);
      console.log(`  wrote .build/probe-${t}.png`);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  if (args.some((a) => a.startsWith('--at='))) { await probeFrames(); return; }
  if (args.includes('--voice')) {
    const lines = writeNarration(join(buildDir, 'voice'), join(buildDir, 'narration.wav'), args.includes('--force'));
    for (const line of lines) console.log(`  ${line.at.toFixed(1)}s  ${line.seconds.toFixed(2)}s  ${line.text}`);
    console.log(`  ${lines.length} lines, ${lines.reduce((sum, l) => sum + l.seconds, 0).toFixed(1)}s of speech`);
    return;
  }
  const clean = args.filter((a) => !a.startsWith('--at='));
  if (!clean.length) {
    console.log('capture:');
    await captureDrafter();
    await captureStudio();
    writeManifest();
  }
  if (only('--capture')) {
    await captureDrafter();
    await captureStudio();
    writeManifest();
    return;
  }
  if (only('--studio')) {
    await captureStudio();
    writeManifest();
    return;
  }
  if (only('--script')) {
    bundle();
    const server = await serve();
    const browser = await launchBrowser();
    try {
      await browser.viewport(1920, 1080, 1);
      await goto(browser, server.url, 'window.ready === true');
      const entries = await browser.eval<{ at: number; where: string; text: string }[]>('window.script()');
      const lines = entries.map((entry) => {
        const at = entry.at;
        const stamp = `${String(Math.floor(at / 60)).padStart(1, '0')}:${(at % 60).toFixed(2).padStart(5, '0')}`;
        return `${stamp}  ${entry.where.padEnd(16)} ${entry.text.split('\n').join('\n              ')}`;
      });
      writeFileSync(join(buildDir, 'script.txt'), `${lines.join('\n')}\n`);
      console.log(lines.join('\n'));
    } finally {
      await browser.close();
      server.close();
    }
    return;
  }
  if (only('--check')) {
    checkEmptyFrames();
    checkPlateEntrances();
    checkPlateMotion();
    return;
  }
  if (only('--encode')) {
    encode();
    sheet();
    probe();
    return;
  }
  if (only('--manifest')) {
    writeManifest();
    return;
  }
  if (only('--sheet')) {
    sheet();
    return;
  }
  console.log('bundle:');
  readDrafter();
  bundle();
  console.log('frames:');
  await renderFrames();
  if (!only('--frames')) {
    console.log('track:');
    writeMusic(join(buildDir, 'music.wav'));
  }
  if (!only('--frames')) {
    console.log('voice:');
    writeNarration(join(buildDir, 'voice'), join(buildDir, 'narration.wav'));
  }
  if (existsSync(join(buildDir, 'music.wav'))) {
    console.log('encode:');
    encode();
    console.log('sheet:');
    sheet();
    probe();
  }
  console.log(`done: ${outDir}`);
  await sleep(1);
}

await main();
