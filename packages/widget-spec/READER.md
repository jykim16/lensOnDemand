# The prose presenter: metrics and decisions

The reader's opinions in `widget-types.md` §4.5, and the numbers this code chose to meet
them. It covers `render/reader.ts`, the child view in `render/child.ts`, and the part of
the widget's shape prose reads (`page`, `dataState`). Chrome is not here: the title band,
the hint band's fabrication and the page-indicator gutter belong to `render/chrome.ts`,
and prose only answers what goes in them.

## Density: seven whole lines in the body

| | |
| --- | --- |
| body band | 216 px, y 36–252 |
| line box | 27 px, baseline 26 px below its top |
| lines the band could hold edge to edge | 8 (216 = 8 × 27) |
| **lines prose draws** | **7 — 189 px, last baseline at y 224** |
| lines a firmware list draws | 5 × 40 px = 200 px |

Seven, not eight: the eighth line's baseline would land at y 251 against a hint band that
starts at 252, so the last row of text would be one pixel off the chrome and read as a
line running into the band rather than as the end of the text. Seven also matches what a
text-hosted list draws (`TEXT_HOST_ROWS` in `render/list.ts`), so prose and rows share one
rhythm down the panel — the two presenters a wearer reads rather than counts.

The budget is per region, not per template: `proseRowsIn(region)` is
`floor(region.height / 27)` capped at seven, so a shorter region holds fewer whole lines
and never a partial one. `MAX_BODY_ROWS` in `lens-style.ts` stays the canvas-wide cap for
every component and is not raised by prose.

## What happens at the boundary

- **Text past the page goes to the next page.** Pages are measured, so a page never
  overflows and nothing is ever clipped: `paginateText` fills a page to seven whole lines
  and starts the next at the previous page's final word gap.
- **A line never splits across a page; a paragraph may.** The split is between words, so
  the last line of a page is a whole wrapped line and the next page begins a new one. A
  paragraph is prose rather than a drawing, so it is allowed to run over.
- **The gutter only promises what is reachable.** `▲`/`▼` come from the component's own
  overflow, so the first page shows `▼`, a middle page `▲ ▼`, the last page `▲`, and a
  one-page reader neither. Nothing is shown for content the wearer cannot reach.
- **A reader never truncates, so nothing is silently missing.** The one presenter that
  does truncate is the plain `text` card (`fitRows`, ending in a measured ellipsis), and
  it says so in the only way it can: a card has no gesture bound to turn it, so the
  ellipsis is the whole of the disclosure and the gutter stays empty.

## The page is the whole reading position

Because a page is measured for the region it draws in, it cannot overflow, so there is no
scroll line inside a page — the reading position is one integer (`widget.page`). A test
proves the premise rather than trusting it: for every width from 120 px to 568 px and
every row budget from 1 to 7, every page `paginateText` returns measures within its
budget. If a future template gives prose a shorter region, the pages get shorter and
`page` still means "the page I was on".

Position is state, and it is remembered in two places:

- **While the widget is on glass** it is `widget.page`, so a refresh, a re-render, a text
  upgrade and the lens's own optimistic draw all keep it. A drill-in pop restores the list
  because opening and paging a child never touched `selected` or `page`.
- **Across a close** the device object remembers the page per library id
  (`apps/backend/src/device.ts`, `positions`): the definition still opens at its own start
  — the saved spec keeps no session state — but the reader resumes on the page the wearer
  left. Reset is destructive to progress and clears it.

## Gestures

| gesture | plain reader | reader opened from a row (child view) |
| --- | --- | --- |
| click | the page's own action if it bound one, else `page.next` | `page.next` |
| up / down | `page.prev` / `page.next` | `page.prev` / `page.next` |
| double click | `page.prev` — the undo of the last forward turn | `view.close`, the pop |

- **A reader with a dead click is a bad reader**, so the press turns the page forward
  unless the widget bound `press` to its own action (an open, a copy, an archive). An
  authored binding wins, as it does everywhere.
- **A page turn that cannot happen is not advertised.** `bindingsFor` filters page ops
  through `pageTurnsReachable`, so on the last page the press and the down swipe are gone
  from the bindings and from the hint band, and on the first page so are the up swipe and
  the double click. Routing is unchanged: an op that would have moved nothing still moves
  nothing.
- **No back arrow, ever.** `page.prev` says `prev`; `back` belongs to `view.close` alone,
  and the child's band says `2× back` because that is the whole way out.

## The four data states, drawn

| state | reader |
| --- | --- |
| `ready` | the page, content brightness, `2/3` in the state indicator |
| `loading` | the start of the text the definition already carries, else one secondary line; `loading` in the indicator |
| `refreshing` | the same page, unchanged, with `refreshing` in the indicator |
| `stale` | the same page at secondary brightness, `stale · <age>` in the indicator |

No spinner, no skeleton, no blank panel, and no state moves the wearer off the page they
are on. The state indicator carries the data state ahead of the page count because the
page count is still true tomorrow and the staleness is not (`render/chrome.ts` owns that
precedence).

## Evidence

Simulator frames for every one of these, before and after, are in the crew drive under
`renders/LENS-51/`, and `packages/widget-spec/src/reader.test.ts` holds the assertions:
whole-line pages at five widths, no line split across a page, a paragraph that does split,
`2/3` held inside the pages it has, reachability at both ends, the press turning the page,
the authored press surviving, the double click's two jobs, and each data state's drawing
and brightness.
