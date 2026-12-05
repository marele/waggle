# Waggle design system

Read this before you add or change a screen. The look is settled: dark, quiet, one big number, small grey labels. This file tells you which values and pieces to reuse so a new screen looks like it was always there.

- **Tokens** live in one block at the top of `console/client/app.css.txt` (`/* tokens:start */ … /* tokens:end */`). The setup page (`scripts/page.mjs`) reads that block at runtime, so change a value there and both pages follow.
- **The allow-list** lives in `shared/design.js`. `npm run shots` measures every element in every state at 390 and 1440 and fails a state that renders a font size, line height, weight, text colour or radius outside it. If you truly need a new value, add it to `shared/design.js` and to this file in the same change, and say why.

## Tokens

| Group | Tokens | Values |
|---|---|---|
| Surfaces | `--canvas` `--well` `--sheet` `--card-hover-fill` `--raised` `--active` `--track` | `#0a0b0d` `#0f1013` `#121316` `#15161a` `#1c1f23` `#24272c` `#272a30` |
| Glass | `--glass` + `--glass-filter` (menus, chart tooltip), `--dock-glass` + `--dock-filter` (dock, Ask button), `--hover-fill` | `#1c1f23c7` blur 24, `#1c1f23e6` blur 16, `#ffffff0f` |
| Text | `--ink` (= `--strong`), `--sec` = `--ter` = `--icon` (one muted grey), `--hover-ink` | `#edeef0` `#92969f` `#ffffff` |
| Lines | `--line`, `--ring`, `--inset` | `#2b2f35` `#ffffff17` `#ffffff24` |
| Meaning | `--up`, `--down`, `--warn` | `#3fb27f` `#e5674e` `#c98500` |
| Series | `--s1` … `--s8`, `--lr` | sites and chart lines, in that order |
| Shadows | `--ring-shadow` (controls), `--card-shadow` (cards, groups), `--float-shadow` (dock, Ask, sheets) | |
| Radii | `--r-2` `--r-4` `--r-8` `--r-16` `--r-card` `--r-full`, plus `--r-6` `--r-12` for concentric insets | 2 4 8 16 24 · 999px (6 12) |
| Type | `--fs-N` / `--lh-N` pairs | see the type scale |
| Spacing | `--sp-4` … `--sp-56` | the 4-grid |
| Motion | `--out` (the one ease), `--fast` `--mid` `--slow` | `cubic-bezier(.16,1,.3,1)`, .12s, .24s, .42s |
| Fonts | `--sans` (Inter, optical size Display, shipped as `inter.woff2`), `--mono` (system mono, code only) | |

## Type scale

Two jobs: a huge light number, and small text that labels it. Nothing in between unless a role below needs it.

| Role | Desktop (size/line-height · weight) | Phone ≤640 |
|---|---|---|
| Hero number (`.huge`) | 80/72 · 300 | 64/64 · 300 |
| Hero sentence (`.leadband p`) | 24/32 · 400, grey with the facts in ink | 20/28 |
| Page title (`.bhead h1`) | 40/48 · 400 | 32/40 |
| Big number in a card (`.big`) | 24/32 · 400 | 24/32 (KPI cards 20/28) |
| Ask card lead (`.abox .dcard .lead b`) | 32/40 · 400 | 32/40 |
| Quiet numbers, chart title, state titles (`.nums b`, `.hero h2`, `.state h3`, `.es-card h3`) | 24/32 · 400 | 20/28 (`.state h3` stays 24/32) |
| Card titles, page text (`.theme h3`, `.flab h2`) | 16/24 · 500 (titles) or 400 (text) | 16/24 |
| Dense rows: Settings values, Ask chat, fields (`.kv`, `.srow`, `.field`, `.abox`, `.lnk`) | **14/20 · 400** | 16/24 |
| Everything else: labels, rows, table cells, pills, buttons, axes, captions | 12/16 · 400 or 500 | 12/16 for labels, captions, pills, axes, buttons, the dock; **16/24 for running and secondary text** |
| Card prose and Ask follow-ups (`.theme p`, `.abox .nx button`) | 12/20 | 16/24 |

- **14 is a desktop-only exception** for dense rows (above). On phones it doesn't exist: secondary text is 16 grey, never 14.
- Weights: 300 (hero number only), 400, 500 (titles, emphasis), 600 (phone Ask title, toast title). Semibold, never bold.
- Display numbers get `letter-spacing:-.02em` (`.huge` -.04em). Text gets 0.
- Tabular figures everywhere (set on `html`).

## Text colours

| Token | Use it for |
|---|---|
| `--ink` | values, row names, titles, anything you read first |
| `--sec` = `--ter` | everything that isn't ink: card prose, Settings keys, button labels, secondary values, labels, captions, units, axes, timestamps, placeholders, icons at rest. Two names, one value (`#92969f`): the roles stay apart in the code, the page shows one grey |
| `--up` / `--down` | change (deltas, pills), live dots, errors and destructive confirms |
| `--hover-ink` | only on hover, to lift ink one step |
| `--canvas` | text on an ink fill (the setup page’s primary button) |

No other greys. The light toast is the one inverted surface and carries its own three (`#0a0b0d`, `#50545c`, `#6c717b`).

Code snippets (the Funnels “Add an event” box) colour their tokens: `--code-k` keywords `#c3a6ff`, `--code-s` strings `#8fd3a8`, `--code-f` functions `#7fb8ff`, `--code-n` numbers `#ffc27a`; comments are `--ter`. Only inside code, never for UI text: a snippet reads faster when its parts are told apart.

## Spacing

