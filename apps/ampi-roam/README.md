# AmPi

You run many agent sessions and return to your desk after hours away. You need to know what needs you, what ran, what it cost, and what each agent actually said. AmPi answers these questions inside Pi Roam. It keeps every answer one click from the original entry in Coding.

AmPi is one plugin, `hc.ampi`. It adds four things:

- **Six side panes beside the Coding transcript**: Rarebit, Arc, Usage, Team, Reports and Diagnostics. Open them from the **+** after a session's tabs. On a phone they appear in the session strip.
- **The AmPi app**: an Overview of your sessions with message search, and a fleet Timeline of spend. Open it from the AmPi row at the top of Coding's sidebar, or type "ampi" in ⌘K / Ctrl+K: **Open AmPi Overview** or **Open AmPi Timeline**. On a phone the row is in the sidebar drawer. With the sidebar collapsed, only ⌘K / Ctrl+K remains.
- **Composer additions in Coding**: quote-reply, report feedback as a draft, and Auto Compact: a footer figure that opens a panel with an optional working budget for compaction.
- **Three reach tools** that let agents read and message other sessions.

Every AmPi surface follows Pi Roam's text size: ⌘ + and ⌘ − (Ctrl off a Mac, with or without Shift), and ⌘ 0 to reset.

Four rules hold on every surface:

- A **request** is Pi Roam's own and waits in its Inbox. A flag, a failed run or an Arc "Needs you" is a signal to inspect. It never creates a request.
- **Delivery** means that a message reached its conversation. It says nothing about the outcome of the work.
- **Idle** is a run state. Roam records no completion signal, so AmPi never shows a session as finished.
- **Identity** is a session and a conversation. A forked conversation can inherit entries, so a citation opens the conversation that wrote the entry.

## Start

Install it as the [root README](../../README.md) says, then open AmPi from Coding's sidebar or with ⌘K. A fresh Pi has no session, so AmPi's Overview is empty and offers one link: **+ Start session**. Sign in to a model provider first (**Settings → New → Model provider**) and choose a model in **Session defaults**.

## Return to your desk: the AmPi app

The app has two pages, **Overview** and **Timeline**, and a **+ Start session** link. It opens at the place the page showed, as **Switch app** does. **← Coding**, above the pages, returns to that session in one click from either page.

**Overview** opens with a summary: how many sessions have answers you have not read, and how many have a signal that they need you. The read mark is Roam's own (`ReadAt` against the session's latest answer), so it is the same on every device. Below the summary:

- A project selector and a find field. Typing filters session and project titles at once. **Enter** searches indexed messages across every session you can read, independent of the project filter. A hit opens Coding at that conversation and entry.
- Four cards, in this order: **Needs you**, **Running now**, **Teams** and **Quiet, not marked finished**. Each row shows the run state, the title, the place and a reason, badges and the age, newest first.

A row opens the session itself in Coding, as Coding's own session list does. Rarebit places itself beside the transcript the first time you open a session on a device; on a phone the session opens on Chat with the Rarebit chip in the strip. A row with a report also has **Report ↗**, which opens the session's newest report in the Reports pane.

**Needs you** starts with the actionable Inbox requests, oldest first: up to 12 rows, then **See all in Inbox**. A request row opens Pi's own request form in place, and **Inbox ↗** opens the same request in the Inbox. The filters never hide a request. Failed runs and flags follow. Arc rows come last: a session whose saved Arcs hold open Needs-you items shows "Arc: N need you", oldest item first, with "Arc out of date" when newer messages exist. Arc rows are a model's reading, never a request. A note under the card says what the Arc count did not check, such as sessions not checked for newer messages.

A **Team** is a session whose main conversation works with subagents. The cards cover sessions active in the last 96 hours, plus sessions that are working, flagged or failed now. Older sessions stay in Coding.

**Timeline** shows one lane per Team or solo session. A band's width is the spend per hourly bucket. Controls:

- **Tokens / dollars** switch.
- **Team members merged / separated** toggle. A merged lane sums its members; the grand total stays the same.
- Window button: 96 h → 48 h → 24 h → 12 h. A drawn range shows **Custom**.
- Range brush along the bottom: drag to pan, resize or select. Arrow keys move a handle one hour (Shift: 12 hours). The brush works in the page, with no server round trip.

Each lane's second line shows its total for the range, whether it is working, and its attention: **Run failed**, **Flagged** or **new answer**, each a link to that conversation. The header shows the grand total. A click on a band opens the newest message (never a tool step) of the nearest hour that has one, in the main agent's conversation for a Team. An hour with no indexed message opens the conversation without an entry. The lane title opens the conversation at its end. The unit, Team mode and range live in the address, so Back restores them. The page reads the index once per page of 64 sessions; **Refresh** reads it again.

