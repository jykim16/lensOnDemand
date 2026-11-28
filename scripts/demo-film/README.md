# The demo film

`pnpm demo:film` builds `lens-demo.mp4` (118 s, 1920×1080, 30 fps, H.264 + AAC), its
poster (the frame at 0:04) and a keyframe sheet (one frame every five seconds) out of the
product's own output. The video is a build artifact: every frame is drawn by
`renderPage()`/`homePage()` or is a screenshot of the studio running, and every frame is a
pure function of its timestamp, so the same command rebuilds the same film.

```
pnpm --filter @lod/backend dev     # the captures talk to a local Worker
pnpm demo:film                    # capture, bundle, render, score, encode, sheet
pnpm demo:film --capture          # just the captures (spends tokens: drafter + studio)
pnpm demo:film --studio           # just the studio screenshots and the home read
pnpm demo:film --frames           # just the picture (reuses today's captures)
pnpm demo:film --sheet            # just the poster and the contact sheet
pnpm demo:film --at=38,72,99      # a few instants to .build/, plus the layout check
```

`FILM_OUT` sets the output directory and `FILM_CODE` the folder name (the thread code).
Frames land in `<out>/frames/` — a source input, never committed.

## What the pictures are

| beat | source |
| --- | --- |
| three sentences | `captures/drafter.json`: one real `/studio/api/draft` per sentence, drawn by `renderPage()` |
| the language | the same pages, plus the deck's `peek` state (`{ sidebar: true }`) |
| the studio | `captures/studio/*.png`: screenshots of the studio at 390 px, `initData` signed with the bot token and `telegram-web-app.js` stubbed (the CREW recipe) |
| the home library | `captures/home.json`: `GET /api/lens/home` after the studio's Save, drawn by `homePage()` |
| the architecture | the film's own hairlines and type, one box per claim |
| the integration | `fixtures/integration.ts`: invented content in the shapes `gmail.search` and `tasks.list_tasks` return — ten rows for `from:github`, a nine-row task list whose press ticks, four rows from one sender |
| the wall | the fifteen tiles from `apps/backend/src/site/wall-fixtures.ts`, `renderPage()` again |

The captures are checked in beside the generator for the same reason
`wall-fixtures.ts` is: a rebuild should not need the network to be the same film. Re-run
the capture when the drafter or the studio changes — the JSON's `capturedAt` and `commit`
say which build drew it.

The integration beat is fixtures, not a capture: its mailbox and task list belong to a
person, and a film does not put someone's mail on screen. `fixtures/integration.ts` is one
reviewable file of invented senders, subjects and tasks in the product's own row shape —
same discipline as the wall, one layer out. Two sentences are deliberately absent because
the product cannot say them yet: `my tasks due this week` (JON-130) and `emails waiting on
a reply`; when those land, the beat's third shot becomes the swap described at the top of
`film/timeline.ts`.

## The track

`music.ts` synthesises the whole thing: 116 BPM, kick with a hat on the off-eighths, an
E minor arpeggio over four chords, a bass on the kick, one filter sweep opening into the
architecture beat, a resolve at 1:55 and three quiet seconds after it. It is measured with
ffmpeg's `ebur128` and re-gained to -18 LUFS integrated, true peak under -1 dBFS.

## Checks

- `window.verify()` runs at the start of every render: every visible text box inside the
  1920×1080 frame, and nothing spilled outside its own box (the wall is clipped on
  purpose and only its height is held). A layout mistake fails the run.
- `ffprobe` on the result confirms the format; the encode prints the measured loudness.
- The generator is typechecked by its own project (`npx tsc -p scripts/demo-film`). One
  diagnostic surfaces from `apps/backend/src/telegram.ts` because `signInitData` is
  imported under Node's types rather than the Worker's; that file is typechecked by the
  backend's own project and is not part of this one.
