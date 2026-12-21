# Arc service lifecycle

Purpose: one picture of every state the Arc service passes through, from launch to exit, so a
reviewer can check that each change adds an edge for every state and not only for the happy path.
Scope: the launch attempt (`src/arc/service/entry.ts` `launch` and `manage`), the resident
(`src/arc/service/runtime.ts` `startService`), and the Host link that relays it
(`src/arc/service/relay.ts`, `src/pi/remote-agent.cjs`). `docs/arc.md` owns the contracts; this page
projects the code and is never a second authority. If the two disagree, the code and `arc.md` win.

## Why this page exists

In the 60 days to 2026-12-16, 20 of 37 commits that touch `apps/ampi/src/arc` were fixes (`git log
--since=2026-10-17 -- apps/ampi/src/arc` on `main`, subjects starting `fix`), mostly to start, stop and cleanup
order. Each fix below added a missing edge out of a state that was not the happy path. Review a
lifecycle change against the question: from every state on these diagrams, where does this new event go?

| Fix | Missing edge it added |
| --- | --- |
| `e22f4ce27` kill and reap a launcher after startup timeout | Launch: `deadline` from any phase goes to `Reaping`, not straight to a reply. |
| `e0525dfeb` reap every failed startup before replying | Launch: every non-ready outcome (error, non-running result) passes `Reaping`; the reply waits for `close`. |
| `d773a56f8` fence pre-stop launchers across store deletion | Manage: an `ensure` admitted before a stop or store deletion ends `Stale` (reply `stopped`) when its incarnation or stop generation changed. |
| `81673734e` drain launch work before a Host link exits | Link: `quit` goes through `Closing` and awaits the active relay poll before exit. |
| `11770dad1` refuse relay startup after agent shutdown begins | Link: a relay import that resolves after `quitting` is set starts no relay. |
| `882dd150b` end the SIGTERM grace for a suspended owner | Recovery: a suspended owner leaves `TermGrace` at once for `Kill`. |

## Launch attempt (`entry.ts` `launch`)

One spawn of the locked launcher. The child writes `W` when it enters lock acquisition and `L` when
it starts the engine; neither extends the deadline. Only readiness transfers the child to its own
resident lifetime. Every other outcome replies only after `close` has reaped the child.

```mermaid
stateDiagram-v2
  [*] --> Unknown: spawn (detached, own group)
  Unknown --> Lock: byte W
  Lock --> Startup: byte L
  Unknown --> Ready: stdout line, running true
  Lock --> Ready: stdout line, running true
  Startup --> Ready: stdout line, running true
  Ready --> [*]: parent sends R, child unref'd (resident lives on)
  Unknown --> Reaping: deadline / spawn error / result not running / bad JSON
  Lock --> Reaping: deadline / result not running
  Startup --> Reaping: deadline / result not running
  Reaping --> Replied: close (SIGTERM to group, SIGKILL fallback)
  Unknown --> LockBusy: close with LOCK_BUSY
  Lock --> LockBusy: close with LOCK_BUSY
  LockBusy --> [*]: resolve lockBusy (manage loop retries or recovers)
  Unknown --> Crashed: close, other exit code
  Crashed --> [*]: reject with last service.log error line
  Replied --> [*]: resolve result or reject error
```

`LaunchDeadline.phase` (`unknown`, `lock`, `startup`) tells `manage` whether a replacement timed
out while waiting for the old owner's lock (`lock`) or while the new engine started.

## Manage loop (`entry.ts` `manage`)

`ensure`, `stop` and `status` share one loop bounded by a deadline (stop 20 s, ensure 330 s).

```mermaid
stateDiagram-v2
  [*] --> Probe
  Probe --> Stale: ensure and store incarnation changed
  Stale --> [*]: reply stopped
  Probe --> Done: status answered / ensure same stamp / ensure older stamp (build-mismatch)
  Probe --> Offered: ensure, newer stamp (offer, replacing)
  Probe --> StopSent: stop answered (send stop)
  Probe --> Launch: no answer
  Offered --> Launch
  StopSent --> Launch
  Launch --> Done: launch replied, not lockBusy
  Launch --> Probe: launch returned forced-recovery without fault
  Launch --> Recover: lockBusy, stop, no answer, past recoveryAt, can signal
  Launch --> Probe: lockBusy (100 ms)
  Recover --> Probe: owner terminated (next launch is forced recovery)
  Recover --> Done: recovery refused (busy, recovery-refused)
  Probe --> TimedOut: deadline
  Launch --> TimedOut: deadline
  TimedOut --> Done: final 1 s status probe, else busy or replacement-failed
  Done --> [*]
```

Recovery (`recovery.ts` `recoverOwner`) sends SIGTERM, waits a grace of at most half the time left,
then SIGKILL. A suspended owner cannot run its handler, so its grace ends at once (`882dd150b`).

## Resident (`runtime.ts` `startService`)

The reported `state` comes from `status()`; the names below are those values. `Draining` is the
internal phase after `stop()` starts: no new admission, scans aborted, signal handlers removed so a
second signal takes the native exit path.

```mermaid
stateDiagram-v2
  [*] --> Serving: socket bound, ready(status)
  [*] --> Maintenance: started with maintenance (forced recovery)
  state Serving {
    running --> fault: Builder or tick throws
    running --> no_sign_in: model preflight sign-in failure
    running --> invalid_settings: settings unreadable
    no_sign_in --> running: preflight passes
    invalid_settings --> running: settings valid
  }
  Serving --> Draining: op stop (stopping) / op offer newer (updating) / SIGTERM, SIGINT
  Serving --> Draining: tick sees lost lock or socket / no hub hello for 5 min (cancel Builds)
  Maintenance --> Draining: stop(true) right after start (cancel queued Builds)
  Draining --> Closing: scans, requests, active runs, source, cancellation, preflight settled
  Draining --> Retained: persistence failed while authority holds (handlers back, stopping cleared)
  Retained --> Draining: a later stop(), signal or tick authority loss
  Closing --> Exited: displaced (lock lost): release lock, never touch the successor socket
  Closing --> Exited: server.close, remove own socket, release lock
  Exited --> [*]: exitResident (SIGKILL self after stdout/stderr flush)
```

`Retained` keeps the lock and still reports `stopping`, `updating` or `fault`; it never admits
new work, because `draining` stays true. In `Draining` and `Retained`, `request` and `dismiss` answer `refused, code service, transient`, except a replay of
an already committed request, which returns its prior result.

## Host link (`remote-agent.cjs`, `relay.ts`)

```mermaid
stateDiagram-v2
  [*] --> Importing: arc bundle received
  Importing --> Relaying: import resolved and not quitting
  Importing --> NoRelay: import resolved after quitting (11770dad1)
  Relaying --> Closing: quit(code) on SIGTERM, SIGINT or link end
  Closing --> [*]: await active poll, then process.exit (81673734e)
  NoRelay --> [*]
```

## Test anchors

`test/arc-service-runtime.test.ts` (launch, reap, fence), `test/arc-link.test.ts` (link drain),
`test/pi-host-c.test.ts` (relay after shutdown), `test/arc-recovery-linux.test.ts` (suspended owner).
