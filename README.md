<p align="center"><img src="assets/icon.png" width="96" alt="AI Box logo"></p>

<h1 align="center">AI Box</h1>

<p align="center"><b>One chat. A whole team.</b><br>
You talk to one master. It splits the work, runs AI workers in parallel and reports back.
https://ai-box.fr/</p>

<p align="center">
  <img alt="Windows · macOS · Linux" src="https://img.shields.io/badge/Windows%20·%20macOS%20·%20Linux-0d1117?style=flat-square">
  <img alt="Claude · Codex · Gemini · any compatible API" src="https://img.shields.io/badge/Claude%20·%20Codex%20·%20Gemini%20·%20compatible%20APIs-4c8dff?style=flat-square">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2ea043?style=flat-square"></a>
</p>

<p align="center"><img src="docs/readme/main.webp" width="900" alt="The master splits a request into four jobs; the team runs them in parallel, each on its own branch; a question comes back, filed under its topic"></p>

## Install

The installer brings what is missing (git, Node.js), installs AI Box from this repository, adds its icon and opens it.

**Windows**: [download **install.cmd**](https://github.com/Anilito1/ai_box/releases/latest/download/install.cmd) and double-click it. If Windows warns, **More info** › **Run anyway**.

**macOS** (Terminal) and **Linux**:

```sh
curl -fsSL https://github.com/Anilito1/ai_box/releases/latest/download/install.sh | bash
```

No `curl` on Linux? `wget -qO- https://github.com/Anilito1/ai_box/releases/latest/download/install.sh | bash`. Already cloned? Run `install.cmd` or `./install.sh` in your checkout.

Your password may be asked once (git, or the security sandbox on Ubuntu 23.10+). At first start, a short setup asks for your language, your providers and your repo folders. Then AI Box updates itself in one click.

## Features

**Master and workers**

| | |
|---|---|
| Master | You talk to it; it briefs workers, reads their reports, answers their questions and only asks you what it must. |
| Light master | It cannot edit files: the work and its context stay with the workers. |
| Workers | Each one runs its mission in its own CLI session, visible live in the sidebar. |
| Sub-agents | Shown under their worker's card, with their state and last action; a click shows everything they did. |
| Live status | The activity line says what is really happening: tokens received, tool running, retries, limits. Never a guess. |
| Silent worker | **Analyze** explains why a worker stopped signalling (long task, pending approval, stuck process). |
| New conversation | Ctrl+N: talk to any model yourself, in any folder, without the master. |
| Status on demand | Ask the master "status": a short team summary that reads well on a phone. |

**Topics, posts and groups**

| | |
|---|---|
| Topics | The master's chat is filed by topic and grouped by repo; a badge marks those waiting for you. |
| Speedrun | Every open question in one table: yes, no or other in its row, by key, click or voice. One button sends your answers to the master in one message. [More](docs/speedrun.md) |
| Posts | Permanent workers (backend, frontend, QA…) keep a handoff note between missions and sleep when idle. |
| Groups | Posts can work under a lead that drives them and reports to the master. |
| Team folders | Drag posts into folders, reorder, rename. |
| Instructions | Add a Markdown or text file to the master's or a post's instructions. |

**Parallel work**

| | |
|---|---|
| Instances | A post can run several instances at once for independent jobs. |
| Worktrees | Each instance gets its own git worktree and branch, dependencies installed: no one steps on anyone. |
| Push check | When a worker says it pushed, the hub checks the remote and warns the master if the commit is not there. |
| Mission facts | When the hub saw a check fail, or files change after the last one, a line under the worker's report tells the master. It says nothing when it saw nothing. |
| Auto escalation | A failed delivery goes back to the worker one step up: effort first, then a stronger model. |

**Providers, models and effort**

| | |
|---|---|
| Built in | Claude (Claude Code), Codex (OpenAI) and Gemini, side by side in one team. |
| Compatible URLs | Any OpenAI- or Anthropic-compatible endpoint: DeepSeek, OpenRouter, Groq, Mistral, Ollama, LM Studio presets, or your own. |
| Light model | An added provider can run small internal calls and sub-agents on a cheaper model. |
| Accounts | Several accounts per provider; at a limit, work can move to the next one. |
| Model menu | Provider, model and effort per session; switch mid-conversation without losing it. |
| Favorites | Star models; Ctrl+Shift+M opens them across providers, type a few letters, Enter. |
| Model grid | The master picks model and effort from the mission, within the models you allow and the effort you cap. |
| Your own rule | Write in your words which model is for which work (Settings › Team): the master follows it instead of the grid below. |
| Who decided | Each session says who picked its model and effort (you, the master, the post, a retry), with one click back to the post's setting. |
| Usage bar | Today's API cost, your plan's limits that really apply, and a cost panel per provider, repo and mission. |
| Video | Generate videos with Venice models from text or your images; price announced first. |
| Attachments | Any file (PDF, Office, ZIP, audio, video, HEIC…); images read by a model appear as thumbnails. |

**Git, MCP, skills and files**

| | |
|---|---|
| Git panel | Per repo: changes, commit, branches, graph, push (Ctrl+Shift+G). |
| MCP | Manage servers from the **MCP** button, one-click sign-in. |
| Skills | Choose who gets each plugin and for whom a skill is always on. [More](docs/plugins-governance.md) |
| CLI updates | Update each provider's CLI in one click; a newer local Claude Code is used automatically. |
| Scratch files | Each worker writes captures and trial files to its own scratch folder, apart from deliverables. |
| Ephemeral files | One screen lists what agents left behind, per project, and trashes it; deliverables are never offered. |
| Linked files | Paths in a message open locally; a script opens a preview with Run, Open folder, Edit. |

**Remote control and approvals**

| | |
|---|---|
| Remote control | `/remote-control` (or `/rc`) drives a Claude conversation from claude.ai or the Claude app; link, QR code and Stop. |
| Reachable master | Optional (Settings › Sessions): the master stays reachable from your phone, even after a restart. |
| Approvals | From the phone, ask the master to accept or refuse a worker's pending request; each answer is confirmed. |
| Permission modes | From asking before each action to allowing everything; your own hooks still get their confirmation card. |
| Client-data rule | Off by default, turning it on needs OpenAI: keeps client data away from Claude; only OpenAI workers read it, anonymized. |

**Reliability**

| | |
|---|---|
| Auto resume | A turn cut by the provider or the network resumes on its own once it comes back, however long that takes: one session tries for all those of the account, the others wait and follow. Your own messages go at once, first. A turn cut by a usage limit resumes when it opens again, one session a minute, even after a restart. |
| Restart | Sessions, pending messages and interrupted workers come back after a restart; a stopped master restarts with its chat. |
| Clean stop | Closing a session ends what it started (servers, browsers, background commands), on every OS. |
| Stopped together | Sessions another program or the system stops at the same moment say so once, with the cause, and all start again on their conversations. |
| Memory caps | On Linux, each session has its own memory cap: a greedy worker is slowed, then stopped alone. |
| Crash files | On Linux, what a worker runs leaves no crash file (they pile up by the gigabyte). To study a crash: Settings › Sessions, *Keep the crash files of the workers*. |
| Safe update | An update waits for running jobs; the close dialog counts the sessions it would interrupt. |

**Comfort**

| | |
|---|---|
| Interface | One window, English or French, follows your light or dark theme, background colour of your choice. |
| Command palette | Ctrl+K for every action, topics included; Ctrl+, for Settings. |
| Search | Ctrl+F in a conversation: folded steps and reports open on what is found, older messages are read from the disk. |
| History | ↑ / ↓ in the composer recalls sent messages. |
| Dictation | macOS 26+: Apple's on-device model, no audio leaves the Mac. Elsewhere: a transcription service of your choice (Groq, OpenAI, xAI…). |
| Mascots | Each session wears its provider's 3D mascot and shows what it is doing. |
| Ideas | A forum to suggest ideas, report problems and +1 others. |
| What's new | The app lists what changed at the next start. |
| Seasonal decor | In December: snowfall, snow on the composer and a snowman. Settings › General to turn it off. |

<p align="center"><img src="docs/readme/workers.webp" width="900" alt="A worker's conversation next to the master's: its tool calls, its two sub-agents and an activity line with real tokens and time"></p>

## Under the hood

### Tokens: what is spent, and how it is kept low

| Mechanism | Effect |
|---|---|
| The master only orchestrates | It never writes code: big contexts live in workers that come and go. |
| Fresh start with a handoff | After a real mission, a worker starts a new conversation with its handoff note instead of carrying the old one. |
| Worker window capped at 300K | Workers compact at 300K tokens instead of 1M: about **−39 %** of their input tokens, measured. The master and your own chats keep their full window. |
| Topic memory sent once | The topic memory goes in full once per conversation, then only what changed: **31.6M** tokens of re-reads removed over two measured days (1.5 % of spend). |
| Warm prompt cache | Between 45 and 55 min of silence, a throwaway copy re-reads a conversation over 100K tokens so its 1-hour cache stays warm. Replayed over 15 days: **5.5–6 %** saved. The pings in a row are capped per role (master 10, one-off worker 4, post 1), and the master can be kept warm only while you wrote within the hour: Settings › Sessions. |
| Grouped tool calls | Workers send independent calls in one message: **−19 %** requests, **−7 %** cost on a test task. |
| Cheap helpers | Workers get an `explore` tool (a fast Haiku assistant reads code and answers in a few lines), Haiku for mechanical lookups, a browser driven by CLI instead of an MCP server. |
| Sleep | Posts sleep after 5 min idle, one-off workers close after 15 min; a worker whose job still runs (`start_service`) is left open; anyone untouched for 4 h sleeps, and the end of its job wakes it. A message wakes them up. The three times are set in Settings › Sessions; a post can have its own sleep time. |
| Silent worker reminded | A worker that ends its turn without reporting is asked once for its report by the hub; the master only hears of it if it stays silent. |
| Services held by the hub | `start_service` starts a background process outside the session, under a runner of the hub: a localhost server (30 min, 2 h, or until stopped) or a long or heavy job. It outlives its worker and a restart of the hub, which takes it up again; when the app closes, servers end with it (unless started with `keep`) and jobs go on. Heavy jobs run one GPU and one CPU job at a time, only with enough free RAM and VRAM, else they queue, until their turn or until someone starts them at once (`now`, or the panel's button); they get a low priority and capped threads (`OMP_NUM_THREADS` and the like). A long job keeps the computer awake while the app is open; Settings › General can hold the computer and its screens awake all the time (off by default). `list_services`, `service_logs` and `stop_service` (the whole tree) for the rest; `team_status` and `list_workers` name them. The Services panel shows CPU, RAM, VRAM and GPU load, and each service with its link, log and Stop button. |

Measured on real use (anonymous totals of one heavy user's local log, 26 Oct – 9 Dec 2026, 6,409 turns): **97.8 %** of input tokens were cache reads, 2.0 % cache writes, 0.3 % new. Across 294 missions the master chose the model 67 % of the time.

### Memory and context

| | |
|---|---|
| Topic memory | Per topic: goal, decisions, tasks, blockers, next step. Bounded (compacted at about 12K tokens), so a topic resumes without its whole history. [Details](docs/context-memory.md) |
| Handoff note | A post writes one at the end of a mission; its next mission starts from it. |
| Master | Starts afresh only at 90 % of its window, from a saved note. |
| Restart | Sessions are restored, unconfirmed messages shown with a button to send them again, a cut answer of the master with one to resume it, interrupted workers relaunched. |
| Context summary | When Claude Code summarizes a worker's context, the hub gives it back exact excerpts of its mission, prohibitions first. |

### Model and effort grid

Used when you have written no rule of your own: the master's minimum per mission. It can go up, never down; a model or effort you set on a post or a worker always wins.

| Mission | Model · effort |
|---|---|
| Code, files, config | Opus · high |
| Large project | Fable · high |
| Security, production, unknown cause | Opus · extra high |
| UI, design, analysis, review | Opus · high |
| Research, tests, writing | Sonnet · high |
| Mechanical lookup | Haiku · medium |

After a failed delivery: one step up, effort first (up to high, the cache is kept), then the next model (Haiku → Sonnet → Opus → Fable). Models you do not allow give their place to the nearest one allowed.

### App performance

Share of one CPU core, measured on an isolated instance of the app on screen (`npm run ui -- --show`), 3 runs of 20 s each; the first row is real use.

| What | Measured |
|---|---|
| Whole app, real use (11 min, several workers busy, 12 cores) | about **4.8 %** of the machine |
| 3 of 6 workers busy, window focused | 34.1 % → **23.6 %** after drawing every mascot on one 24 fps grid |
| Same, window in the background | 20.9 % → **14.2 %** (mascots at 8 fps) |
| 8 workers and the master busy, window focused, December decor (3 runs of 3 s, nested 144 Hz compositor) | 45 → **14** window redraws a second, page 18 % → **10 %**, GPU process 17 % → **9 %**, after moving everything on one shared beat |
| Reduced motion, 3 busy workers | about **0.5 %** (mascots still) |
| Hidden or minimized window | nothing is drawn; live replies refresh once a second while unfocused |

## Updating

AI Box checks this repository at start and every few hours. When `main` has something new, an **Update** button appears: it fast-forwards your checkout, installs dependencies, rebuilds and restarts, and puts the previous version back if anything fails. It waits for running work, and touches nothing if the checkout has local changes or is not the official repository.

## December

<p align="center"><img src="docs/readme/christmas.webp" width="900" alt="December decor: snow falling at the top of the window, snow on the composer and a snowman under the topics"></p>

## Develop

`npm install`, then `npm start`. Before a merge: `npm run typecheck`, `npm test`, `npm run build`. `npm run ui` drives an isolated instance for UI checks ([CLAUDE.md](CLAUDE.md)). `npm run dist` builds a standalone installer that does not update itself: prefer the install above.

> [!WARNING]
> Agents act as you: they read and change files and run commands, within the permission mode you choose. Only send them into repos you trust. AI Box has no telemetry, never sees your passwords (accounts sign in through each provider's own CLI) and stores API keys encrypted by your OS.

## License

[MIT](LICENSE) · Third-party code: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

AI Box is an unofficial project, not made or endorsed by Anthropic, OpenAI, Google or DeepSeek. Their names, models and CLIs belong to them and run under their own terms; you install the CLIs and use your own access.
