# Grounds

You have more going than you can hold in your head, and more agents than you can follow. Grounds is one page with all of
it: a map that stays put, where every matter has its place, and what needs you comes up with a day. You say things; agents
keep the page. The plugin is `hc.grounds`, its app `hc.grounds.app`, "Grounds".

**Experimental.** Its rules and its page are tested; no real model has kept one from an empty Pi so far.

## What it adds

- **A map of Fields**, the areas of your life and work. Each keeps its place. In a Field stand its **plants**: a project or a
  small matter, with what it is for, how it stands, what comes next and what happened.
- **What waits for you.** An **ask** is what only you can settle or do: two to four options with what each gains and costs, or
  the steps to take. It comes up a week before its last day. Answer on the page, and the session that asked goes on.
- **Your hand in it.** Note anything, select words, correct a text, say that something is done, plan it on a day. Notes gather
  until you send them together. Nothing you type is changed by an agent.
- **Four views of the same facts**: Map, Outline, Calendar, and One Mile at a Time, which shows whether your days go where you
  want them. Press `?` for the keys.
- **What changed, and back.** Each change says why it was made, and can be taken back unless something was built on it.

## Start

```sh
pi-roam plugin install <this folder>    # no restart, no npm install; --pi <name> for a named Pi
```

Open **Grounds** in the app switcher, with a model signed in. Write what you have going, in one message and any order, and
send it. That makes a session named "Chief of Staff", or takes one you choose, and gives it your words; it proposes a few Fields and sorts what you
said into them. To look first, ask there for the example: it is invented, and goes with one press.

Another session can keep it later: press `?`, then **Which session keeps it**. The app shows the one Grounds of the Pi
itself; one made inside a session opens from that session.

[Chief of Staff](../chief-of-staff/README.md) has a role for that session, a clock that wakes it, and how to add a
**Keeper**, a session that looks after one Field.

There are no settings, but one switch on the page: amounts and account numbers are hidden in lists until you turn that off.
It works by pattern, so a new wording may show.

## Where it lives

The page's state is in the Pi's own store. Its history is a git repository of its own in the Pi's data folder
(`pi-roam paths`), `grounds/grounds-<id>/`, one commit per change, one straight line:

| File | Holds |
| --- | --- |
| `grounds.md` | everything as Markdown, for anyone without Pi Roam |
| `grounds.json` | the facts agents keep |
| `hand.json` | your answers, notes and plans; words you have not sent, and what you have seen, are not in it |

`pi-roam plugin off hc.grounds` hides it and keeps everything. `pi-roam plugin remove` with the folder you installed, too:
install it again and the page is back. Deleting the page itself in Pi Roam leaves the folder until you delete it. An agent
brings `grounds.json` and `hand.json` into an empty Grounds with `bring`, so the folder is enough to start elsewhere.

## Who may do what

| Who | May |
| --- | --- |
| The Pi's owners and admins | read all of it, write their own answers, notes and plans, say which session keeps what, take a change back |
| The session that keeps the whole (the chief) | change every fact, read what you said, erase at your word |
| A session that keeps a Field (its Keeper) | read and change the plants of that Field, and what it has before you; no other |
| Every other session and person | nothing |

Your words go to the Keeper they concern, else to the chief, as a message of yours.

## For the agent

Behind code mode: `hc__grounds__grounds__look` reads, `change` changes facts, `publish` puts a lane's asks and reports before
the person, `forget` erases, `bring` and `make` begin one. `guide.ts` holds everything the agent is told, and only the
sessions that keep something have it in their prompt.

## Desired properties

| Property | Why | Check |
| --- | --- | --- |
| Each side writes only its own | An agent that could write your answer could decide for you | `test/server.test.ts`: agents have no way to the hand, the person's page none to the facts |
| Nobody reads past their part | It is somebody's whole life | the same test: a session that keeps nothing gets nothing; `test/core.test.ts`: a Keeper sees its own Field |
| A change is whole or not at all, and undoes nobody's | Half a change is a lie on the page | `test/core.test.ts` |
| Words are kept before they are sent | A lost sentence is not said again | `test/server.test.ts`; on the page, `test/page.test.ts` |
| Words reach the right session, once | Two wakes, two answers | `test/deliver.test.ts`, `test/server.test.ts` |
| Every change can be read and taken back | Agents err | `test/core.test.ts`: one commit per change, one straight line |
| What you ask to erase is in no version | "Delete that" must mean it | the same, and `test/server.test.ts`: no commit, no git object, no row of the store |
| News never takes the box you write in | You are writing | `test/page.test.ts` |
| It works on a phone and by keys alone | That is where and how it is used | `test/page.test.ts`, at three widths |
| Unknown stays unknown | A guess on the map is believed | a new plant needs its source; the guide |

## Known limits

- It is for one person. All admins of the Pi share the one page and the one hand.
- **Erased is not erased everywhere**: the conversations where you said it, backups, and freed space in the Pi's database file
  may still hold the words.
- Keepers must be sessions below the place it stands at. The app puts it at the Pi itself, which reaches all; one that an
  agent makes in its own session reaches only that session.
- What an ask says after it was published is not in the list of changes; the git history has it.
- With 600 plants a change takes about an eighth of a second, a mark of yours a hundredth.
- The page is in English; what stands on it is in the language you and your agents write.
- Tried with Pi Roam 1.12.0; on 1.11.0 only its server and its tools, not its page.

## Work on it

```sh
npm install --ignore-scripts
npm run check
npm test
```

The tests start a Pi of their own and never touch a running one. The page's own tests (`test/page.test.ts`) need
`PI_ROAM_BROWSER_TESTS=1`, `playwright-core` and `esbuild`; they run before each release and are not in the public copy.
