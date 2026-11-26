# The sidebar: rows, the fields a row selects, and the peek

This is the schema half of `widget-types.md` §3 and §4.7 as code, in the order a drafter fills
it in. It covers `render/sidebar.ts`, the sidebar part of `schema.ts`, and the ops a sidebar
row produces.

A sidebar is a second region that **always hosts rows**: the widget's own actions, chosen for
the bordered item, from the same row schema the body's list uses. Prose gets into the panel one
way only — a row carries an `open` and the panel shows that prose in its own region for the
moment. There is no second kind of panel, because a panel that could change kind would cost the
widget whatever gesture its rows were carrying, and one rectangle would then need two sets of
rules.

## The field, in full

```jsonc
"sidebar": {
  "rows": [                           // up to 4 — the fourth becomes `more…` when actions run past
    {
      "label": "archive",             // one or two words; fitted by measurement, never by bytes
      "action": { "op": "…" },        // what the press runs, when the row is a command
      "open": { "body": "…" },        // or the prose it opens (a peek) — never both
      "region": "body",               // where that prose goes: "sidebar" (default) or "body"
      "value": "work"                 // what a `select` row points its field at (see below)
    }
  ],
  "hook": { "applyTo": "main" }       // optional; absent means applyTo: main
       | { "select": "page" }         // the field a press points at — validated per presenter
}
```

- **A row is a command, a peek, or a pointer.** `action` runs through the hook; `open` shows a
  `ViewRef` and runs nothing; under a `select` hook a row may carry neither, because pointing the
  body at a field is what it does. One row cannot be a command and a peek at once, and only a
  `select` hook makes an empty row meaningful — anything else is still refused.
- **`region` says where the prose goes.** The panel by default; `region: 'body'` replaces the
  page instead, which is the rare case — a pick that deliberately changes the screen — and it is
  written in the data rather than inferred from where the row sits.
- **`value`** is what a `select` row points at. The two positional fields (`page`, `selected`)
  take the row's place in the panel when it names none; the four named ones (`filter`, `sort`,
  `format`, `timezone`) take the string it names, and a row that names none clears the field —
  that is the "all" row of a filter.

## A card's own rows, and prose that lands in the panel

Two additions make a deck a deck (§4.7): a card can carry its answer, and a press can read it
without the wearer opening anything first.

```jsonc
"items": [{
  "label": "what is 7 × 8",
  "rows": [{ "label": "answer", "open": { "body": "56" } }],   // this card's panel, 4 max
  "open": { "body": "56", "target": "sidebar" }                // or the whole card is the peek
}]
```

- **`items[].rows` is the panel for that card.** The bordered card's rows are what the panel
  draws; the widget's `sidebar.rows` is the fallback for a card that has none. The cap is four
  per card, because four is what the panel draws, and the row rules above apply unchanged — a
  card's rows are panel rows.
- **A ref's `target` says which rectangle its prose lands in.** Absent or `"body"` is the drill-in
  a row's `open` has always been; `"sidebar"` puts the same prose in the panel, keyed to the card
  rather than to a row, so the press on a bordered card reads its answer and a double click comes
  back with the border and the scroll exactly where they were.
- **The double click is still the panel's.** A widget whose only panel rows are its cards' does
  not spend it, and `withDefaults` never inserts a default action among a card's rows: a row that
  appeared on one card and vanished on the next would be the panel inventing content.

## The six select fields, and who owns them

`PRESENTER_SELECT_FIELDS` is the table; the schema refuses any other pairing with a message
that names both halves (`sidebar select "filter" on a reader widget: its prose presenter
selects page, format`).

| presenter | widgets | fields | what the field does |
| --- | --- | --- | --- |
| `rows` | list, checklist, counter | `selected`, `filter`, `sort`, `format` | the border; which rows draw (their `value` matches); `name` or `value` order; the cell format the whole list draws with |
| `prose` | reader, text | `page`, `format` | the reading position; the unit a prose widget counts in |
| `figure` | countdown | `timezone`, `format` | the zone a clock reads (`Asia/Tokyo`); `clock24` / `clock12` / `clock24s` / `clock12s` |