## Read a session: the side panes

A pane cites an entry with a Coding address (`~c/<conversation>/~entry/<n>`). A click scrolls the same transcript to that entry, so you can check every claim against the original.

Coding binds side panes to the session's main conversation. Rarebit and Arc therefore have a **Reading** switch: **Main** or one of the session's subagents. Team's **Read** switches Rarebit to that subagent.

When you open a session, AmPi warms the panes in idle time. It starts their reads ahead: Rarebit's history, the saved Arc and its Build preview, and Usage. A pane you then open reuses that read. Warming never calls a model.

- **Rarebit** shows one conversation's owner messages and agent prose, without tool noise. It opens once beside the transcript the first time you view a session on a device; after that, your layout rules. **Prev** and **Next** step to the previous or next owner message. Past the loaded page, one worker call seeks through about 1,000 entries per press. Your place stays until a match appears; a stopped seek says how far it checked, and the next press continues. **Find** searches the conversation's owner messages and agent prose, including inherited entries; it sends the term to the session's worker, not to the model. The **⋯** menu holds Details, **Copy visible prose** and the Auto Compact panel. **Copy** writes to your clipboard only. **Quote & comment** on a message offers **Copy with source** or **Preview follow-up**, which sends to the viewed conversation only after you choose **Send follow-up**.
- **Arc** shows saved chapter summaries of one conversation: a goal, current work, chapters with nested points, and Needs you. It is labelled as model interpretation. Opening Arc never calls a model. **Build** previews the scope, and one confirmation funds at most one model call. **Continue** processes the next window. **Rebuild** starts over. A failed Build keeps the previous Arc. No retry or background build runs.
- **Usage** shows this session's token and dollar spend per hour, across every conversation. It opens at 24 hours.
- **Team** lists the session's subagents and their run states. A name opens that conversation in its own tab. Idle does not mean the assignment is done.
- **Diagnostics** says whether compaction and the team work, and what to do if not. **Compaction** shows the size now, the size where the next one starts, and past compactions; open one for its cause, duration, writer, cost and summary. **Team** lists unfinished work, with the reason beside anything that is stuck. Auto Compact and the Team pane link to it. After a network failure it also says when the main agent goes on by itself, with **Stop trying**. Agents read the same report with `hc__ampi__diagnostics__read`. [diagnostics/README.md](diagnostics/README.md) states its properties.
- **Reports** lists the session's Markdown documents and HTML widgets, newest first. **Open in viewer ↗** opens Roam's own viewer. **Quote & comment** opens a review of the captured revision; **Review a file…** reviews a file from the session's folder the same way. Select a passage in **Text** or **Source**, write a comment and choose **Preview feedback**, then **Add to draft**. AmPi appends the quote, your comment, the position, the SHA-256 digest of the captured bytes and the source identity to the composer draft of the viewed conversation. Nothing is sent until you send the draft. If no composer of that conversation is open, the addition waits in page memory; closing the session view or reloading drops it. The digest identifies the reviewed revision but cannot restore an overwritten file.

Arc reuses the original AmPi chapter prompt and validator. It groups consecutive messages by topic. Only the owner with Read and Send on the conversation can build. The model is the conversation's own model, and the worker accepts only the native DeepSeek provider; use DeepSeek Flash. Only the selected Rarebit prose, the prior Arc and its weights go to the provider. An interrupted request can still cost money, so check the saved Arc before you build again.

## Write in Coding

**Quote-reply.** Select part of one transcript entry. Click **Quote** or press **q**, type an optional note, and press **Enter**. AmPi appends a Markdown quote and the note to the end of the draft. It never sends the draft. **Escape** cancels. An open note survives switching sessions but not a reload. If AmPi cannot identify the entry or the draft, it disables selection.

**Auto Compact.** A small figure at the end of the composer's footer row, after Pi Roam's own figures, shows ⟲ with the estimated context and the size where compaction starts, for example **⟲ 382K/400K**. It adds no row. A narrow composer shows only ⟲. The mark turns blue while compacting and red when a compaction failed. Unknown is not zero.

Click the figure to open the Auto Compact panel above it. **Esc** or a click outside closes it. The panel shows, each once:

- how far is left ("18K to go") with a bar, the size where compaction starts, and the estimate;
- where the setting comes from: the server default or this conversation, or that it is not applied;
- during a compaction, each task's trigger (manual, threshold or overflow) and attempt. A failure stays until a compaction writes a summary, and background compaction waits for that;
- the last installed summary, and one line for the last compaction request: whether this conversation's model wrote the summary or Pi Roam's own summarizer did, the share read from cache, and the cost;
- the settings, the server default (owner only) and **Native policy**: thresholds, reserve and **Refresh policy**, which never starts compaction.

