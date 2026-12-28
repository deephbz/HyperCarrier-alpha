---
purpose: Let the main agent go on by itself after the network or the model provider failed for a while, without ever acting against a person.
scope: Which failures it retries, when and how often, what the agent reads then, and how a person sees and stops it.
out-of-scope: Pi Roam's own attempts inside one run; a retry with another model; subagents (see below); failures that a person must repair.
---

# Going on after a network failure

Pi Roam tries a failed request again three times within seconds. Then the run
ends, and the session stays stopped until somebody writes, often long after
the provider answers again.

```
run ends with an error ─→ errors.ts: does it pass by itself? ─→ one commit: the failure, the attempt's
                                                                number and one sleeping task (Retry)
Retry looks once a minute ─→ still the same failure, no Stop, switch on? ─→ when due: "continue"
```

`worker.ts` is the whole mechanism. The task and its count live in the
session's own store, so Pi Roam's scheduler keeps them, not a timer of ours.

## Desired properties

Every test named here is in `test/`. `simulation.test.ts` runs Pi Roam's own
scheduler with simulated time. `server.test.ts` runs a real server, real
workers and Pi's own request code against a provider on the same machine that
cuts the connection.

1. **It goes on by itself, a limited number of times.** The waits are 2, 5 and
   15 minutes, then 15 each, at most 18 attempts in a row. That is about four
   hours awake. After that, the cause is probably no passing one. A tool step
   that worked starts the waits and this count again. A second count does not start again then: after 40
   attempts it ends in any case. Only a person's message, or a run that ended
   with an answer, starts that one again. A message from an agent starts
   neither. *Check:* the schedule, the recovery, the progress and the provider
   that gives one step each time, in the simulation; the cut connection in
   `server.test.ts`.
2. **Only time awake counts.** The task looks once a minute, and each look
   takes one minute off the wait. A look that comes late means the machine
   slept: it takes nothing off, and a whole minute awake must follow. So there
   is no burst after a sleep, and none during the short wakes of a closed
   laptop. *Check:* twenty naps in the simulation.
3. **A person's Stop holds.** No wait starts after it until a person writes, or
   a run ends with an answer. What the owner says through Voice Desk counts as
   written by a person; a message from any other plugin does not. A run that a subagent's report starts, and that
   fails, starts none. Pi Roam counts the Stops, and the task reads the count
   in the same commit that would start the attempt, so the order does not
   matter. *Check:* Stop while it waits, while it tries, just before the
   failure and in the moment of the attempt; five messages that no person
   wrote, each after a restart; in `server.test.ts`, a person who writes right after the Stop.
4. **When in doubt, it does not retry.** `errors.ts` holds two lists. A text
   must be on the first (timeout, broken connection, overload, the usual names
   of a 5xx) and on nothing of the second (sign-in, key, access, quota, credit,
   any limit, refusal, too long, certificate, outdated or missing program or
   model). The number 5xx alone is enough only if no other words follow it,
   because gateways put lasting errors into a 5xx. A 429 is never retried. A run that a server restart cut off for the last time while
   the model was answering counts as passing: no tool runs then. *Check:*
   `errors.test.ts`, with texts that ended real runs; the simulation for each
   lasting one.
5. **One failure starts at most one run.** Whoever writes first replaces the
   attempt. The attempt carries the failure's number as its request id, so
   Pi Roam itself refuses a second one. *Check:* messages before, at and after
   the moment; a crash after every stored commit.
6. **Nothing is done again by our words.** The attempt is Pi Roam's
   `continue`: the agent goes on from the committed transcript and reads no new
   message. If a tool call was cut off, its own result in the transcript
   already says "was interrupted and may have partially run". Three cases do not
   say it: a call cut off too often, a call in a script that caught the error,
   and a call that ran but whose result could not be stored. Only then the
   attempt is one short message that names the tools and says to check first.
   *Check:* all three in the simulation, against what the model is shown.
7. **It survives a reload and a restart.** A sleeping task keeps its worker
   running, and a server that starts wakes a session whose task is due.
   If a look goes wrong, or the main agent is not known at that moment, the
   task looks again a minute later. If the task is gone, the failure is judged
   again when the session starts. *Check:* `server.test.ts`: nobody has the
   session open, the plugin is reloaded, the server stops; in the simulation, a
   crash after every stored commit, a look that throws, and a task that is
   gone.
8. **The person sees it and can end it.** Diagnostics says above its tabs when
   the next attempt is due, or that it gave up. It names a time only while the
   task for it lives. **Stop trying** is Pi Roam's own
   Stop, which the composer offers only during a run. Agents get the same facts
   from `hc__ampi__diagnostics__read`. At the foot of the pane, the owner has one
   switch for all sessions, on by default. Off also ends the waits that run
   now. *Check:* `../diagnostics/test/`, `server.test.ts`, the simulation.

## Subagents

Nothing here retries them. When a subagent's run fails, Pi Roam already tells
the agent that sent it: "Failed: model_error. Request timed out." The report
starts the main agent or waits for its next step, and the main agent decides
whether to send the subagent on. A second retry beside that would do the work
twice. While the main agent itself is stopped by the same failure, that report
is what starts it, and the waiting attempt is dropped.

## What it can cost

One attempt is one run. It fails for good after four failed requests in a row,
because Pi Roam repeats a failed one three times.

| Case | Attempts | Requests at most |
| --- | --- | --- |
| The provider stays away | 18 | 72, all failed |
| Each attempt gets one step done, then fails | 40 | 200: 40 answered, 160 failed |

An attempt that gets more steps done makes one more request for each. If the
context must be compacted first, an attempt can fail eight times instead of
four: the compaction is tried by AmPi and then by Pi Roam. Runs that a person,
a report or a message starts are not counted here.

## Limits to know

- Each attempt that fails leaves its error lines in the transcript, as a run by
  a person does.
- An error that waiting does not repair ends the series, also in the middle of
  an outage. If a network's sign-in page answers one attempt, for example, main
  stays stopped when the network is back.
- A failure that nobody judged for an hour, for example from before AmPi was
  installed, stays as it is.
- A report or a message from an agent can still start a run after a Stop or
  after the last attempt. That run is not repeated if it fails.
- In a session from before AmPi had this part, an earlier Stop holds too, until
  a person writes or a run ends with an answer.
- An archived session goes on with its wait after it is restored, once somebody
  opens it.

## Where to change what

A new error text goes into `test/failures.ts` first, then into one list of
`errors.ts`. The waits and both limits are in `contract.ts`.
