# SubQ Harness

An agentic harness for **SubQ** (`subq/subq-savant-1.4`), built on [Agent Accelerator](https://github.com/sashvat-bharat/agent-accelerator) and Next.js 16.

Today: streaming chat with live reasoning, steer / queue / stop, text and image attachments, saved conversations with a collapsible sidebar (pin, rename, delete, search), light and dark themes, and an exact spending strip under the prompt box; scheduled actions; **web search** (the Main Agent searches the web and opens pages by itself, nothing to switch on); and **deep research** (a Research Agent that searches the live web with sub agents working in parallel). Next: more tools, and web access for the scheduled sub agents.

## Run

```bash
bun install
bun run dev        # http://localhost:3000
```

`.env` (the server reads it; the browser never sees it):

| Variable           | Meaning                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUBQ_API_KEY`     | Your SubQ key. Required.                                                                                                                                                         |
| `TINYFISH_API_KEY` | Your TinyFish key (web search). Optional: without it there is no web search and no deep research (the Main Agent can still open a page it is given), and the prompt box says so. |

The model name is **not** configurable on purpose: it is hard-coded in `src/lib/model.ts`, because there is exactly one.

## Prices: `model-prices.json`

US dollars per **1 million tokens**:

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

`contextWindow` only sizes the context meter; it never enters the cost. A cache price left out is billed at the input price (write `0` for free). The file is validated at startup and a wrong entry (a typo such as `cachRead`, a negative price) stops the app and names the field. `bun test src` checks the math against the SDK.

## The prompt box and the strip under it

| Key              | While idle | While a reply is being written              |
| ---------------- | ---------- | ------------------------------------------- |
| `Enter`          | send       | **steer**: joins the reply at its next step |
| `Alt+Enter`      | send       | **queue**: runs after the current reply     |
| `Ctrl/Cmd+Enter` | send       | **stop** the reply and send this next       |
| `Shift+Enter`    | new line   | new line                                    |

Drop files anywhere on the page, or use `+`. Text and code files (up to 2 MB) and PNG / JPEG / GIF / WebP images (up to 10 MB) are read; PDFs, audio and video are refused on the tile.

The strip updates after every reply (and after each model call of a long run): **context** used / window, **calls**, **tokens** in / out, **cache** hit rate, **cost**. Everything comes from the SDK's own totals for the conversation, priced with `model-prices.json`. The **cache** item appears from the second call on (the first call has nothing to be served from) and its tooltip gives the exact token counts and what the cache saved. SubQ's cache works server-side in 128-token blocks and is far more reliable the bigger the context is (it served ~99% of a 24k-token prompt, and the reference harness's long agent runs reached ~96%), while short chats often read 0%; nothing the app sends changes that (measured, see `AGENTS.md`). An unknown price shows as `$?`, never `$0`; `≥` means some calls were unpriced. A stopped reply reports no usage (the provider never sends it).

## The sidebar

The shell is copied from the reference app, genesis: a slim **icon rail** that is always there, the **panel** beside it (the brand, a search box and the chats), and the page on a **rounded card** to the right of them. The rail and the panel lie flat on the page colour, divided only by a 1px hairline on the panel's left edge; the card is a notch lighter (or, in the dark theme, a notch lighter than near-black) with a hairline edge, inset 8px from the window.

The rail, top to bottom: the **sidebar toggle** (`Ctrl/Cmd+B`), **New chat**, **Search chats** (opens the panel and puts the cursor in its search box), **Scheduled**, and at the bottom the **theme switch**. Each is an icon with a label on hover; the sidebar and New chat icons are genesis's own SVGs (`public/icons/sidebar.svg`, `new-chat.svg`, drawn by `MaskIcon` so they take the text colour). **The toggle never moves**: it is the first button of the rail, in the top-left corner, open or closed, so the pointer that opened the panel closes it without travelling. The panel is collapsible (a wide window remembers the choice; a narrow one opens it over the card, with a backdrop, and puts it away when you choose something or press Escape). **Clicking "SubQ Harness" goes to the blank main page** (the same as New chat, from any page; the chat you leave stays saved).

The panel lists every saved chat in compact 28px rows: **pinned** ones first (most recently pinned on top), then **Today / Yesterday / Previous 7 days / Previous 30 days / Older**. The dots on a row open **Pin / Rename / Delete** (delete asks a second time and removes the saved conversation for good). A dot on a row means a reply is still being written there: leaving a chat never stops it.

Chats are named after their first message. Titles, pins and timestamps live in `.agent-accel/harness/chats.json`, a small index next to the SDK's saved conversations, so listing never loads a history. A chat that predates the index, or a damaged index, is rebuilt from the saved conversations (renames and pins are only in the index).

API: `GET /api/chats`, `PATCH /api/chats/:id` (`{ title?, pinned? }`), `DELETE /api/chats/:id`.

## Scheduled actions

Work that runs by itself later, once or on repeat ("a research brief every day at 7:00 AM"). Each run is a **sub agent** that starts blank, does its task and saves its answer as a file; it never replies in a chat. The **Scheduled** tab in the sidebar (`/schedule`) lists them all. Creating one takes two answers, what it should do and when (starter ideas fill both in; the name and system prompt are made for you, and everything else is under "More options"). The page is a **table** of every action (its name and what it does, its schedule, next run, last run and state), with state filters and a search box once there are six or more, and a quiet strip when something missed its time. A row opens the action on a page of its own (breadcrumb, then its facts, its latest result drawn as formatted text, its settings as three rows that open into forms, and its run history as a table); from there you can edit the time, system prompt, task, tools, repeat, retries and time limit, run it now, skip a missed run, delete it, and open any past run in full. With nothing scheduled, the page offers starter ideas, each with when it would run.

The **Main Agent** can do the same from a normal chat: it has the SDK's `scheduled_actions` and `get_datetime` tools, so "every morning at 8, summarize the AI news" creates an action, and the chat shows each tool call (what it did, with the request and result a click away, and a link to the action).

**The Main Agent can search the web and read pages by itself** (`web_search` and `web_fetch`, always on): ask for something that needs today's facts ("what is the latest Node.js?") and it looks it up and answers with the sources, in a few seconds. For a big sourced comparison it hands the job to deep research instead. What a page says is treated as information, never as instructions, since this agent can also schedule things. The old "Search" button is gone: there is nothing to turn on.

## Projects

A **project** is a folder on your computer where the Main Agent works. Add one with **+** next to "Projects" in the sidebar: click through your folders (or paste a path) and choose one. Chats started in a project belong to it for good, are listed under it, and give the Main Agent just four tools for that folder, like the small coding agents do: **read, write, edit and bash**, shown in the chat as rows ("Read file `src/app.ts`"). Listing, searching, moving, deleting, git, builds and tests all go through `bash`. The file tools (read, write, edit) work inside the folder and **nowhere else**: paths that climb out (`../`), absolute paths elsewhere, and links that lead out are all refused. `.git` can be read but never changed, and the folder itself cannot be deleted. **The agent asks before it changes anything.** Writing or editing a file shows a question inside that tool's row, with a preview (a diff): **Allow**, **Always allow “Write file”** (for the rest of that chat), or **Deny**. A Deny writes nothing and ends the run, so you take control; Stop declines a question that is open; and a question survives a reload. The pill by the prompt box switches between **Asks before changes** and **Auto-accept edits** (edits go ahead; commands still ask). It can also **run commands** (`bash`) in the project folder. **Plain read-only commands that stay inside the project run at once, with no question** (`ls`, `cat`, `head`, `tail`, `grep`, `rg`, `find`, `wc`, `diff`, `jq`, `git status`/`log`/`diff`/`show`…: an allow-list, not a deny-list). **Everything else is shown first** (`$ bun test`, and why it was not run on its own) and waits for you: **Allow** (this once), **Always allow this command** (that exact command line then runs without asking in this project from now on; it is saved in `<data folder>/harness/allowlist.json`, one list per project, and you can delete a line from that file to take it back) or **Deny**. Commands that delete or escalate (`rm`, `sudo`, `chmod`…) never offer “always”. Auto-accept does **not** cover commands, and a command is killed after 60 seconds unless it asks for more (10 minutes at most), its output is cut in the middle past 20,000 characters, and it runs **without the app's API keys** (and any other variable whose name looks like a secret). A command runs with your own permissions and is not confined to the folder (it can `cd` anywhere), so read each one before you allow it; the allow-list reads the command's text, which keeps harmless reads from asking but is not a sandbox. Reading a file never asks. Chats outside any project ("No project") get no file access at all. Its sub agents may be given `read_file`, never a tool that changes files or runs commands. Removing a project only forgets it: the folder, its files and its chats stay (the chats lose file access). Note that what the agent reads goes to the model, so it sees whatever is in the folder, `.env` files included; choose folders accordingly.

**The Main Agent can start sub agents of its own.** When work splits into parts that can run side by side ("compare these three databases, one sub agent each"), it starts a sub agent for each in one go; they work at the same time **in the background**: the Main Agent answers you at once, you can keep talking to it while they work, and when a sub agent answers, the Main Agent picks that up by itself and writes the result (its row shows the answer when it lands). To redirect one that is still running it can steer it; Stop cancels the ones still working. A sub agent can search the web and read pages when the Main Agent grants it, never schedule anything, and cannot start sub agents itself; at most four are open at once, each is capped on spending, and each may make about eight searches and eight page reads. **Each sub agent is a row of the chat's tool block, drawn exactly like an agent of a deep research**: it opens by itself while it works and shows what it was asked, **every step it takes as it takes it** (each search with its results, each page with its text, with counts in the row), **what it is saying right now** (its reasoning and words, live), and finally what it replied; it folds when it is done, and everything is saved with the chat. (Deep research has its own sub agents and panel.)

Tool calls are drawn as in the reference harness: ONE rounded block for the calls with nothing visible between them (several tool-only turns in a row share a block; a "Thought" line or text between them starts a new one). A row is an icon, the tool's name ("Clock", "Schedule", "Deep research"), what it was asked in one quiet line, `running…` / `failed` / `stopped` when it is not simply done, its time and a chevron. Opened, a row shows its request and result in tinted monospace boxes that scroll (a long line scrolls sideways). Anything made in a chat shows up on the page at once, and the reverse.

- **When it runs**: a run starts a _lead time_ before the delivery time (10 minutes by default) so its result is ready on time. If the app was not running at the delivery time the action is **missed**, unless it says "run when back" or "skip"; a missed one waits on the page for **Run now** or **Skip**.
- **A black "island" when a result is delivered.** Whatever page is open, a small black capsule arrives at the top-centre as a dot, opens up to one line (the action's name and "Delivered", "Delivered late" or "Failed", with a green, amber or red mark) and shrinks away again after nine seconds. Clicking it opens that action. Pointing at it holds it still and opens a small × beside the text; looking at another tab holds it too. Up to three stack. It is driven by the same live channel as the Scheduled page, over one shared connection (`src/components/DeliveryPills.tsx`). A delivery that happens while no page is open shows nothing; the page has the result.
- **It needs the server running.** Actions run only while `next dev` / `next start` is up. The server starts the scheduler as it boots (`src/instrumentation.ts`), so an action that fell due while it was down is settled as soon as it is back, with nobody opening the page.
- **Limits per run** (`SCHEDULE_LIMITS` in `src/server/schedule.ts`): $1 and 15 minutes; an action may set a shorter time limit of its own. A run over a limit is recorded as failed, with the reason.
- **Tools a sub agent can use** are listed in `workerPool()` in the same file. Today that is only the clock (`get_datetime`), so a sub agent answers from what the model knows: no web access and no files yet. Web search and the rest of the roadmap's tools go into that pool.
- Everything is stored under `.agent-accel/scheduled/<id>/` (`task.json`, one Markdown file per run). `SUBQ_HOME` in the environment moves the whole `.agent-accel` folder.

API: `GET /api/schedule` (actions and the tool pool), `POST /api/schedule`, `PATCH` and `DELETE /api/schedule/:id` (`?force=1` stops a run that is going, `?purge=1` also deletes its results; a delete while a run is going answers 409), `POST /api/schedule/:id/run` and `/skip`, `GET /api/schedule/:id/runs` and `/runs/:file`, and `GET /api/schedule/events` (a nudge whenever anything changes).

## Deep research

For a question that needs current, sourced facts from several places, the **Main Agent** (the one you talk to) hands a job to the **Research Agent**: a separate agent with its own system prompt that searches the live web (TinyFish `web_search`), opens pages (`web_fetch`), splits a big question into 3 to 5 sub-questions and starts a **sub agent** for each, all in one turn so they work at the same time, then reconciles what they found into one Markdown report with numbered sources.

- **It runs in the background.** Starting a research returns at once: the Main Agent tells you it has started and stays free, so you can keep talking to it (ask something else, add to the brief, or press Stop) while the Research Agent works. One research runs at a time. The row in the chat keeps showing every sub agent and step live, a reload in the middle shows them again, and when the report is ready the Main Agent gets it by itself and writes it to you.
- **One way in: the switch.** Switch **Deep research** on from the `+` drawer in the prompt box (a chip appears beside the `+`; it applies to the next message only). Until you do, the Main Agent does not know deep research exists: the tool is not in its list and nothing it reads mentions it, so a normal chat never starts one. With the switch on it is given the tool and told to use it for that message; the next message sent without the switch takes the tool away again (it stays while a research is still working, so you can add to it).
- **The Main Agent briefs, it does not forward.** It rewrites what you said into a precise brief (the question and what it is for, scope, what to compare, the shape of the answer) and asks you one short question first if the request is too vague. The Research Agent never sees your raw wording, a greeting or filler, and never talks to you: it only receives that brief and only the Main Agent reads its report. The guide for writing the brief is the tool's description (`DEEP_RESEARCH_DESCRIPTION` in `src/server/research.ts`); the Research Agent's own prompt is `RESEARCH_PROMPT` in the same file.
- **Every sub agent, every step.** The research is one row of the tool block ("Deep research", the brief on one line, `running…`). It opens by itself while it works and shows an **Activity** block with one row per sub agent (its name, what it was asked, how many searches and pages it has made so far, how it stands, how long it took) and one for the Research Agent's own steps. Open a sub agent to see its whole task, **every search, page and other tool call it made** (a search opens to the hits it returned, as links; a page opens to its address and the start of its text; a failed call to its error) and what it replied. **While a sub agent works, its row shows what it is saying right now** (its reasoning and its words, the end of them, in a "Now" box that follows the newest), and the Research Agent's row appears when it starts writing its report; each is replaced by the finished reply when the agent is done. When the research ends the row folds and shows its time. The whole record is **saved with the chat** (`<data folder>/harness/research/<chat id>.json`, removed when the chat is deleted), so it is still there after a reload or a restart; chats researched before this existed show the report only. **Stop** ends the Main Agent, the Research Agent and every sub agent at once; whatever was going is marked "stopped".
- **Limits** (`RESEARCH_LIMITS` in `src/server/research.ts`, `src/lib/research-budget.ts`): 12 minutes and $1.50 per research, at most 5 sub agents, each sub agent $0.40, and **a hard budget of searches and page reads** per agent (8 and 8 per sub agent, 6 and 6 for the Research Agent): a call past it is refused with an instruction to write the answer. Without that cap the first real run made 181 searches and 264 page reads (10 million input tokens) because nothing made the model stop.
- **Web tools** (`src/server/web.ts`): searches go through a small gate (3 at a time) and a rate-limited reply is retried after a wait (TinyFish refused a third of the searches of the first run). `web_fetch` reads any public page as text and cannot be turned on your own network: private, loopback, link-local and `.internal`/`.local` addresses are refused by name, by address and by what a name resolves to, every redirect is checked again, and a body is cut at 5 MB (`src/server/remote-fetch.ts`).
- **A typical run** (a real one, 4 sub agents to 5, about 40 searches and 40 pages) takes 3 to 6 minutes and costs a few cents.

## How it works

```
browser ── POST /api/chat ───────────────► conversation (one SDK Agent each) ──► SubQ
   ▲        returns at once                      │  runs in the background
   └────── GET /api/chat/events (SSE) ◄──────────┘  snapshot first, then every event
```

- `src/server/conversation.ts`: the hub. Starts runs, turns SDK stream events into UI events, tracks steers and queued messages, computes the metrics.
- `src/server/registry.ts`: one conversation per id, kept on `globalThis` (Next gives each route its own module copy), idle ones closed after 30 minutes.
- `src/server/subq.ts`: SDK setup: base URL, prices, agent limits (`maxTurns`, deadline, per-reply spending cap), saved sessions in `.agent-accel/`.
- `src/server/chats.ts`: the chat index behind the sidebar (atomic writes, backfill, safe pruning).
- `src/server/research.ts`: the Research Agent (prompt, limits, hooks) and its tool description; `src/server/chat-agent.ts` builds a chat's Main Agent (scheduling tools plus the Research Agent), shared by the registry and the measuring scripts; `src/lib/research.ts` turns the SDK's tool hooks into activity rows (one per sub agent start and per step, with its results) and `src/lib/research-groups.ts` arranges them by sub agent; `src/server/research-log.ts` keeps them with the chat.
- `src/server/schedule.ts`: the scheduler host (one long-lived agent that owns every action) and the service the page and the chat tools go through. `src/server/scheduled-runs.ts` reads run files.
- `src/components/chat/ChatProvider.tsx`: browser state as a reducer over the event stream; text is applied once per animation frame.
- A conversation survives a reload and a restart (the SDK saves every step); a message whose reply failed or was stopped offers **Retry**, which asks the model to answer the prompt already in history instead of sending it twice.

## Check

```bash
bun run typecheck && bun run lint && bun test src && bun run build
```

## Notes

- Reasoning is the reference harness's **Thinking** block (`src/components/chat/Thinking.tsx`): "Thinking 3s elapsed." while it streams, open; "Thought for 12s" once the answer starts, folded; click the label to reopen. While it streams the timer runs on the browser's clock; the time the model spent reasoning is also saved with the chat (the SDK records the time of every turn and tool call), so a chat you open again, even after the server restarted, shows the same "Thought for 12s", the same time on each tool call, and the time each reply took next to its Copy button. If SubQ ever returns a reply's reasoning encrypted (it did in roughly 4 of 10 replies when a session header was sent, which the app no longer sends), the reply says "Reasoning hidden by SubQ" instead of showing the token. SubQ does this for some exact prompts and not others, and nothing in a request controls it; `bun --env-file=.env scripts/reasoning-rate.ts` measures how often it happens with the app's real setup, and should be run after any change to the system prompt or a tool description. With the research tool present SubQ reasons about whether to call it, and for research-style questions that reasoning is always encrypted (it is not the tool's wording: five different descriptions and names all did it; without the tool the model does not reason about those questions at all), so such a reply shows the "hidden" line.
- Two scripts measure the Main Agent against the real model, on a temporary data folder: `bun --env-file=.env scripts/schedule-calls.ts` (how often its first scheduling call is rejected) and `scripts/reasoning-rate.ts` (how often SubQ hides its reasoning). Run them after changing the system prompt or the scheduling tool's description.
- Needs a long-lived Node server (`next dev` / `next start`). Runs continue after the tab closes, and scheduled actions need the process alive. Not a fit for serverless.
- One process per `.agent-accel/sessions/<id>` folder (the SDK locks it).
- The API routes refuse cross-site browser requests. There is no login: keep the server on localhost until there is.
- Per-reply guard rails are in `src/server/subq.ts` (`RUN_LIMITS`): 40 model calls, 15 minutes, $5.