The Rarebit pane's **⋯ → Context** shows the same panel inline, after a bar of the estimated context against the model window. Use Coding's **Compact context…** for a manual compaction.

### Working budget

A large model window lets a conversation grow far past the context that the model uses well. A working budget makes compaction start at a size you choose. The owner sets it in the panel, per conversation, or as a server default for conversations without their own choice:

- **Budget** is a working target, not a hard limit. **Compact at** is a percent of it. Native background compaction starts at the next reply at or past that size, when a valid cut exists. Blocking compaction stays at the window less its reserve. **Apply** is offered once a value changes; a note then states the cost and privacy terms.
- **The budget stays with the session** through restarts, updates and model changes, and when you archive it and bring it back. If a new model is too small for it, the panel says so and keeps it for the next model that has room.
- **Remove budget** restores the prior native setting, unless someone changed it in the meantime. **Use Pi Roam's native settings** opts one conversation out of the server default; **Use server default** opts it back in.

### Who writes the summary

Compaction is one more turn of the conversation, with or without a budget, on every model. AmPi forks the conversation and asks its own model for everything it needs to continue. The model answers with its full context and its own earlier thinking, and may call tools first if it judges that a good summary needs them. Pi Roam keeps every other step: when to compact, which recent messages stay verbatim, and where the summary goes. The conversation never waits for a background compaction. [Its design](continuity/README.md) says why.

The provider can serve almost the whole request from its prompt cache. A background compaction starts together with the next request, so only the newest step may still be uncached, depending on the provider. If the turn gives no summary, Pi Roam's own summarizer runs and the panel says so. If that fails too, background compaction waits until a manual or blocking compaction succeeds.

## Let agents reach other sessions

Every session's main conversation and its registered, unarchived subagents get three tools:

| Tool | Does | Limits |
| --- | --- | --- |
| `hc__ampi__reach__sessions` | Lists the other reachable sessions with their main conversation and subagents. | 100 sessions, newest first |
| `hc__ampi__reach__read` | Reads one page of committed entries, oldest first, as `rarebit`, `log` or `tools`. Each row cites its entry and origin. | 100 rows and 64 KiB per page; 500 entries scanned; text clipped with a visible mark |
| `hc__ampi__reach__send` | Places one attributed message in another conversation, as `followUp` or `steer`. | 16 KiB per message; 30 sends per 10 minutes from one session to another |

The tools act with the machine owner's authority, checked at every call. The target must be another live session with a model that the owner may read, and send to for a send. The recipient sees the sender as `<session title> · <Main or subagent name>`. A send with a repeated `requestId` is placed at most once. AmPi keeps a record of each send for 24 hours, so this guarantee and the rate limit hold for that window; older records are pruned. `accepted` means placed, not read or done. `uncertain` means unknown: retry with the same `requestId` or read the target. A refusal returns a code and a reason.

## Let agents check compaction and the team

| Tool | Does |
| --- | --- |
| `hc__ampi__diagnostics__read` | Reads one session's report: a verdict on compaction and on the team, the problems with what to do, the thresholds, up to ten past compactions, and up to 100 rows and 100 agents. `compaction` returns the text of one summary. |

The main agent sees its whole session, and a subagent sees itself and its own swarm. `session` names another session, under the same rules as `hc__ampi__reach__read`. Ask in words, for example "check whether compaction works in this session". A field that is missing is unknown.

## Commands end

