---
purpose: Let the main agent and its subagents work as teams of any shape, with the least machinery that keeps shared work correct and moving.
scope: How subagents of one session form swarms, what they share, who hears about a change, and how unfinished work is kept from stopping.
out-of-scope: Starting, stopping, configuring and messaging subagents (Pi Roam's own); messages between sessions (../reach); compaction (../continuity).
---

# Swarms

## Why

We bet on the model. Models keep getting better at breaking a task down,
dividing it, and choosing who should work together. Structure that decides
this for them ages badly. The main agent therefore decides everything about a
team, and AmPi supplies only what an agent cannot do for itself: a shared
record that stays correct when several agents write at once, delivery to an
agent that has stopped, and a clock.

## The big picture

Three concerns stay separate. Pi Team Bright (PTB) learned this the hard way:
a message that also assigned work left two versions of the truth.

| Concern | Answers | Lives in |
| --- | --- | --- |
| Agents | Who exists, with what model, tools and context? | Pi Roam's subagents, unchanged |
| Work | What must be done, by whom, after what, and how far is it? | The task ledger |
| Messages | Who needs to know something now? | Pi Roam's messages, and those the task ledger sends by itself |

- **Swarm**: the subagents whose names share a prefix (`audit/api`,
  `audit/web`). A name without a slash is a swarm of one. There is no other
  kind.
- **Task ledger**: the rows of one swarm. A row has a goal, at most one owner, a
  state, a note, and the keys of the rows it needs first. Rows and needs form a
  graph; pipelines, fan-outs, reviews and question lists are all shapes of it.

## Desired properties

Each property names what PTB taught us and the check that holds it. All tests
are in `test/`.

1. **The task ledger alone says who does what.** A message informs; it never
   assigns, finishes or changes work. PTB: Task and assignee are the only work
   contract, and an Alert never moves a Task. *Check:* no message path writes a
   row.
2. **A change reaches whoever it concerns, without asking.** The owner hears
   of a change to its row, and hears of a new row once the rows it needs are
   done. A subagent that added a row hears when it is blocked, done, failed or
   removed.
   The main agent hears at once of blocked and failed rows, and of finished
   ones in its status. PTB: ready Tasks are delivered, so a normal handoff
   costs the main agent no turn. *Check:* `plan.test.ts`, any writes;
   `simulation.test.ts`.
3. **Open work never stops silently.** While any row is unfinished, the main
   agent gets the state of the whole team at an interval it can change, also
   after it stopped by accident. When no agent of a swarm is working any more,
   it is told once. After every row is finished, it gets one closing message at
   most, in parts if it is long, and then nothing. PTB: leads stopped after a
   progress note while work remained, and only guidance told them not to.
   *Check:* `simulation.test.ts`; `nudge.test.ts`.
4. **Messages stay within a swarm; the main agent is the one exception.** Not
   everything is a task: a warning, a clarification, a finding. Members of a
   swarm tell each other directly. The main agent can message, and be messaged
   by, any swarm. Separate swarms cannot message each other, so that parallel
   attempts are independent. *Check:* `ledger.test.ts`, "separate swarms".
5. **Shared work stays correct.** Of two changes made from one version of a
   row, one is accepted. A refused write changes nothing and says why. One that
   names no version for a row that exists throws, because a script that ignores
   the answer would go on as if the row had changed. A
   change and its deliveries are one commit, so a restart neither loses nor
   repeats one. *Check:* `plan.test.ts`; `simulation.test.ts`, with
   random timing and a crash after every stored step; `compaction.test.ts`;
   `ledger.test.ts`, "without its version".
6. **There is little to learn.** Three tools, no modes, roles or templates.
   *Check:* by hand, with a real model: it picks a sensible split from the tool
   descriptions alone. Claude Sonnet 5.5 and Opus 5.5 did, on small jobs; no
   model chose the task ledger for them.

**Preference order**: correct shared work, then nothing stalls, then fewer
concepts, then fewer model turns.

## Built on Pi Roam's decisions

We read why Pi Roam's subagents work as they do before we added to them.

| Pi Roam decided | We |
| --- | --- |
| Only the main agent starts, changes and stops subagents. Closed on purpose. | Keep it: this is our two layers |
| Every subagent can message the main agent and every sibling | Narrow it to its own swarm, in Pi Roam's hook for blocking a tool call |
| Every message between agents reaches a busy agent at its next step and starts an idle one | Send task ledger changes and status the same way |
| An answer is reported to the agent that sent the message | Keep it. Work that a task ledger change started has no such sender, so the task ledger reports it |
| A person's Stop ends the run and leaves subagents running; their reports can start the main agent again | Respect the Stop in everything the task ledger sends: the message is put in the conversation without starting a run |
| The number of subagents has no cap | Add none |
| Plugins store data and sleep in the session's own store | Keep rows, deliveries and the clock there, so they commit together |

## How we test it

One kind of test per question, so that each can be read and trusted alone.

| Question | Test | Models |
| --- | --- | --- |
| Are the rules right for any sequence of writes? | `plan.test.ts` | none |
| Does it hold in any order and timing? | `simulation.test.ts`, random histories in simulated time on Pi Roam's own scheduler | scripted |
| Does it hold when the process dies? | `simulation.test.ts`, a crash after every stored step | scripted |
| Is what an agent reads true, short enough and enough to act on? | `messages.test.ts`, in simulated time | scripted |
| Does it work in a real worker, with Pi Roam's subagents, scripts and compaction? | `ledger.test.ts`, `nudge.test.ts`, `compaction.test.ts` | scripted |

A failed random run prints its seed; `SWARM_SEED` replays it and `SWARM_RUNS`
sets how many to try.

## Choices, with reasons

- **Dependencies are one column, not a scheduler.** `needs` lets the main agent
  state the whole order once. Nothing is dispatched, retried or routed: a row
  whose needs are done is delivered to its owner, and what happens after a
  failure is the main agent's decision. Starting early is allowed.
- **Any member may change any row of its swarm.** Versions prevent lost
  updates, every row says who changed it last, and the owner is told. Finer
  rights would be rules about how a team must behave.
- **The interval is the main agent's.** It knows whether a task takes minutes or
  days, and a person can tell it. It starts at 10 minutes (provisional) and
  can be paused, for example while only a person can continue.
- **The text that starts an agent gives it context; rows give it work.** Pi
  Roam starts a subagent with a task text at once. Rows may exist before their
  agents do, without an owner.
- **A message has a largest size.** One above the model's window would stop its
  agent for good. A status gives changes before open work. Changes that did not
  fit are counted and follow once the main agent has read it, also while
  paused: a pause stops reminders, never the rest of a message.
- **Each row says whether the main agent was told of its last change.** A time
  cannot say that: many rows change in one moment, and some do not fit.
- **A status says how each agent's last run ended.** Pi Roam reports a failed
  run only to whoever started it. When the task ledger did, the status is where the
  main agent learns of it.
- **A pause ends by itself**, when the main agent next writes to a task ledger. A
  forgotten pause would break property 3.
- **A compaction turn is its agent's turn.** Compaction asks an agent for one
  more turn on a copy of its conversation. That copy uses the task ledger as the
  agent. A subagent's copy cannot send messages, because Pi Roam would sign
  them as the main agent.
- **At most one unread status.** If the main agent has not read the last one,
  the next is skipped.

## Non-goals

- Roles, team templates, retry rules, or a planner that splits work.
- A task board for the human.
- Security between subagents. They share a folder and one process. Swarms keep
  work apart; they do not defend one agent from another.
- A limit on how much agents wake each other. The regular status shows the main
  agent a swarm that is busy and gets nowhere.
- Freeing two agents that each wait in a script for the other's answer, which
  Pi Roam allows. A status shows both as working; ../diagnostics names them.
- Work shared between swarms. The main agent passes on what both need.

## Before you add something

Name the property above that a capable model cannot meet without it. A rule
that only compensates for a weak model also names the test that would let us
delete it.
