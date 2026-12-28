# Names

One name per thing, in the app, in the documents and in what agents read. Two rules made most of the choices:

1. **Pi Roam's word wins.** "Pi Roam's" below marks a word that is not ours: we use it as Pi Roam defines it.
2. **One word, one meaning.** If a word needs "the other kind of", one of the two gets a new name.

Some names in tools and settings are older than this list. The last column names them; they stay until a version says how to move.

## People and agents

| Name | Is | Is not | Still called |
|---|---|---|---|
| **Owner** (Pi Roam's) | The person whose Pi this is | Any person who was invited | |
| **Session** (Pi Roam's) | One workspace with one main agent, its subagents and their conversations | A chat window, a run | |
| **Conversation** (Pi Roam's) | One line of talk in a session; each subagent has its own | The session | |
| **Main agent** | The agent you talk to in a session | A keeper: that says what the session is for | |
| **Subagent** (Pi Roam's) | An agent the main agent started, within the same session | A session of its own; a worker, which in Pi Roam is the process that runs a session | `workers` in what `hc__ampi__reach__sessions` answers |
| **Chief of staff** | The session that reads what stands, answers the owner, hands out work and checks it | A keeper; it does no project itself | |
| **Keeper** | The session that looks after one Field and delivers | A main agent as such; a manager of people; Pi Roam's keeper, a plugin that keeps things in step with a settings file | |
| **Team** | A main agent with all its subagents | A group of people; several sessions | |
| **Swarm** | The subagents of one team whose names share a prefix, such as `audit/api` and `audit/web` | A team: a team can hold several swarms | |

## Words in a conversation

| Name | Is | Is not |
|---|---|---|
| **User message** | What a person wrote | What an agent or a plugin sent in |
| **Peer message** | What another agent, a session or a plugin sent into the conversation | An instruction of the owner |
| **Continue message** | What the agent says and then goes on with tool calls | Its answer |
| **Stop message** | What the agent says as it ends a run: its answer | Proof that the work is done |
| **Turn** (Pi Roam's) | One reply of the model with its tool calls | A run |
| **Run** (Pi Roam's) | The agent's work from an input to its answer: one or more turns | A round |
| **Round** | From one user message to the next; often several runs, when peer messages come in between | A run |
| **Rarebit** | A view of one conversation: its user, continue and stop messages in order, without tool traffic | A summary; a single message |
| **Arc** | A model's reading of one conversation in **chapters**, made only when you press Build | A record of facts |

## What stands now

| Name | Is | Is not |
|---|---|---|
| **Grounds** | One page over everything a person has going, on a map that stays put | A garden, which is about one matter; a task manager |
| **Field** | One area of life or work on the Grounds, always at the same place | A project |
| **Plant** | One matter or project in a Field | An ask: a plant can wait for nothing |
| **Lane** | What one Keeper has before the person in a Field: its asks and reports | The Field |
| **Garden** | One page an agent writes when it helps: what stands now about one topic | A dashboard; a log |
| **Gardener** | Whoever writes a garden: the main agent of its session | A keeper as such |
| **Part** | One piece of a garden: Node, Choice, Claim, Ask or Figure | A page |
| **Ask** | What only the owner can answer or do, in the Grounds or in a garden | A request; a signal |
| **Request** (Pi Roam's) | An approval that waits in Pi Roam's Inbox | An ask |
| **Signal** | A fact that may deserve a look: a failed run, a flag, an unread answer | An ask |
| **Needs you** | AmPi's list of requests and signals, over all sessions | The asks in the Grounds and in gardens: HC Home counts those |
| **Gardens** | The app that lists all gardens | |

## Working together

| Name | Is | Is not | Still called |
|---|---|---|---|
| **Reach** | The tools by which an agent lists, reads and writes to other sessions | How subagents talk; a way round the owner's permissions | |
| **Task**, **task ledger** | One piece of work of a swarm, with one owner, a state and what it needs first; all of them | Messages | `rows` in `hc__ampi__swarm` |
| **Status** | What a main agent is told about its team every few minutes while tasks are open | Diagnostics | |
| **Clock**, **wake-up** | The set times at which the chief of staff is called, and one such call | A reminder to the owner | |
| **Compaction** (Pi Roam's) | Older entries of a conversation replaced by a summary, so that it fits | Deleting; the originals stay | |
| **Working budget** | The size at which the owner wants compaction to start | A limit on spending | |
| **Auto Compact** | Compaction that starts by itself at the working budget | Another kind of summary | |
| **Diagnostics** | A report on whether compaction and the team work, with what to do if not | Studies | |

## Products

| Name | Is | Is not | Id |
|---|---|---|---|
| **HyperCarrier** | The whole set of plugins | One of them | |
| **HC Home** | The page with the chief of staff on top and your apps below | Pi Roam's own Home | `hc.home`, folder `front-door` |
| **Chief of Staff** | The role to copy, and the clock | | `hc.cos` |
| **Grounds** | The app with the page, and the tools agents keep it with | | `hc.grounds` |
| **Garden** | The tool agents write gardens with, and the app Gardens | | `hc.garden` |
| **AmPi** | The plugin to follow, read and connect sessions | HyperCarrier; the older AmPi server | `hc.ampi` |
| **Studies** | Measurements over many sessions: time, speed, cache, cost | Diagnostics of one session | `hc.studies` |
| **Voice Desk** | Running your sessions in a voice call | Dictation | `hc.voice-desk` |
