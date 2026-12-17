# SubQ Harness

A chat app and agent harness for **SubQ** (`subq/subq-savant-1.4`), the model from [Subquadratic](https://subq.ai/). It is built on [Agent Accelerator](https://github.com/sashvat-bharat/agent-accelerator) and Next.js 16, it runs on your own machine, and it talks to exactly one model.

It is unofficial: Subquadratic did not make or endorse it. It was built for the [Contextmaxxing Competition](https://subq.ai/contextmax).

## What it does

- **Chat.** Replies and reasoning stream in live. Attach text, code and images. While a reply is being written you can steer it, queue a message or stop it. Chats are saved, with a sidebar to pin, rename, search and delete them.
- **Exact cost.** A strip under the prompt box shows context used, calls, tokens, cache hit rate and cost, priced from `model-prices.json`.
- **Web search.** The Main Agent (the agent you talk to) searches the web and reads pages on its own. Nothing to switch on.
- **Sub agents.** It can start up to four sub agents that work in the background while you keep talking to it.
- **Code mode.** A persistent JavaScript REPL for jobs with many lookups: it calls the web and file tools as functions, keeps the pages in variables and looks only at a small result. It can also read this computer's files, read-only, with secrets hidden. It runs in a sandbox where one exists (Linux with `bubblewrap`), and asks you first where it does not.
- **Deep research.** A switch in the prompt box hands a brief to a Research Agent. It works with its own sub agents in the background and comes back with a report that cites its sources.
- **Scheduled actions.** "Every morning at 8, summarize the AI news": work that runs later, once or on repeat, and delivers a result.
- **Projects.** Point the agent at a folder on your computer. It gets `read_file`, `write_file`, `edit_file` and `bash`, and it asks before it changes anything.

Not yet: PDF, audio or video attachments, and web access for scheduled sub agents.

## Quick start

```bash
bun install
cp .env.example .env     # then put your keys in .env
bun run dev              # http://localhost:3000
```

For a production-style run use `bun run build && bun run start`.

It needs a long-lived Node server (`next dev` or `next start`). Runs continue after you close the tab and scheduled actions need the process alive, so it does not fit serverless hosting.

### Configuration

The server reads `.env`. The browser never sees a key.

| Variable                  | Meaning                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUBQ_API_KEY`            | Your SubQ key. Required.                                                                                                                                              |
| `TINYFISH_API_KEY`        | Your TinyFish key, used for web search. Optional: without it there is no web search and no deep research. The Main Agent can still open a page it is given.           |
| `SUBQ_HOME`               | Where saved chats, scheduled actions and settings live. Default: `.agent-accel` in the folder the server starts in.                                                   |
| `SUBQ_MAX_REQUESTS`       | How many model requests one process keeps in flight at once (1 to 64). Default 6. SubQ itself allows 10 in progress at a time.                                        |
| `SUBQ_REQUEST_TIMEOUT_MS` | Raises the SDK's 5-minute ceiling on a single model request. The app does not set it, so a chat reply is still cut at 5 minutes per request. The GPQA script sets it. |

The model name is **not** configurable on purpose. It is hard-coded in `src/lib/model.ts`, because there is only one.

### Prices

`model-prices.json` holds US dollars per **1 million tokens**:

```json
{
  "subq/subq-savant-1.4": {
    "input": 0.1,
    "output": 0.5,
    "cacheRead": 0.01,
    "cacheWrite": 0,
    "contextWindow": 4000000
  }
}
```

`contextWindow` only sizes the context meter and never enters the cost. A cache price left out is billed at the input price (write `0` for free). The file is checked at startup: a typo such as `cachRead` or a negative price stops the app and names the field.

## Using it

### The prompt box

| Key              | While idle | While a reply is being written              |
| ---------------- | ---------- | ------------------------------------------- |
| `Enter`          | send       | **steer**: joins the reply at its next step |
| `Alt+Enter`      | send       | **queue**: runs after the current reply     |
| `Ctrl/Cmd+Enter` | send       | **stop** the reply and send this next       |
| `Shift+Enter`    | new line   | new line                                    |

Drop files anywhere on the page, or use `+`. Text and code files (up to 2 MB) and PNG, JPEG, GIF and WebP images (up to 10 MB) are read. PDFs, audio and video are refused.

The strip under the box updates after every reply and after each model call of a long run:

- **context** used out of the window, **calls**, **tokens** in and out, **cache** hit rate and **cost**, all from the SDK's own totals for the chat, priced with `model-prices.json`.
- The cache item appears from the second call on, and its tooltip gives the exact token counts and what the cache saved. SubQ's cache works server-side in 128-token blocks and gets more reliable the bigger the context is. It served about 99% of a 24k-token prompt, while short chats often read 0%. Nothing the app sends changes that.
- An unknown price shows as `$?`, never `$0`, and `≥` means some calls were unpriced. A stopped reply reports no usage, because the provider never sends it.

Reasoning shows above the answer: "Thinking 3s elapsed." while it streams, "Thought for 12s" once the answer starts. How long each reply, each thought and each tool call took is saved with the chat, so reopening it later, even after a server restart, shows the same times.

### Chats and the sidebar

- A slim icon rail is always there: the sidebar toggle (`Ctrl/Cmd+B`), New chat, Search chats, Scheduled, and, at the bottom, Settings and the theme switch. Clicking "SubQ Harness" goes to a blank chat. There are light and dark themes.
- The panel lists every saved chat, pinned ones first, then Today, Yesterday, Previous 7 days, Previous 30 days and Older. The dots on a row open Pin, Rename and Delete. Delete asks you to confirm, then removes the saved conversation for good.
- A dot on a row means a reply is still being written there. Leaving a chat never stops it.
- Chats are named after their first message. On a narrow window the panel opens over the page and Escape closes it.
- Titles, pins and times live in `.agent-accel/harness/chats.json`, a small index next to the SDK's saved conversations. If it is missing or damaged it is rebuilt from the conversations (renames and pins are only in the index).

### The system prompt

The Main Agent's system prompt is the file [`SYSTEM-PROMPT.md`](SYSTEM-PROMPT.md) at the project root, and **the whole text of that file is the prompt**: nothing is added to it, and there is no other copy in the code. Edit it and the next message in any chat (one that is already open too) uses the new text, with no restart.

- Because all of it is sent to the model, keep the file to the prompt itself: a title or a note to yourself would be sent too. Only the blank space at the very end is dropped.
- Keep it short, and put guidance about a tool in that tool's own description. SubQ decides whether to show its reasoning from the exact prompt text, and a long prompt made some kinds of messages come back with the reasoning hidden. After any edit, run `bun --env-file=.env scripts/reasoning-rate.ts` to see whether that moved.
- If the file is missing or empty when a chat starts, the chat fails with a message saying so. If it breaks while a chat is open (a half-saved edit), that chat keeps the last good prompt until the file is fixed.
- Sub agents, the Research Agent and scheduled actions have their own instructions; this file is only the Main Agent's.

**Writing your own prompt in the app.** The **Settings** gear at the bottom of the rail opens a card; its **System prompt** tab shows the prompt in use. Change it and press **Save** (or `Ctrl/Cmd+Enter`): the next message in every chat, open ones too, uses it, with no restart. **`SYSTEM-PROMPT.md` is never written by the app and stays the default.** Your prompt is saved in a file of its own, `<data folder>/harness/system-prompt.md` (`.agent-accel/harness/system-prompt.md` by default), which git ignores. **Reset to default system prompt** asks, then deletes that file, and `SYSTEM-PROMPT.md` is the prompt again.

- While your file exists it is the prompt, and editing `SYSTEM-PROMPT.md` changes nothing in the app until you reset. The card says which one is in use.
- A prompt can have up to 20,000 characters and cannot be empty (use Reset to go back). Saving the default's own words is the same as the default: nothing is kept apart, so a later edit of `SYSTEM-PROMPT.md` still counts.
- If your file is emptied or broken by hand, the default is used and the card says why. If `SYSTEM-PROMPT.md` itself is missing, Reset refuses and keeps your prompt, since it would be the only one.
- The scripts (`reasoning-rate`, the GPQA check) use a data folder of their own, so they measure the default prompt unless you point `SUBQ_HOME` at a folder that holds yours. The note above about reasoning applies to your own prompt too.

### Web search

The Main Agent has `web_search` and `web_fetch` in every chat. Ask for something that needs today's facts ("what is the latest Node.js?") and it looks it up and answers with sources, usually in a few seconds. For a big sourced comparison it can hand the job to deep research instead.

- What a page says is treated as information, never as instructions, because this same agent can also schedule things.
- `web_fetch` reads public pages as text. It refuses private, loopback, link-local and `.internal` or `.local` addresses (by name, by address and by what a name resolves to), checks every redirect again, and cuts a page at 5 MB.
- Searches go through a small gate (3 at a time) and a rate-limited reply is retried after a wait.

### Code mode

For jobs with many tool calls and lots of data that the model does not need to read ("open the pricing pages of these five products and pull out each free tier"), the Main Agent has a **REPL**: it writes code, and what it defines stays for its next calls, like a notebook. It calls `tools.web_search(...)`, `tools.web_fetch(...)` (and `tools.read_file(...)` in a project) as functions, runs them in parallel, keeps the pages in variables, filters them in code and looks at a few lines. The pages never become tokens.

- **Like a REPL.** Variables, functions and imports stay between calls, the value of the last expression is shown (no `return` needed), top-level `await` and TypeScript work, and an error leaves the session alive. A call that ends by declaring something (`const pages = await …`) shows what was defined (`pages: Array(12)`), never the data. `reset: true` starts over.
- **It runs on Bun, in its own process.** `bun` has to be on the server's PATH (or in `~/.bun/bin`); without it the tool is not offered. A call gets 120 s (up to 10 minutes on request) and 60 tool calls. A call that runs longer cannot be interrupted, so its session is killed; the next call starts a new one and is told so. A session also ends after 10 idle minutes and when the chat closes.
- **Two sessions, each with its own variables.** The default one has the web tools (and `read_file`, its way into the project) and no file of yours. With `files: true` the Main Agent gets **a read-only view of this computer's files**: it can read any file the server can, change nothing, has no network, and starts in the project folder (or your home folder). Secret places are hidden and answer "permission denied": `~/.ssh`, `~/.gnupg`, cloud and browser profiles, `.env` files of the server and the project, this app's own data folder (the list is `HIDDEN_IN_HOME` in `src/server/sandbox.ts`; a secret kept anywhere else is readable, so extend it if you keep some). The web tools are not in that session, so a program that sees your files cannot send them anywhere.
- **The sandbox is `bubblewrap` on Linux.** No network, no environment variables of yours (none of the API keys), the system read-only, an empty scratch folder limited to 256 MB and 4 GB of address space. In the files view a seccomp filter also closes Unix sockets: a read-only mount does not stop a program from connecting to your `gpg-agent`, Docker or tmux, and the filter does. The only way out is the tools: the server runs them, so the TinyFish key never enters the program.
- **Where there is no sandbox you are asked first.** On macOS and Windows, on a Linux without `bubblewrap` (`sudo apt install bubblewrap` fixes that), or where the system forbids the namespaces it needs, a card says why and shows the code. **Allow** runs it as a plain process with your own access; **Always allow in this chat** does it for the rest of the chat; **Deny** ends the run. Auto-accept does not cover it, and a result says "(not sandboxed)" when it ran that way. The file view needs the sandbox: without it the model is told to use `read_file` instead.
- **Only tools that change nothing.** Not scheduling, not `write_file`, `edit_file` or `bash` (those ask one call at a time, and a program making thirty would defeat that), and sub agents have no code mode.

### Sub agents

When work splits into parts that can run side by side ("compare these three databases, one sub agent each"), the Main Agent starts a sub agent for each at once.

- They run **in the background**. The Main Agent answers you right away, you can keep talking to it, and when a sub agent finishes the Main Agent picks the answer up and writes the result. It can steer one that is still running, and Stop cancels them.
- At most four are open at once. Each is capped at about eight searches, eight page reads and $0.40. A sub agent can search the web and read pages when the Main Agent allows it. It never schedules anything and cannot start sub agents of its own.
- Each sub agent is a row in the chat that opens while it works: what it was asked, every step as it happens (each search with its results, each page with its text), what it is saying right now, and finally its reply. It folds when it is done, and everything is saved with the chat.

### Deep research

For a question that needs current, sourced facts from several places, the Main Agent hands a brief to the **Research Agent**. That agent searches the web, opens pages, splits a big question into 3 to 5 sub-questions and starts a sub agent for each, all in one turn. It then reconciles what they found into one Markdown report with numbered sources.

- **How to start it.** Switch **Deep research** on from the `+` drawer in the prompt box. A chip appears beside the `+`, and it applies to your next message only. Until you switch it on, the Main Agent does not know deep research exists: the tool is not in its list and nothing it reads mentions it, so a normal chat never starts one.
- **The Main Agent briefs, it does not forward.** It rewrites what you said into a precise brief (the question, what it is for, scope, what to compare, the shape of the answer) and asks you one short question first if the request is too vague. The Research Agent never sees your raw wording and never talks to you.
- **It runs in the background.** Starting a research returns at once. You can ask something else, add to the brief, or press Stop while it works. One research runs at a time. When the report is ready the Main Agent gets it and writes it to you.
- **You see all of it.** The chat row opens while it works and shows one entry per sub agent: its task, how many searches and pages it has made, every search (with the hits it returned), every page (with the start of its text), and what it is saying right now. A reload in the middle shows the same thing again. The record is saved with the chat in `<data folder>/harness/research/<chat id>.json` and removed when the chat is deleted. Stop ends the Main Agent, the Research Agent and every sub agent at once.
- **Limits.** No time limit (a research runs until its report is written), $1.50 per research, at most 5 sub agents, $0.40 for each sub agent, and a hard budget of searches and page reads (8 and 8 per sub agent, 6 and 6 for the Research Agent). A call past the budget is refused with an instruction to write the answer. Without that, the first real run made 181 searches and 264 page reads (10 million input tokens), because nothing made the model stop.
- **A typical run** (4 to 5 sub agents, about 40 searches and 40 pages) takes about 9 to 14 minutes (measured: 8.6, 11.6 and 12.5+ minutes) and costs 5 to 7 cents. The footer of the report says how long the whole research took ("Worked for 10m 51s"), not only the last turn; the reply that started it keeps its own few seconds. The "Deep research" row says it too, next to its counts, once the research has answered (a sub agent's row does the same with its own time), and shows the same figure after a reload.

### Scheduled actions

Work that runs by itself later, once or on repeat ("a research brief every day at 7:00 AM"). Each run is a **sub agent** that starts blank, does its task and saves its answer as a Markdown file. It never replies in a chat.

- **Making one.** Ask the Main Agent in a normal chat ("every morning at 8, summarize the AI news") or use the **Scheduled** page. The page needs two answers, what it should do and when. Starter ideas fill both in, and everything else is under "More options".
- **The page** is a table of every action with its schedule, next run, last run and state, with filters and search once there are six or more. A row opens the action: its latest result, its settings and its run history. From there you can edit it, run it now, skip a missed run, delete it, and open any past run in full.
- **When it runs.** A run starts a lead time before the delivery time (10 minutes by default) so the result is ready on time. If the app was not running at the delivery time the action is **missed**, unless it says "run when back" or "skip". A missed one waits on the page for **Run now** or **Skip**.
- **Delivery.** Whatever page is open, a small black capsule arrives at the top centre ("Delivered", "Delivered late" or "Failed"). Clicking it opens that action. Up to three stack, and it holds still while you point at it.
- **It needs the server running.** The scheduler starts when the server boots, so an action that fell due while it was down is settled as soon as it is back.
- **Limits.** $1 and 15 minutes per run (an action can set a shorter limit of its own). A run over a limit is recorded as failed, with the reason.
- **Tools.** A scheduled sub agent has only the clock (`get_datetime`) for now: no web access and no files. It answers from what the model knows.
- **Where it is stored.** `.agent-accel/scheduled/<id>/`: `task.json` and one Markdown file per run.

### Projects

A **project** is a folder on your computer where the Main Agent works. The sidebar has a switch between **Agentic Chat** (chats that are not tied to a folder) and **Agentic Project** (chats that work in one). On the Project side the folders are listed under "Projects": add one with **+** (click through your folders or paste a path), or switch to Agentic Project with none yet and it asks for a folder. The switch goes back to the project you were in. Chats started in a project belong to it for good and are listed under it; moving the switch or picking another project starts a new chat. An Agentic Chat has no file tools at all.

In a project the Main Agent gets four tools, like the small coding agents do: `read_file`, `write_file`, `edit_file` and `bash`. Listing, searching, moving, deleting, git, builds and tests all go through `bash`.

- **The file tools stay inside the folder.** Paths that climb out (`../`), absolute paths elsewhere and links that lead out are refused. `.git` can be read but never changed. Reading a file never asks.
- **It asks before it changes a file.** Writing or editing shows a question inside that tool's row, with a diff: **Allow**, **Always allow "Write file"** (for the rest of that chat) or **Deny**. Deny writes nothing and ends the run, so you take over. Stop declines an open question, and a question survives a reload. A pill by the prompt box switches between **Asks before changes** and **Auto-accept edits**.
- **`bash` runs from an allow-list.** Plain read-only commands that stay inside the project run at once with no question: `ls`, `cat`, `head`, `tail`, `grep`, `rg`, `find`, `wc`, `diff`, `jq`, `git status`, `git log`, `git diff`, `git show` and similar, and the plain forms of `sed` that only read (`sed -n 600,760p file`, one substitution printed to the screen); `sed -i`, `w`, `e`, `r`, `-f`, a script with `;` or braces, and any file outside the project still ask. Everything else is shown first (`$ bun test`, and why it did not run on its own) and waits for you: **Allow** (this once), **Always allow this command** or **Deny**.
- **"Always allow" remembers the words, not just the line.** A command line is taken apart at `|`, `&&`, `||` and `;`, and each command is checked on its own. What the built-in rules do not know (`xargs wc`, `bun test`, `git push`, `tree`) is saved as a permission, `command(<words>)`, in `<data folder>/harness/permissions.json` (`{ "permissions": { "allow": [...] } }`, one list for every project), so the same command in a different line runs without asking next time: after you allow `find … | xargs wc -l …` once, a different `find … | grep … | xargs wc -l …` runs on its own. The button says what it will remember (for example `command(xargs wc)`). A permission is a **prefix of words**: `command(bun test)` covers `bun test --watch` but not `bun run test`. Tools with sub-commands are taught with the sub-command (`git status` does not teach `git push`; `bun run typecheck` teaches that script only), a program the built-in rules do not know to be read-only is taught with all its words (`mv a b`), and `find`, `sort`, `cat` and the other built-in programs are never listed, since they already run on their own inside the project. **A permission never loosens what the rules refuse**: a file outside the project, `find -delete`, `sort -o` still ask whatever was taught, and when part of a line is refused for such a reason only that exact line is remembered (the older per-project list `allowlist.json` still works). Commands with `rm`, `sudo`, `chmod` and the like are never offered, and nothing that runs any code (`bash`, `node -e`, `bun -e`) or sends data out (`curl`, `ssh`) is taught as words. The list can be read and edited in **Settings → Permissions** (one entry per line, `command(bun test)`; an entry that deletes or runs any code is refused with its line number; Remove all asks first).
- **Command limits.** A command is killed after 60 seconds unless it asks for more (10 minutes at most). Its output is cut in the middle past 20,000 characters. It runs without the app's API keys and without any other variable whose name looks like a secret.
- **Sub agents** may be given `read_file`, never a tool that changes files or runs commands.
- Removing a project only forgets it. The folder, its files and its chats stay (the chats lose file access).

> **This is not a sandbox.** A command runs with your own permissions and is not confined to the folder: it can `cd` anywhere. The allow-list reads the command's text, which keeps harmless reads from asking but does not contain anything. Read each command before you allow it. Also, whatever the agent reads goes to the model, `.env` files included, so choose your folders with that in mind.

## Checking a benchmark claim (GPQA Diamond)

`scripts/gpqa.ts` runs the 198 GPQA Diamond questions through the app's own agent and compares the result with the published 92.4%.

**The data is not in this repository.** The dataset is gated and its authors ask that the questions are not published in plain text, so `evals/` is git-ignored. Make a free Hugging Face account, accept the terms at <https://huggingface.co/datasets/Idavidrein/gpqa>, and download `gpqa_diamond.csv` into `evals/data/`.

```bash
bun --env-file=.env scripts/gpqa.ts --limit 10        # a random 10 first: a few cents, a few minutes
bun --env-file=.env scripts/gpqa.ts                   # all 198, with the app's agent (its system prompt, no tools)
bun --env-file=.env scripts/gpqa.ts --raw             # the model alone, no system prompt: what does the app's prompt do to the score?
bun --env-file=.env scripts/gpqa.ts --runs 3          # three passes, the options in a different order each time
bun --env-file=.env scripts/gpqa.ts --concurrency 5   # 5 questions at once instead of one; SubQ allows 10 in progress, more gets 429s
```

- **Method.** Zero-shot "think step by step, last line `Answer: X`". Each question gets a fresh agent and the four options in a seeded random order (`--seed`, and `--runs N` uses N different orders). A reply with no clear `Answer: X` counts as wrong, and nothing is guessed.
- **Series by default.** One question at a time, in order, and the next starts only when the one before it is completely done, retries included. A failed call is retried 3 times, then counts as wrong and is reported apart.
- **Each answer is streamed.** A hard question reasons for 5 to 10 minutes, and one silent request that long gets cut by the SDK's 5-minute ceiling or dropped by the network. On the first full run 5 of 198 never finished that way. A line a minute shows how many are in flight and how long the quietest has been silent, and `--timeout 30` (minutes) caps one request.
- **Resume.** Run it again with the same `--out` file: finished questions are skipped and failed ones are retried.
- **Report.** The accuracy with a 95% interval (about ±3.7 points for 198 questions), the score by field, the letters picked, tokens, cost and time. It writes one line per question to `evals/results/` (ids, letters and numbers only, never the questions).
- **Result of one full run:** 183 of 198, **92.4%**, with a 95% interval of 87.9% to 95.4%. That matches the published figure but cannot tell 92 from 89 or 95. It cost $0.52.

## How it works

```
browser ── POST /api/chat ───────────────► conversation (one SDK Agent each) ──► SubQ
   ▲        returns at once                      │  runs in the background
   └────── GET /api/chat/events (SSE) ◄──────────┘  snapshot first, then every event
```

A run is not tied to a request: `POST /api/chat` only accepts a message, and every event goes over one SSE channel. A conversation survives a reload and a restart (the SDK saves every step). A message whose reply failed or was stopped offers **Retry**, which asks the model to answer the prompt already in history instead of sending it twice.

| Where                                                               | What it does                                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `src/server/conversation.ts`                                        | The hub: starts runs, turns SDK stream events into UI events, tracks steers and queued messages, metrics. |
| `src/server/registry.ts`                                            | One conversation per id, kept on `globalThis`. Idle ones are closed after 30 minutes.                     |
| `src/server/subq.ts`                                                | SDK setup: base URL, prices, per-reply limits, request cap, saved sessions in `.agent-accel/`.            |
| `src/server/chat-agent.ts`                                          | Builds a chat's Main Agent and its tools. Shared by the app and the scripts.                              |
| `src/server/research.ts`                                            | The Research Agent: its prompt, limits, hooks and the tool's description.                                 |
| `src/server/helpers.ts`                                             | Sub agents: what they may use and the manual the model reads.                                             |
| `src/server/schedule.ts`                                            | The scheduler host (one long-lived agent that owns every action).                                         |
| `src/server/files.ts`, `shell.ts`, `shell-rules.ts`, `approvals.ts` | The project tools, the command allow-list and the approval gate.                                          |
| `src/server/chats.ts`                                               | The chat index behind the sidebar.                                                                        |
| `src/components/chat/ChatProvider.tsx`                              | Browser state as a reducer over the event stream.                                                         |

### API

- Chat: `POST /api/chat`, `GET /api/chat/events`, `POST /api/chat/stop`, `POST /api/chat/approval`, `POST /api/chat/mode`, and `GET /api/attachment/:id`.
- Chats: `GET /api/chats`, `PATCH /api/chats/:id` (`{ title?, pinned? }`), `DELETE /api/chats/:id`.
- Projects: `GET` and `POST /api/projects`, `DELETE /api/projects/:id`, `GET /api/projects/browse`.
- Scheduled actions: `GET` and `POST /api/schedule`, `PATCH` and `DELETE /api/schedule/:id` (`?force=1` stops a run that is going, `?purge=1` also deletes its results, a delete while a run is going answers 409), `POST /api/schedule/:id/run` and `/skip`, `GET /api/schedule/:id/runs` and `/runs/:file`, and `GET /api/schedule/events`.

## Development

```bash
bun run typecheck && bun run lint && bun test src && bun run build
```

Tests run against their own temporary data folder (`bunfig.toml` preloads `src/test-setup.ts`), never your real chats.

Two scripts measure the Main Agent against the real model, on a temporary data folder. Run them after changing the system prompt or a tool's description:

- `bun --env-file=.env scripts/reasoning-rate.ts`: how often SubQ hides its reasoning.
- `bun --env-file=.env scripts/schedule-calls.ts`: how often the first scheduling call is rejected.

`AGENTS.md` has the deeper project notes (measurements, traps and the reasons behind the design) for anyone changing the code.

## Good to know

- **There is no login.** The API routes refuse cross-site browser requests, but keep the server on localhost.
- **Reasoning can come back hidden.** For some exact prompts SubQ returns its reasoning encrypted, and the reply then says "Reasoning hidden by SubQ". Nothing in a request controls it, and research-style questions are the most likely to hit it.
- **SubQ allows 10 requests in progress at a time.** Past that it answers 429 and the SDK pauses every call for 5 seconds.
- **Per-reply guard rails** are in `src/server/subq.ts` (`RUN_LIMITS`): no limit on model calls (`maxTurns: 0`), 15 minutes and $5.
- **One process per session folder.** The SDK locks `.agent-accel/sessions/<id>`.

## License

Apache 2.0. See `LICENSE`.
