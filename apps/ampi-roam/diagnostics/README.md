---
purpose: Let a person and an agent see at once whether compaction and the team work, and if not, why and what to do.
scope: The report on one session, who may read it, how a problem is judged, and how the pane shows it.
out-of-scope: How compaction (../continuity) and swarms (../swarm) work; changing anything; cost and usage over time (the Usage pane); the raw record (Pi Roam's Session Info).
---

# Diagnostics

Compaction and the team work in the background. When one stops, nobody is
told by the thing that stopped. This part answers one question for each:
**does it work, and if not, what do I do?**

```
what Pi Roam and the task ledger already store ─→ report.ts ─→ verdict.ts ─┬─→ the pane (people)
                                             facts        judgement    └─→ hc__ampi__diagnostics__read (agents)
```

## Desired properties

`test/` checks them.

- **One report, two readers.** The pane and the tool get the same report and
  the same judgement. An agent never needs a screenshot, and a person never
  needs an agent to read it out.
- **The answer comes first.** One verdict, then what is wrong now with the
  next step, then figures. Everything else opens on request.
- **Reading changes nothing.** The pane's only controls are Stop and the owner's
  switch of the automatic retry ([../retry](../retry/README.md)), which has no
  page of its own. Reading stores nothing and starts no model call. A
  worker that was asleep does wake, and resumes work that was due.
- **It works for the past.** The report comes from what is already stored, so
  it covers sessions from before this part existed, and a restart changes
  nothing in it.
- **Unknown is said, never guessed.** A missing field is unknown. For example,
  Pi Roam does not store what its own summarizer cost for one compaction.
- **No false alarm.** Work that just changed, waits for live work, is queued in
  a swarm that works, or belongs to a working agent raises nothing. Neither
  does a message to a working agent, which reads it when its step ends. A failure
  that a later compaction repaired is history, not a problem. Neither is a
  person's Stop. A main agent that goes on by itself soon is not at rest.
- **No silent stop.** Unfinished work that nobody works on is always a problem.
  So is a failed agent, with or without work, and a message to an agent that is
  not working. Agents that wait for each other look busy, so they are found by
  what Pi Roam stores about a script that waits for an answer, never guessed
  from messages: advice to stop a healthy agent is worse than a missed hang.
- **Bounded.** One report describes at most ten compactions, whatever the length
  of the session; `before` reads older ones. Even a very large session
  takes milliseconds.
- **Everyone sees what they may.** People need Read on the session. The main
  agent sees the whole session, a subagent itself and its own swarm. Another
  session goes through reach, with the same rules as reading its messages.

## Non-goals

- A task board. The person talks to the main agent; the pane has no controls
  for the work.
- Repair. The report names the next step, and a person or agent decides.
- Tabs in Pi Roam's own Session Info. Its list is fixed, and it gives agents no
  tool.
- A history of problems. The report judges the present.

## Where to change what

A new kind of problem is one rule in `verdict.ts` and one line in its test.
A new fact is read in `report.ts`. Neither the pane nor the tool judges.
