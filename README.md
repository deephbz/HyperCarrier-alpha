# HyperCarrier

One person can start more agent sessions than they can follow. HyperCarrier makes that workable in
[Pi Roam](https://pi.dev): you talk to one session, your chief of staff; it hands work to Keepers, each a session that
looks after one Field of your life or work; and Grounds, one page, shows everything you have going and what waits for you.

![Grounds, with an invented example: ten Fields on a map, and the asks that wait beside it](docs/grounds.png)

![HC Home: the chief of staff on top with two things waiting, and five apps below](docs/home.png)

![A session about a tea stall. Beside the conversation is its garden: what is done, what is under way, what waits](docs/garden.png)

It is a set of Pi Roam plugins. **This is an alpha**: one person uses it every day, on a Mac. **Nobody has tried it
on Linux yet.** Expect rough edges, and read [what we know is wrong](CHANGELOG.md#known-problems).

| Plugin | What you get |
| --- | --- |
| [HC Home](apps/front-door/README.md) `hc.home` | A Home with your chief of staff on top and your apps below. On a Mac, ⌘J reaches that session from anywhere |
| [Chief of Staff](apps/chief-of-staff/README.md) `hc.cos` | The role to copy, a clock that wakes it, and the rules a Keeper follows |
| [Grounds](apps/grounds/README.md) `hc.grounds` | New, start here: say what is on your mind, and your chief of staff puts it on a map that stays put, with what waits for you beside it. Agents keep the facts; you answer, note and plan on the page |
| [Garden](apps/garden/README.md) `hc.garden` | Experimental: one page beside each conversation: what stands, what is open, what waits for you. **Gardens** shows them all on one page |
| [AmPi](apps/ampi-roam/README.md) `hc.ampi` | Which sessions ask, failed or have an answer you have not read, a timeline of spend, and side panes that show what was said. For agents: teams with a shared task ledger, messages between sessions, and compaction that the model writes itself |
| [Studies](apps/trace-analytics/roam/README.md) `hc.studies` | Where session time goes, how fast calls are, what the prompt cache saves, what compaction costs |
| [Voice Desk](apps/voice-desk/README.md) `hc.voice-desk` | Experimental: run your sessions in a voice call, with a Mac app you build yourself |

## Install

You need a Mac (Linux may work; it is untested), a model provider that Pi Roam can sign in to, and `npm`. Pi Roam runs `npm` when it adds plugins, but its installer does not bring it: if `npm -v` finds nothing, first install [Node.js](https://nodejs.org), then open a new terminal and, if Pi Roam already runs, `pi-roam restart`. Install Pi Roam 1.12 or newer if you don't have it, then add HyperCarrier:

```sh
curl -fsSL https://pi.dev/roam/install.sh | sh
pi-roam start
pi-roam plugin install git:github.com/deephbz/HyperCarrier-alpha@v0.3.0-alpha.2
```

If the shell doesn't find `pi-roam`, open a new terminal: it is in `~/.local/bin`. `pi-roam start` prints the link that opens it in
your browser. The install shows what it found and asks before it adds anything; it needs no restart. All seven plugins load, and
none needs settings to work.

**Then open Grounds** in the app switcher: write what you have going, or press **Show me an example first**, which calls no
model. [Five minutes to your chief of staff](apps/chief-of-staff/START.md) goes on from there. Gardens, AmPi and Studies are in
Coding's sidebar and under ⌘K.

You don't want one of them? Turn it off by its name: `pi-roam plugin off hc.studies`. None needs another.

## What it does with your data

- Everything runs in your own Pi. HyperCarrier has no server and no telemetry.
- Your conversations go to the model provider you chose, as in any Pi Roam session. AmPi's Arc sends a conversation to a
  model only when you press Build. Two parts reach further, both off until you set them up: a Voice Desk call sends your
  voice, and what it reads from your sessions, to OpenAI or Google; a chief of staff's mailbox talks to the host you name.
- Grounds is stored in your Pi. What you send from its page goes as a message to the session that keeps it, and starts a run of
  that session on your model. Only sessions you name may write in it.
- After a network failure AmPi starts the main agent again by itself, at most 40 times until it answers or you write. Each is a
  request to your model. Diagnostics turns this off.
- Agents in your sessions can read and message your other sessions (AmPi's reach tools), also when somebody you invited
  asks them to. If you don't want that, turn `hc.ampi` off.
- AmPi ends a shell command of an agent after 60 minutes unless the command names a time limit, and keeps it from opening an
  editor or a pager.
- Studies reads the agent logs on this machine (Pi, Pi Roam, Codex, Claude Code, and the Magpie gateway's ledger if
  you have one). Only an owner of the Pi can open it.
- A chief of staff's clock spends money on your model: each wake-up is a run of the agent, often many requests. It is off until you set it.

## Update and undo

A tag stays at its version. To move to another one, remove this source and install the new tag. Your sessions, Grounds,
gardens and settings stay. From alpha.1: remove it with `@v0.3.0-alpha.1` at the end, then run the install line above.

```sh
pi-roam plugin remove git:github.com/deephbz/HyperCarrier-alpha@v0.3.0-alpha.2
```

If HC Home is your Start app, first choose Home, Pi Roam's own, in Settings → Preferences → This Pi → Start app; without that, Pi Roam opens
Coding. After that, Pi Roam is as it was. What stays on disk is listed in
[the changelog](CHANGELOG.md#undo).

## Work on it

Node 26.15.1 or newer.

```sh
git clone https://github.com/deephbz/HyperCarrier-alpha.git && cd HyperCarrier-alpha
npm install --ignore-scripts
npm run check   # types and Pi Roam's own plugin check, for each plugin
npm test        # each test starts a Pi of its own and never touches yours
pi-roam plugin install "$PWD"   # to run your copy
```

Each plugin is one folder that stands alone. [Names](docs/CONCEPTS.md) says what each word means here. [CONTRIBUTING.md](CONTRIBUTING.md) says how a change gets in.

## Looking for the earlier HyperCarrier?

Until version 0.1 this repository held a separate AmPi server, Trace Viewer and packages for Pi in a terminal. They
are frozen: no fixes, no releases. The code is at
[v0.1.23](https://github.com/deephbz/HyperCarrier-alpha/tree/v0.1.23).

MIT license. [Report a security problem](SECURITY.md).