The 4-grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 56. Cards pad 20 (16 on phones, KPI tiles included; phone list, table and map headers sit 12 from the card top); grids gap 16 (12 for phone KPI pairs); page sections sit 16 apart.

No 6, 10 or 14 in paddings and gaps: buttons, chips, segments, pills and tooltips pad 8 or 12, icon-to-label gaps are 8. 2 lives only in insets (the segmented control's inset) and the dock's micro-gaps; the dock and Ask button keep their 6/10 item padding, as on stats.

One derived alignment value, kept on purpose: the first Settings section's label sits 38 down (16 + the column header). Settings labels sit 16 down (`.flab`); the setup page keeps its own 14 (setup `.lab`).

## Radii

| Radius | Where |
|---|---|
| 24 squircle (16 without `corner-shape`) | cards (`.card`) |
| 16 | surfaces: the Ask panel, dock, Ask button, menus, Settings groups (`.grp`), banners, toasts, Ask card, Ask field, user bubble, funnel wells |
| 12 | concentric only: dock items, phone Ask header buttons |
| 8 | controls: buttons, segmented controls, filter chips, fields, menu rows, code boxes, chart callouts, tooltips, calendar days, large site marks (32) |
| 6 | concentric only: segment buttons inside a `.seg`, fills inside a rounded bar; skeleton blocks |
| 4 | small: pills, site marks (12–20), row tracks (6px high) |
| 2 | flags, swatches, chart bars |
| full | dots, round buttons, step numbers |

## Icon sizes

12 (inside chips and menus), 14 (inside 12px buttons and rows), 16 (square buttons, close), 20 (dock, Ask, phone top bar), 24 (header mark; 32 on phones). Line icons, 1.4–1.5 stroke, `currentColor`, one colour per set.

## Components

| Component | Classes | When |
|---|---|---|
| Card | `.card` (+ `.kpi`, `.theme`, `.hero`, `.board`, `.pc`, `.tbl`, `.feed`, `.mapcard`) | any block of numbers; `.link` when the whole card opens a page |
| Lead band | `.leadband` → `.huge`, `.cap`, `p` | the top of Home and site pages: one hero number per screen |
| Board rows | `.board .hd` + `.row` (`.k` name, `.n` count, `.p` share, `.track`) | ranked lists: sources, pages, countries |
| Settings rows | `.grp` holding `.kv` (key/value), `.srow` (a site), `.sadd` (add form), `.colh` header | values in Settings and anything shaped like it |
| Button | `.btn` (28 high; `.sq` square icon, `.ico` icon only); setup page `.btn.pri` | actions; one primary per screen at most |
| Segmented | `.seg` with buttons or links (`aria-pressed` / `.on`) | two to five exclusive choices |
| Field, select | `.field`, `select.field` | text input and pickers (16px on phones so iOS doesn’t zoom) |
| Code box | `.code` → `code` + copy `.btn` | a line to paste (the snippet) |
| Banner | `.banner` | something’s wrong but numbers are still on screen: one quiet line above them. A failed read or the hourly limit keeps that screen’s last numbers (stored per view + range in this browser) and says from when; dashes only when this browser never read that screen |
| State card | `.card.state` (`.wide`) with `h3`, `p`, `.acts` | a screen with nothing to show: what happened, what happens next |
| Empty screen | `.es-map` (`.es-card` + `.es-world` dot map, your country glowing) | no sites, no data in range, fresh install: show what the screen becomes |
| Waiting screen | `.wait` | after install, until the first visit arrives |
| Settings, two columns | `.fset` → `.fsec` (`.flab` name + note on the left, `.grp` on the right) | settings-like pages; spacing separates sections, no hairlines between them |
| Dock | `.dockwrap` → `.dock .d` (+ `.askp` Ask button) | the four views; don’t add a fifth without a reason |
| Ask chat | `.abox` (`.hd`, `.th`, `.me` bubble right, `.ans` prose left, `.dcard` card, `.nx` follow-ups, `.field`) | the side chat; a full-screen sheet on phones |
| Menus | `.fmenu` (`.mi` rows), filter chips `.fchip`, `.addf` | pickers and filters; menus grow out of their trigger |
| Tooltips | `.tt` (mouse only, one pill), `.tip` (chart hover) | names for icon buttons; values under the pointer |
| Toast | `.toast` (`.ti` icon, `.tx` title + line, `.tc` close; `showToast()` in app.js) | the one light surface: a done/failed note or old numbers standing in (“Showing numbers from 20:54”), once per episode, gone after 6 s |
| Setup page | `.top`, `.head`, `.sec` (`.lab` + `.card` of `.row`s; `.now` / `.ok` / `.bad` / `.wait`), `.turn` (your turn), `.q` + `.pick` (questions; `.qerr` says why an answer was refused, in `--down`), `.fin` (done), `.failcard` | the local setup page only |

## Rules

- **One hero number per screen.** Everything else is smaller and quieter.
- **No uppercase eyebrows, no italics** (`em` is `font-style:normal` and grey). Semibold, never bold.
- **Typographic punctuation** in every visible string: ’ ‘ “ ” … and ·, never straight quotes.
- **No orphans:** `text-wrap:balance` on titles and short blocks, `pretty` on paragraphs.
- **No new greys.** Text is ink, secondary or tertiary. Surfaces come from the token list.
- **Phones (≤640):** iOS sizing. Running and secondary text 16/24, labels and captions 12/16, no 14. Touch targets 44 high.
- **Motion once per load:** reveals and bar growth run on the first render only (`.still` stops them after); hover and state changes use `--fast`. Respect `prefers-reduced-motion`.
- **Inline styles stay out** (the console’s CSP forbids them): geometry and colours come in as `data-*` and are set from script.
