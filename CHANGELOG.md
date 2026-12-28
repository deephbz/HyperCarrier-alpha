# Changelog

## 0.3.0-alpha.2

### New

- **Grounds**: everything you have going on one map that stays put. A Field per area, a plant per matter, and beside them what
  waits for you: asks to choose or do, and what agents decided, did and found. You answer, note, plan and mark things done on the
  page; your words go to the session concerned. It starts with one box to write in, or with an invented example. Every change is in
  a history and can be taken back. What you ask to have forgotten is erased from the page and from its whole history.
- **Chief of Staff works with Grounds**: the start takes five minutes and begins on that page. If you copied the role before, see
  [what moved](apps/chief-of-staff/README.md#if-you-began-before-grounds).
- **HC Home** counts what waits in the Grounds of the session on top.
- **AmPi goes on by itself after a network failure**: when a run of the main agent ends because the model provider timed out, lost
  the connection or had an error of its own, AmPi continues it after 2, 5 and 15 minutes, then every 15, at most 40 times until it
  answers or you write. A Stop holds. A sign-in, a quota or a limit is left to you. Diagnostics shows the next attempt and turns it off.

### Fixed

- AmPi: an agent's shell takes its setup, `~/.config/pi/agent-env.sh`, from the machine the command runs on, not from the Pi's.
- `npm run check` passes after a plain `npm install`: the types of `ws` were missing.

### Tested

macOS on Apple silicon with Pi Roam 1.12.0: types, all unit and server tests, the browser tests of HC Home, Garden, Studies and
Grounds' start, Grounds' page in Chromium and WebKit at the widths of a phone, a narrow and a wide window, and an install from this
repository into an empty home folder.

### Known problems

- **Linux is untested.** The Voice Desk app is for macOS only.
- **Grounds is new.** Its rules, its page and its delivery to sessions are tested with scripted models; no model has kept one
  from this version's text on an empty Pi yet. It is for one person: every admin of the Pi reads all of it.
- **Erasing in Grounds has limits.** The words may remain in conversations, in backups and in freed pages of the Pi's database.
- **Garden is experimental.** Its rules and its page are tested; few real models have kept a garden so far.
- **Take Pi Roam 1.12.** The plugins also run on 1.11.0, but Grounds' page was not opened there, and a 1.11.0 newly installed from npm shows `**bold**` with its asterisks.
- **Without `npm`, the plugins don't install**: "installing its dependencies failed". Pi Roam's installer does not bring it.
  Install [Node.js](https://nodejs.org), then `pi-roam restart` from a new terminal, and add HyperCarrier again.
- **Voice Desk is experimental.** You need the Xcode command line tools and either a ChatGPT sign-in of the `codex` command or
  Gemini credits. Both voice services may change under it.
- **Studies speaks to people who know its method.** Some notes name tools you may not have (the Magpie ledger, Cache Goblin); their
  rows stay empty then.
- **AmPi's "Needs you" does not count what waits in Grounds or in gardens.** HC Home does, for the session on top.
- **Arc works only with Pi Roam's own DeepSeek provider.** It says so before you press Build.
- **HC Home's row in Coding depends on Pi Roam's page.** A later Pi Roam may move it below New until we follow.
- **An agent can forget its garden.** Say so, or press Note.
- **A chief of staff can't start a session by itself**: Pi Roam gives an agent rights in its own session only.
- **A later version may change more names.** Tools and settings still say `workers` for subagents and `rows` for tasks;
  [the list of names](docs/CONCEPTS.md) says what each means.
- Everything is in English. Agents write in your language.

### Undo

`pi-roam plugin remove git:github.com/deephbz/HyperCarrier-alpha@v0.3.0-alpha.2` stops and removes all seven.
These stay until you delete them; `pi-roam paths` names the folders:

- in the config folder: `hc.home.json`, `hc.cos.json`, if you wrote them;
- in the data folder: `grounds/` and `gardens/`, each a git repository, and `server/hc.*`;
- `~/chief-of-staff`, your copy of the role, and `~/.cache/trace-analytics`, Studies' index;
- if you built it, `~/Applications/Pi Voice.app`, `~/Library/Application Support/PiVoice` and `~/Library/Logs/PiVoice.log`;
- in each session's store, AmPi's small timing records.

A conversation keeps the summaries that AmPi's compaction wrote.

## 0.3.0-alpha.1

The first public version of HyperCarrier for Pi Roam. It replaces the separate AmPi server of 0.1.

### New

- **HC Home**: a Home with one session on top and your apps below; on a Mac, ⌘J opens that session.
- **Chief of Staff**: a role for the session that directs the others, the rules for the keeper of a topic, a clock that wakes it,
  and a ten-minute start.
- **Garden**: one page per session that its agent keeps current, with your notes, answers and edits in it, its history, and a
  page of all gardens (experimental).
- **AmPi inside Pi Roam**: Overview, Timeline, the panes Rarebit, Arc, Usage, Team, Reports and Diagnostics, quote-reply,
  and a working budget for compaction. Agents get teams with a shared task ledger, tools to reach other sessions, and
  compaction written by the conversation's own model.
- **Studies**: four measurements over the agent logs of your machine.
- **Voice Desk**: a voice call that runs your sessions (experimental).

### Tested

macOS on Apple silicon with Pi Roam 1.12.0: types, all unit and server tests, the browser tests of HC Home, Garden and Studies, and an
install from this repository into an empty home folder.
