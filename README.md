# Roll-off Rush

A free browser game that teaches roll-off dispatching.

Jobs come in for deliveries, removals (finals), swaps and dump & returns. You
put each one on a truck,
chain dumped cans straight into same-size deliveries, pick the cheaper dump and
keep promised time windows. At the end of the day an optimizer plays the same
board and tells you, in dollars, where your plan won or lost.

No build step, no backend, no accounts. Nothing about the player is collected;
best scores stay in the player's own browser.

## Play it locally

Open `index.html` in a browser. That's it.

Or serve the folder (needed only if your browser blocks local files):

```sh
npm start            # python3 -m http.server 8080
```

## Deploy

Live at <https://games.edisoncode.com> (also <https://rolloff-rush.pages.dev>).

Cloudflare Pages project `rolloff-rush`, connected to this repo: every push to
`main` deploys, and every pull request gets a preview URL. The build only copies
the game files, so the README and tests are not served:

- Build command: `mkdir -p dist && cp -r index.html css js img dist/`
- Output directory: `dist`

Any other static host works the same way: serve `index.html`, `css/`, `js/` and `img/`.

The link-preview image `img/og.png` is drawn by `tools/og.html` from the real
engine. After changing the map or rules, run `npm run og` (macOS, Chrome) to redraw it.

`img/routes.svg` is the optimizer's Level 1 day as a looping map animation (plain
SVG, plays inside an `<img>`), for articles and posts. Redraw it with `npm run routes`.

## How it is put together

| File | What it does |
| --- | --- |
| `js/engine.js` | The dispatch rules: scenario generator, truck simulation, scoring, optimizer, coaching. Pure functions, no DOM. Works in the browser and in Node. |
| `js/game.js` | Draws the map, call queue and truck lanes; turns taps and drags into moves. |
| `js/progress.js` | Stars, daily streak and career rank. Pure functions, no DOM, no storage. |
| `js/builder.js` | The board builder: drop jobs on the map, pick the trucks, get a link. |
| `js/card.js` | Draws the dispatcher card, a 1200×630 picture of a player's progress to post. |
| `css/game.css` | All styling. Light and dark themes. |
| `test/*.test.js` | Tests for the engine and progress rules (`npm test`, Node 18+, no installs). |

### The rules, briefly

- Map distance is straight-line miles × a 1.3 road factor at 25 mph.
- A truck carries one can. The engine adds yard and dump trips as needed.
- A **removal** (final) hauls the can to a dump for good. A **swap** brings an
  empty and hauls the full one. A **dump & return** hauls the full can to a
  dump and sets the same can back down, so the truck leaves empty-handed.
  Any swap can be run as a dump & return: the dispatcher's call. A **long swap**
  (the empty must sit where the full one was) takes 15 more minutes on site,
  which is why a dump & return often wins close to a dump.
- Two paces: **work orders** puts the whole day up front with no clock;
  **live calls** rings them in, and a caller left waiting hangs up.
- A **chain** is a dump run that goes straight to a delivery or swap of the
  same size, with no trip back to the yard.
- A truck costs $90 an hour (driver, truck, insurance) for every minute it is
  out; miles cost $2.75; overtime adds $60/hr;
  a late arrival on an AM/PM job costs $100; a dropped call loses its revenue.
- The optimizer is cheapest insertion from several random starts, then
  remove-and-reinsert local search with dump-site and swap / dump-&-return
  flips. Boards of 10–20 jobs
  solve in well under a second in the browser.

### Stars, rank and the dispatcher card

- Each board gives up to three stars: 70%, 90% and 95% of the optimizer's
  profit. While planning, the strip above **Run the day** says how many dollars
  the next star is away.
- Level stars add up to a rank, from new hire to lead dispatcher. The daily
  board keeps a streak of days played in a row.
- **My dispatcher card** draws that progress as an image in the player's
  browser, to share, download or post. Nothing is uploaded by the game.

### Curveballs and the coach

- Level 5 and the daily board have **curveballs**: a site gets blocked, County
  backs up, a customer calls for same-day service. The day stops at each one
  and the player re-plans. Jobs a truck has already set off for are locked.
- The optimizer plays those days the same way: a morning plan made without
  knowing what is coming, then a re-plan at each curveball (`optimizeDay`).
  Stars compare like with like.
- **Coach me** (once every call is in) shows the single change worth the most
  dollars on the player's own board, and why (`bestMove`). The results name
  that move too, and **Keep working this board** goes back to fix the board
  instead of starting over. A day that used the coach, or a rework of a day
  with curveballs, is practice: it shows stars but records nothing.

### Boards players build

- **Build a board** (in the levels list, or `#build`) lets anyone drop up to 24
  jobs on the map, set the trucks, and name the board. It shows what the
  optimizer makes of it as they go.
- The board lives in its link (`#b=1~2~P3x2n28…~Name`, seven characters a job),
  so sharing needs no server and no account. `encodeBoard` / `decodeBoard` in
  `js/engine.js` define the format and check every part of a link before it is
  played.
- A custom board plays against the same optimizer and shows stars, but earns
  no rank: anyone can build an easy one. **Remix this board** opens someone
  else's board in the builder.

Every number lives in `RULES`, `FACILITIES` and `LEVELS` at the top of
`js/engine.js`. Change them, run `npm test`, refresh.

## Contributing

Issues and pull requests are welcome, especially from people who dispatch for a
living: if a rule doesn't match how your yard works, say so.

Made by [Edison Code](https://edisoncode.com). MIT licensed.
