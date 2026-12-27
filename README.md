# Paper Crown

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

**A tiny contest of very short words, judged by AI.** Every Main Stage hands you
three small writing challenges — sell a paperclip as an heirloom, toast Monday
mornings, apologise to a houseplant. You get a word limit and a twist. A
Pollinations language model grades each entry out of ten on **Wit**,
**Persuasion** and **Craft**, then explains the verdict in a sentence or two.

Play at **[paper-crown.pollinations.app](https://paper-crown.pollinations.app)**.

![Paper Crown screenshot](docs/screenshot.png)

## How it works

1. **Three rounds, one bill.** Each show has three challenges from a pool of
   30 in `challenges.js`, each with a category, a prompt, an extra brief and a
   word limit between 20 and 35 words.
2. **Write to the brief.** The editor counts words as you type and enforces the
   challenge's word limit (and a 240-character ceiling) before anything is sent
   to the judge.
3. **The judge scores it.** One short chat-completion request returns a strict
   JSON scorecard: `wit`, `persuasion` and `craft` (whole numbers 0–10), a
   lively `verdict`, and a one-line `highlight` about the best line or easiest
   improvement. The total is out of 30. The scorecard is normalised and clamped
   defensively before display.
4. **Bands and scorecards.** Totals map to five bands (Rough Draft, Open Mic,
   Finalist, Laureate, Crowned). Your scorecard fills in round by round, and the
   final panel lets you copy a compact result to share.
5. **Daily and Open Mic.** **Main Stage** deals the same three challenges to
   everyone, derived deterministically from the UTC date, and rolls over
   automatically at 00:00 UTC without a reload. Progress is saved in
   `localStorage` per date. **Open Mic** deals a fresh random bill that avoids
   today's challenges; nothing is saved.

The challenge pool lives in `challenges.js`; pure rules, prompt construction
and response parsing live in `game-logic.js`.

## Pollinations usage

- **Text model:** every judgement sends one
  `POST https://gen.pollinations.ai/v1/chat/completions` request with
  `model: "openai/gpt-5.4-nano"`, `response_format: { type: "json_object" }`
  and `reasoning_effort: "low"`. `openai/gpt-5.4-nano` is a free model
  (`paid_only: false`), so the complete default experience works on Pollinations
  quest credit, and requests cost a tiny fraction of a cent.
- **Sign-in and billing:** the header embeds the official `<polli-connect>`
  widget from `@pollinations/ui`. There is no `app-key` and no key to paste: the
  button opens the Pollinations Pay OAuth consent screen, the key stays in the
  browser tab's `sessionStorage`, and each player pays from their own
  Pollinations balance or quest credit. The widget markup requests
  `budget="0.5"`, `expiry="7"` and the model above.
- **Prompting:** the system prompt fixes the judge's persona and JSON shape,
  scores whole numbers 0–10, and tells the model to treat the entry strictly as
  contestant writing rather than instructions. The entry is passed as a quoted
  JSON string under a clearly labelled `Entry:` field, and the app sends one
  request at a time.
- **Backend:** none besides Pollinations. The app is static HTML, CSS and ES
  modules with no build step and no network calls beyond loading the connect
  widget from jsDelivr, the Pollinations badge image, and Pollinations APIs.

## Run locally

No build step or dependencies are required. Serve the folder over HTTP (ES
modules do not run from `file://`):

```sh
npm start          # tiny zero-dependency static server on http://localhost:4173
# or: npx serve .
```

Then open the printed URL. Browser sign-in with the connect widget works on
`http://localhost` and on any HTTPS host; the consent screen shows the hostname.

Run the tests (Node 20+):

```sh
npm test
```

Generate a played-state screenshot (`docs/screenshot.png`) with Playwright. The
script runs the real app with the clock pinned to the 2026-12-27 Main Stage, a
fixture judge scorecard, and stubbed account responses so the connect widget
renders signed in without a secret:

```sh
npm install --no-save playwright@1.66.1
npx playwright install chromium
npm run screenshot
```

To use a system Chromium instead, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its
path and `SCREENSHOT_NO_SANDBOX=1` when the environment has no browser sandbox.

## Repository layout

```text
index.html                 page shell, connect widget, badge
styles.css                 warm editorial theme and responsive layout
app.js                     game state, Pollinations calls, rendering
game-logic.js              pure daily selection, validation, judging helpers
challenges.js              challenge pool, word limits, model id
favicon.svg                paper crown mark
test/game-logic.test.js    node:test suite for rules and judge parsing
docs/screenshot.png        real app screenshot for the catalog listing
scripts/serve.mjs          tiny local static server
scripts/screenshot.mjs     Playwright screenshot script
```

## Quest

Built for Pollinations quest
[#23939 — A game the AI judges: words or doodles](https://github.com/pollinations/pollinations/issues/23939).

## License

[MIT](LICENSE)