A shell command that names no `timeout` ends after 60 minutes, and its agent is told why (Pi Roam's own `bash` waits for ever). A named timeout stands, however long. No shell command of an agent opens an editor or a pager, or lets Git ask for a password: the text stays as it is, so `git rebase --continue` goes on, `git rebase -i` and `git commit --amend` change nothing, and `git commit` without a message fails. An editor that the command names for Git is used (`GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `git -c core.editor=`). When macOS opens Pi Roam at login, commands find no program under your home folder; put `export PATH=…` in `~/.config/pi/agent-env.sh`, and every command of an agent loads it first.

## Go on after a network failure

When the main agent's run ends because a request to the model provider timed out, lost its connection or met an error on the provider's side, AmPi continues it after 2, 5 and 15 minutes, then every 15 minutes, at most 18 times in a row and 40 times in all until it answers or you write. Only time awake counts. The agent goes on from its transcript, and nobody has to have the session open. After Stop it waits until you write. A sign-in, a missing model, a refusal, a context that is too long, and any quota or limit are left to you. Diagnostics shows the next attempt, and at its foot the owner can turn this off for every session. [retry/README.md](retry/README.md) states the properties and the limits.

## Let subagents work together

Agents work in two layers: the main agent and its subagents. Subagents whose names share a prefix, such as `audit/api` and `audit/web`, form a **swarm**: they share one task ledger and can message each other. A subagent whose name has no slash is a swarm of one. A session can run several swarms at once, and separate swarms neither see nor message each other. The main agent decides the split. [swarm/README.md](swarm/README.md) states the desired properties and the reasons.

| Tool | Does |
| --- | --- |
| `hc__ampi__swarm__read` | Reads the task ledger's rows and shows which members are working. A subagent sees its own swarm; the main agent sees any or all. Goals and notes over 240 characters are clipped with a visible mark unless the row is named. |
| `hc__ampi__swarm__write` | Adds, changes or removes rows, all of them or none. |
| `hc__ampi__swarm__status` | Main agent only. Sets how often it gets the whole team's status, in minutes; 0 pauses it. |

A row is one task. It has a key, a goal, at most one owner, a state (`open`, `doing`, `blocked`, `done` or `failed`), a note, and the keys of the rows it needs first. A change names the version that it was made from, so when two agents claim one row, one gets it and the other is shown the row as it now is.

Changes deliver themselves. A row's owner hears when someone else changes it, and when the rows it needs are done. A subagent that added a row hears when it is blocked, done or failed. The main agent hears at once when a row is blocked or failed, and once when a swarm has come to rest.

While any row is unfinished, the main agent also gets the team's status every 10 minutes, or at the interval it sets, even after its run ended. Tell it in words if you want another interval. When every row is finished, nothing more is sent. If you stop the main agent, the task ledger does not start it again: what it has to say waits in the conversation until you do.

Limits to know:

- A swarm separates messages and task ledger rows, not files. All subagents of a session share its folder unless they are given another one, and its documents. This keeps work apart; it is not a security boundary. The reach tools can still carry a message through another session.
- A subagent with a restricted tools list needs `hc__ampi__swarm` in it to use the task ledger.
- Two subagents that each wait in a script for the other's answer block each other. The status shows both as working; the main agent can stop one.
- A session with unfinished rows keeps its worker running, so that the next status is on time.
- Without AmPi, waiting deliveries stay pending and all subagents can message each other again.

## Data limits

| Data | Limit | Why |
| --- | --- | --- |
| Usage index | Hourly buckets, kept 96 hours | Timeline and Usage show nothing finer or older. |
| Timeline read | 64 sessions per page | A larger fleet pages explicitly. |
| Dollars | From model metadata | Not an invoice. |
| Arc history | 200,000 entries or 64 MiB of Rarebit prose | Arc refuses a larger history instead of skipping old entries. |
| Arc build | Explicit only, one call per confirmation, DeepSeek only | No spend without your confirmation. |
| Find | 20 pages, 20 matches or 8 MiB of page data per pass | **Find older** continues from the last boundary. |
| Rarebit Prev / Next | About 1,000 entries per press | The next press continues the seek. |
| Overview Arc rows | First 100 sessions or 500 saved Arcs | The card's note says when this cut applies. |
| Search | 30 hits | Roam's message index. |

A dormant session can lack usage until its worker next opens.

## Privacy

- The AmPi app keeps no copy of a transcript. Overview reads Roam's own rows. The usage index stores entry numbers, times, kinds, token counts and cost, not text.
- AmPi keeps one small record of when each answer arrived (first content, pauses; no text) in the session's own store, for speed studies. [timing/README.md](timing/README.md) states its fields and limits.
- Arc stores its summaries in plugin storage and sends prose to the provider only on a confirmed Build.
- A compaction sends the conversation's context to the same model and provider account that run the conversation. If the model calls a tool in that turn, the tool runs with the conversation's own access. The summary can quote sensitive tool output.
- Report feedback and quote notes stay in page memory until they reach the draft. Nothing is sent until you send the draft.
- Reach tools let any agent in your sessions read every session you can read. Keep content that other agents must not read out of this Pi.
- The Pi's data folder (`pi-roam paths`) holds sign-ins and provider credentials. Never put it in Git or a diagnostic archive.
- Tests and acceptance journeys use disposable servers and scripted models. They never use a real provider, a sign-in or owner session content.

## Work on it

```sh
npm run check   # TypeScript, then Pi Roam's own plugin check
npm test        # unit and server tests, each with a Pi of its own
```

Neither touches a running Pi.