A figure's presets and ramp are rows too, and they are the two timer ops: `{op: 'timer.set',
seconds}` starts the countdown over at that duration (what a preset row means) and `{op:
'timer.add', seconds}` moves it by that much (what a ramp means). A preset that added would say
`5 min` and mean "five more".

All six live on the widget root (`widget.page`, `widget.filter`, …) and in `start`, so Reset
puts the wearer's view back the way it puts their border back.

**`sort` is `name` or `value`, and nothing else.** Rows carry a value and a domain, so `value`
order is the cell's own domain order whatever its format; a name the presenter cannot compute
leaves the authored order rather than inventing one. A list that needs sorting by a date stores
the date as the value with a date format and sorts by value like everything else.

**A selected field is session state on glass and is not carried to the server yet.**
`api.action` has no field for it, so the next server payload resets it. The fix belongs to the
backend's action shape — a `{ select, value }` alongside the op — and is filed separately.

## The peek, and one level of nesting

A row with `open` presses into prose: `sidebarIntent` answers `{ peek, row, region }`, so the
target is decided in one place and the lens never guesses which view a press meant.

- **It is state**: `widget.peek = { row, page, region }`. `view.open` with a `row` opens it
  (replacing any peek already open, so the stack is one deep), `view.close` drops it, and
  `page.next` / `page.prev` turn the peek's pages while the body keeps its own. An op may pass
  `target: 'sidebar' | 'body'` to override what the row declares; a row that declares nothing
  opens in the panel, and an op that names no row means the panel's first row — where its border
  sits when the panel opens.
- **The drawing is derived from the state**, not carried alongside it: `peekOf(widget)` projects
  the row's `open` as the widget the prose presenter draws, with its page and region, and
  `renderPage` draws it in the panel when the region is the sidebar. `PageOptions.sidebarPeek`
  is only an override for a caller that already holds that projection.
- **The gestures are prose's**: `PEEK_BINDINGS` — the press turns the page, the double click goes
  back to the panel's rows. The second double click is the sidebar's own and closes the panel, so
  backing out of reading is two presses and out of the list is one.
- **Nothing opens from inside a peek.** A `ViewRef` is prose and carries no rows, so there is no
  second level to express — and `sidebarIntent` answers `null` while a peek is open, because the
  rows it would route are not on glass.
- **The peek dies with the panel.** It is not in the widget's creation snapshot, and the lens
  drops it when the sidebar closes.
- **Everything a summary needs is a row.** A stopwatch's split summary is a `summary` row that
  opens the figures as prose; a source's provenance is a `source` row. The panel keeps its rows
  either way, so a moved gesture (`timer.lap`) stays where the wearer can reach it.

## What a press produces

`sidebarIntent(widget, row)` is the whole contract, as plain data:

| intent | when | the lens does |
| --- | --- | --- |
| `{ peek, row, region }` | the row carries `open` | `applyOp(view.open, row)` — the panel hosts the prose, or the page is replaced — nothing goes to the server |
| `{ select, value }` | the panel's hook is `select` | `withSidebarSelect(widget, field, value)` and draws |
| `{ applyTo: "main", action }` | the row carries `action` | sends the action, exactly as a menu row does |
| `null` | no panel, or a peek already open | nothing |

## The defaults, and the one they must not duplicate

A widget with a sidebar gives it the double click, so `withDefaults` drops the type's default
double press. It moves that action onto the panel's first row **only when no remaining gesture
performs it**: a counter's `undo`, a scored list's `-1` and a stopwatch's `lap` are reached by
nothing else and move; a reader's `page.prev` is already its `swipeUp`, so the panel gets no row
repeating a gesture the wearer has. Save, Reset and Close never move — they are the menu's.
