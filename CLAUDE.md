# claude-hub (AI Box)

Electron + TypeScript. `npm run typecheck`, `npm test`, `npm run build` must be green before a merge. `npm run check:docs` checks paths and symbols cited in `CLAUDE.md`, `README.md` and `docs/*.md`, and refuses a real home folder or e-mail in any tracked file (the repository is public: made-up names only).

## Commit messages

Use a concise English action-oriented subject, followed by a blank line and an explanatory body.
Describe the concrete problem, the resulting behaviour and implementation choices that help a reviewer.
Include relevant verification results when checks were run; state their scope accurately.
For AI-assisted work, add an accurate `Co-Authored-By` trailer naming the assistant that helped.
Never copy another contributor's or assistant's identity from an example commit.

## Release notes

A change users can see adds one short French line, for users (no file, commit or jargon), at the top of
`docs/notes-de-version.md` under `### Ajouté`, `### Modifié` or `### Supprimé` of a `## AAAA-MM-JJ` entry; the app shows
the lines it has not shown yet at the next start. Never reword a published line (it would show again). `npm run notes`
drafts them from the commits since the file last changed; `npm test` checks the file.

## Checking the UI

`npm test` also starts the built app, isolated, for the composer's keyboard path (`src/renderer/dictation.test.ts`) and for the first run, the
settings and the updates (`src/renderer/onboarding.test.ts`, on the shared `startApp` of `src/renderer/testApp.ts`).

Use `npm run ui`, never the installed app and never its data folder. It builds if needed, starts an isolated instance
(Playwright's Electron support, temporary user-data-dir in /tmp, removed at the end), runs the steps, and quits.
Steps are chained with `+` so the app starts once (about 2.5 s, then each step is instant):

```
npm run ui -- snapshot @scripts/ui-fixtures/providers.json + click .cbtn-model + shot /tmp/menu.png --width 1100 --height 700
npm run ui -- fit .composer 360 + check-overflow .composer-bar + shot /tmp/narrow.png --selector .composer
npm run ui -- --help                      # every step
```

- Output is a few lines on purpose; keep it that way: `text`/`eval` for facts, `check-overflow <sel>` for layout bugs
  (lists the descendants outside the box), `count`. Take a capture only when a fact cannot answer, and open the file
  (Read) only then; shoot `--selector` rather than the full window. Captures are CSS-size (1x).
- `fit <sel> <px>` sets the width of a pane (the window content = that + the ~380 px sidebar); `size`/`--width` set the window.
- Fake states, no code change: `snapshot <json|@file>` merges keys (`sessions`, `topics`, `providers`, `models`, `accounts`...)
  into the hub snapshot; `send hub:items '[id, items, true]'` fills a conversation; `mock <channel> <json>` then `reload`
  answers an invoke channel (`providers:state`, `settings:get`...). `--config '{...}'` adds settings. See `scripts/ui-fixtures/`.
- Never open a copy of the app's own data folder in a test, a script or an instance (`new SessionManager`, `--data`):
  start from an empty folder and fixtures. A start ends the programs its state lists only when `src/main/stateOwner.ts`
  proves them left by the last run of that very folder; keep that proof when you touch `restore()`.
- The agents are stand-ins (`scripts/stand-in-claude.mjs`, one fixed answer): sending a message is safe. `--real-agents`
  runs the real ones, on the user's account and folders: only when the check is about them.
- Selectors: look in `src/renderer/*.ts` (`h('div', 'composer-box')`) rather than dumping the DOM.
- On Linux the window opens in a private X server (Xvfb): never on the user's screen, never their focus; it renders,
  animates and is captured, without the GPU. `--show` puts it on the real screen and takes the user's focus: not while
  they work. CPU or frame rate with the GPU and nobody's screen: a virtual compositor (no core files: what its bus
  starts crashes when it stops),
  `(ulimit -c 0; dbus-run-session -- kwin_wayland --virtual --socket aibox-bench --width 1400 --height 900 --no-lockscreen) &`, then
  `WAYLAND_DISPLAY=aibox-bench npm run ui -- --show ...` (60 Hz; each image costs more than on a real screen: compare
  variants, interleaved). `npm run cpu -- 60` reads the installed app's CPU from /proc, in front and behind, untouched.

## Checking the hub's prompts

A change to `src/main/prompts.ts` acts on every session: judge it on a bench, not by eye. Both benches run the real Claude Code on the
user's plan, so a paid pass needs the user's yes: without `--paid`,
it says its number of runs and its cost, and stops. The free checks come first (`npm test` runs part of them):

```
npm run eval -- --static                                  # launch settings only
npm run eval -- --dry --runs 1                            # whole pass with the stand-in agent
node scripts/routing-study/replay.mjs --verify            # each judge refuses the start, takes the good ending
npm run eval -- --paid --runs 3 --ref origin/main --max-usd 60   # PAID: the 39 scenarios on both versions of the prompts
node scripts/routing-study/replay.mjs --paid --prompt hub --ref <commit> --max-usd 40   # PAID: 16 missions, one version
```

One pass shows breakage only; a gain is claimed after repeated passes of both versions.
