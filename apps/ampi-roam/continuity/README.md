---
purpose: Govern how AmPi compacts a conversation, so that every design choice and prompt change follows from the same reasons.
scope: Vision, rationale, desired properties, assumptions and non-goals of turn-based compaction, and where it may change.
out-of-scope: What the owner sees and sets (../README.md); how Pi Roam schedules, cuts and places a compaction (Pi Roam's own docs).
objective: The conversation continues after a compaction as if the model still remembered what matters.
---

# Compaction is the model's own turn

## Vision

A long conversation should never lose its thread, and nobody should have to
think about compaction. The agent that did the work decides what it needs in
order to continue. As models improve, compaction improves with them, and this
code does not change.

## Why

- **The model that did the work is its best summarizer.** It has the full
  context and its own hidden thinking. A separate summarizer sees a flattened
  transcript and has to guess what mattered.
- **The bitter lesson.** Models only get better. Rules that select, score or
  repair content for the model encode what today's models lack, and they become
  the limit tomorrow. We build for more capable models, up to AGI and beyond:
  we give the model its context, a clear goal and its tools, and we trust it.
- **It is only one more turn.** An agent already knows how to take a turn. A
  turn needs no planner, no output format and no list of supported models. It
  works wherever the conversation itself works.
- **It is cheap.** The turn starts with everything the live conversation just
  sent, so the provider can read almost all of it from its prompt cache.

## How it works

Pi Roam decides when to compact, what stays verbatim and where the summary
goes, and does so in the background. We replace one step: who writes the
summary. The hook in `turn.ts` forks the conversation, sends `prompt.ts` as the
next message, and returns the final answer as the summary.

```
live conversation   … ─ reply ─┬─ next request ─ reply ─ …        (never waits)
                               │                    ▲
fork                           └─ PROMPT ─ (tools) ─ answer = summary
```

## Desired properties

These drive the design, on Pi Roam or anywhere else. Each one is checked
in `test/`.

- The turn has the conversation's own model, thinking level, tools, history and
  cache key. Its request differs from the live one only after the shared history.
- No code depends on a provider, a model or a reply format.
- The model decides whether it needs a tool. A tool that it calls really runs.
- Nothing is lost: whatever the summary replaces, its writer has seen, also
  after a crash at any step.
- Only the summary reaches the conversation.
- A background compaction never makes the conversation wait.
- Stopping a compaction stops its turn. A restart resumes the same turn.
- A turn that gives no summary is visible, and Pi Roam's own summarizer runs. If
  that fails too, background compaction waits for a manual or blocking one
  instead of paying again at every request.

## The budget belongs to the session

A budget is a choice about one long piece of work. It holds until the owner
changes it or the session is deleted, and each session keeps its own.

- **Restart and update.** The budget lives in the session's own stored data.
  `saved.ts` reads what every earlier version stored; a new version adds a step
  there and never starts an empty table.
- **Model change.** The budget follows the session to its new model, and the old
  model's setting goes back to what it was. The old record stands until Pi Roam
  confirms the new setting, so an interrupted move starts again.
- **A model that is too small.** The budget is kept and waits. The panel says so,
  and it applies again on the next model that has room.
- **Archive.** An archived session keeps its budget and has it when it returns.

## How it fits Pi Roam

We extend Pi Roam only where it is open, and keep what it closes on purpose. The
source is Durable's `docs/spec.md`, sections 7.2 (hooks) and 8.7 (compaction).

| Pi Roam's design | What we do |
|---|---|
| `beforeCompact` is the one open point: the first hook that gives a summary wins, and a hook that throws is reported and skipped | We return a summary, or throw and let the native summarizer run |
| The trigger, the cut, the placement and a stale summary are not open to a hook, so that a compaction always fits the transcript | We never touch them. A budget only sets Pi Roam's own thresholds |
| The native summarizer sends flattened text without thinking, tools or cache, because old thinking may no longer be in the live context and could make the request larger | We send the live context itself, so the request is never larger than the conversation's |
| A hook gets committed reads and memos, and may run again after a crash. It cannot start work | The fork uses the documented way to run a subagent: a conversation owned by the task. A memo and a request ID make a rerun find the same turn |
| Work that a task owns stops with it and stays out of search and session lists | Stop, restart and visibility need no code of ours |

## Assumptions

- **The budget is far below the model's window.** A typical budget is a third
  of a window of about 1,000,000 tokens. The turn therefore always has
  room, and nothing here handles an overflowing window.
- **The model follows a clear priority.** The fork works in the same place as the
  live conversation, which may be running. The prompt asks for calls that only
  read. No code enforces it, except that Pi Roam refuses its main-only tools in
  a fork, as it does for a subagent.

## How it is tested

One kind of test per axis. A new test must catch a failure that these miss.

| Axis | Test | Catches |
|---|---|---|
| Rules | `test/properties.test.ts`, random histories of messages, tools, failures and stops | A lost message, a conversation that waits, a turn that differs from the live request, traces left behind, work that never ends |
| Timing | The same histories with random delays before each commit, reply and tool result. `HC_SEED=<n>` replays one, `HC_RUNS=<n>` runs more | The same failures in rare orders of events |
| Failure | `test/properties.test.ts`, the process dies at every stored step of a compaction | Loss, or paying twice for a stored answer, after a restart |
| Budget | `test/budget.test.ts`, a real server and worker with a scripted model | A budget lost in a restart, an update or a model change |
| Request format | `test/turn.test.ts`, six vendors' real request code | A request that the provider's cache would not recognize |
| Whole system | `test/worker.test.ts` and `test/default.test.ts`, a real Pi Roam worker with a scripted model | Other tools or prompt than the live agent's, a budget that starts no compaction |

## Non-goals

- Choosing, scoring, trimming or repairing content for the model.
- Lists of supported models, or settings per provider.

## How it evolves

The prompt is the one part that we expect to change. Change it when a model
reads it differently, or when a better model needs less of it. Judge a change by
the objective: does the conversation continue as if nothing were lost? Prefer
removing words to adding them. A change that adds a rule in code must name the
model limit that it compensates for and what would let us remove it.
