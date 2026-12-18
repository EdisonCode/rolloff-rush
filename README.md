# Roll-off Rush

A free browser game that teaches roll-off dispatching.

Calls come in for deliveries, pickups and swaps. You put each one on a truck,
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

Any static host works. Copy the folder as is:

- **Cloudflare Pages**: create a project from this repo, no build command,
  output directory `/`. Add `games.edisoncode.com` as a custom domain.
- **GitHub Pages**: Settings → Pages → deploy from the `main` branch root.

## How it is put together

| File | What it does |
| --- | --- |
| `js/engine.js` | The dispatch rules: scenario generator, truck simulation, scoring, optimizer, coaching. Pure functions, no DOM. Works in the browser and in Node. |
| `js/game.js` | Draws the map, call queue and truck lanes; turns taps into moves. |
| `css/game.css` | All styling. Light and dark themes. |
| `test/engine.test.js` | Tests for the engine rules (`npm test`, Node 18+, no installs). |

### The rules, briefly

- Map distance is straight-line miles × a 1.3 road factor at 25 mph.
- A truck carries one can. The engine adds yard and dump trips as needed.
- A **chain** is a dump run that goes straight to a delivery or swap of the
  same size, with no trip back to the yard.
- Drivers are paid 7am–5pm either way; miles cost $2.75; overtime $60/hr;
  a late arrival on an AM/PM job costs $100; a dropped call loses its revenue.
- The optimizer is cheapest insertion from several random starts, then
  remove-and-reinsert local search with dump-site flips. Boards of 10–20 jobs
  solve in well under a second in the browser.

Every number lives in `RULES`, `FACILITIES` and `LEVELS` at the top of
`js/engine.js`. Change them, run `npm test`, refresh.

## Contributing

Issues and pull requests are welcome, especially from people who dispatch for a
living: if a rule doesn't match how your yard works, say so.

Made by [Edison Code](https://edisoncode.com). MIT licensed.
