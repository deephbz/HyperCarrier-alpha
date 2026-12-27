# Changelog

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

### Known problems

- **Linux is untested.** The Voice Desk app is for macOS only.
- **Garden is experimental.** Its rules and its page are tested; few real models have kept a garden so far.
- **Take Pi Roam 1.12.** The plugins also run on 1.11.0, but a 1.11.0 newly installed from npm shows `**bold**` with its asterisks.
- **Without `npm`, the plugins don't install**: "installing its dependencies failed". Pi Roam's installer does not bring it.
  Install [Node.js](https://nodejs.org), then `pi-roam restart` from a new terminal, and add HyperCarrier again.
- **Voice Desk is experimental.** You need the Xcode command line tools and either a ChatGPT sign-in of the `codex` command or
  Gemini credits. Both voice services may change under it.
- **Studies speaks to people who know its method.** Some notes name tools you may not have (the Magpie ledger, Cache Goblin); their
  rows stay empty then.
- **AmPi's "Needs you" does not count questions in gardens.** Gardens does, and HC Home for the session on top.
- **Arc works only with Pi Roam's own DeepSeek provider.** It says so before you press Build.
- **HC Home's row in Coding depends on Pi Roam's page.** A later Pi Roam may move it below New until we follow.
- **An agent can forget its garden.** Say so, or press Note.
- **A chief of staff can't start a session by itself**: Pi Roam gives an agent rights in its own session only.
- **The next version may change more names.** Tools and settings still say `workers` for subagents and `rows` for tasks;
  [the list of names](docs/CONCEPTS.md) says what each means.
- Everything is in English. Agents write in your language.

### Undo

`pi-roam plugin remove git:github.com/deephbz/HyperCarrier-alpha@v0.3.0-alpha.1` stops and removes all six.
These stay until you delete them; `pi-roam paths` names the folders:

- in the config folder: `hc.home.json`, `hc.cos.json`, if you wrote them;
- in the data folder: `gardens/`, each a git repository, and `server/hc.*`;
- `~/chief-of-staff`, your copy of the role, and `~/.cache/trace-analytics`, Studies' index;
- if you built it, `~/Applications/Pi Voice.app`, `~/Library/Application Support/PiVoice` and `~/Library/Logs/PiVoice.log`;
- in each session's store, AmPi's small timing records.

A conversation keeps the summaries that AmPi's compaction wrote.
