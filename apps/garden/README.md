# Garden

A conversation with an agent says what happened. After a day you scroll back to find out where things stand. A garden
says **what stands now**: one page per session, kept current by the session's own agent, beside the conversation. The
plugin is `hc.garden`, its app `hc.garden.app`, "Gardens".

**Experimental.** Few real models have kept a garden through it so far.

## What it adds

- **A garden beside each conversation that has one**: topics, steps, choices, findings and open questions, each with a
  lasting place and number. What waits for you is on top. Details fold away. The same parts turn to a graph of what
  waits for what.
- **Your hand in it**: press Note on a part, or select words. Notes gather, and **Send together** hands them to the agent as one message. Tick a
  step, answer a question, or edit a passage in place: that is a change in your name, and the agent may not undo your
  words without giving a reason.
- **Its history**: every change is one commit. Each leads back to the turn of the conversation it came from, and shows
  the garden as it was. The conversation has a line where the garden changed.
- **Gardens**, an app: every garden of this Pi on one page, with what each is about now, what waits for you, and what
  changed last. The gardens say it themselves; nothing is kept twice.

## Start

```sh
pi-roam plugin install <this folder>    # no restart, no npm install; --pi <name> for a named Pi
```

Open Gardens from Coding's sidebar or with ⌘K. Without a garden yet, it shows an example and the words that start the first one. In short:
open a session and ask its agent to start a garden. From then on the agent tends it as you work.

There are no settings. To remove it: `pi-roam plugin off hc.garden`, or `pi-roam plugin remove` with the folder you
installed. The gardens stay on disk, see below.

## Where a garden lives

In the Pi's data folder (`pi-roam paths`), `gardens/<title>-<id>/`: a git repository of its own.

| File | Holds |
| --- | --- |
| `garden.jsx` | the garden as code, what the agent writes |
| `garden.md` | the same as Markdown, for anyone without Pi Roam |
| `data.json` | facts the code reads, when the agent gave any |

The content belongs to your project, not to this plugin: copy the folder into the project's repository to share it.

## For the agent

`hc__garden__garden__make` in code mode makes it, `hc__garden__garden__read` reads it. While a session has a garden,
its main agent has one direct tool, `tend_garden`: exact edits, one commit. A change is refused, with the reason, when the code does not run, drops or
moves a part that was not named, touches the person's own words without saying why, or touches the part they are
editing. A refused change leaves the page as it was. `guide.ts` holds everything the agent is told; `examples/` has two
invented gardens.

The parts are few: `Node` (topic, step), `Choice` (one of several), `Claim` (assumed, supported, insight, overturned),
`Ask` (a question for the person) and `Figure`. Any part may name its evidence, when it was last checked, and whom or
which day it waits for. Text is Markdown. Looks are not the garden's: it says what things mean, the plugin draws them.

## Desired properties

| Property | Why | Check |
| --- | --- | --- |
| The page never breaks | One bad page and people stop looking | `core/tend.ts` runs a change before it is kept; `test/core.test.ts` |
| Parts keep their place | People find a thing where it was | drops and moves must be named: the same test |
| The person's words stay | A garden that forgets what they said is not theirs | `kept` in `core/tend.ts`: the same test |
| The garden's code can do no harm | It may have read a hostile web page | it runs once per commit in a Node process with no file, network or child process, for 2 s and 128 MB; the browser gets checked data, never code: the same test |
| Notes arrive once, together | One wake, not seven | `test/garden.test.ts` |
| It reads on a phone | That is where it is read | the same test, on both sizes |
| Every change leads to its turn | The page says what, the conversation says why | the same test |

## Known limits

- One garden per session, one gardener: the session's main agent. Subagents report to it.
- An agent can still forget to tend, or leave a state behind. Tell it, or press Note. In one trial (seven rounds, Claude
  Sonnet, the same rules without the plugin) it tended in six and rightly skipped the seventh; no change was
  refused; one step stayed "todo" after it was done. The garden cost about 470 more output tokens and 2 seconds a round.
- Text a garden's code computes cannot be edited in place; leave a note instead.
- Only the Pi's owners see the Gardens app. A garden is open to whoever may read its session.
- The page is in English; the garden is in whatever language the agent writes.
- A removed garden leaves the Gardens app; its folder stays until you delete it.
- Tried with Pi Roam 1.11.0 and 1.12.0.

## Work on it

```sh
npm install --ignore-scripts
npm run check
npm test
```

The browser tests need `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`; `PI_ROAM_SHOTS=<folder>/` keeps their pictures. They
start a Pi of their own and never touch a running one. After a change to `examples/tea-stall.jsx`, run
`node examples/draw.ts`. `vendor/jsx-parser.js` is acorn and acorn-jsx, bundled with esbuild and otherwise unchanged.
