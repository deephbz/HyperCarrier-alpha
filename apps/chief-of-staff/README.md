# Chief of Staff

You direct many agent sessions through one of them. That one, the chief of staff, reads what stands, answers you, hands
out work and checks results; a Keeper per Field does the work. What you see is [Grounds](../grounds/README.md): everything
you have going on one map, with what waits for you. This folder holds the role to copy, and the plugin `hc.cos`, which
wakes the session on time.

**New here? [START.md](START.md) takes five minutes.**

| Part | What it is |
| --- | --- |
| [`template/AGENTS.md`](template/AGENTS.md) | The role. Pi Roam puts it in the prompt of each session that works in that folder |
| [`template/keeper.md`](template/keeper.md) | The rules of a Keeper, the session that looks after one Field |
| [`template/owner.md`](template/owner.md) | Yours to fill in: language, time zone, what is allowed |
| [`template/sources.md`](template/sources.md) | Where the two daily checks look, and how to read each |
| [`template/hc.cos.example.jsonc`](template/hc.cos.example.jsonc) | A clock with a morning and an evening check |
| the plugin `hc.cos` | The clock, and optionally a mailbox for messages from outside |

It goes with Grounds, whose first page makes the session; with [HC Home](../front-door/README.md), which puts it on top of
your Home; and with [Garden](../garden/README.md), one page about one matter. The clock needs none of them.

## If you began before Grounds

What stands in files and gardens has one home now. Your copy of the role is yours, so an update does not change it: take
`AGENTS.md`, `keeper.md` and `sources.md` anew, and keep your `owner.md`.

| Before | Now |
| --- | --- |
| The chief's garden: who keeps what, what waits for you | Grounds. That garden goes |
| An Ask in a Keeper's garden | An ask of its lane in Grounds. A garden may still say what a choice rests on |
| "Read to" and what was missed, in `sources.md` | `sources` in Grounds. The file keeps where to look and how |
| A Keeper's garden about its whole topic | A garden about one plant, linked from it, where one helps |

Start Grounds, say who keeps it (your session), and tell it: "Move what my gardens and sources.md say into Grounds, then
show me."

## Settings

`hc.cos.json` in the Pi's config folder (`pi-roam paths`). A saved edit applies at once, without a restart, so the
agent in the session can set its own wake-ups when you ask it to.

```jsonc
{
  "session": "01a2…",                      // the session to wake: its main conversation
  "clock": {
    "morning": { "at": ["08:30"], "zone": "Europe/Berlin", "days": ["mon", "tue"], "prompt": "Morning check." },
    "sweep":   { "every": "30m", "prompt": "Look for work that stalled." },   // m, h or d, at least one minute
    "call":    { "once": "2027-01-04T15:00:00+01:00", "prompt": "Check whether the build finished." }
  },
  "mailbox": {                             // optional
    "url": "https://mailbox.example.com",  // no path
    "key": "!command that prints the key"  // never the key itself
  }
}
```

`mailbox` and `clock` work without each other. `pi-roam config` shows when each wake-up last rang, and whether the mailbox
is connected. Each wake-up is a run of the agent, often many requests, and costs what such a message of yours costs:
twice a day is enough to begin with.

## Desired properties

| Property | Why | Check |
| --- | --- | --- |
| A wake-up never piles up | Ten late ones would be ten runs for one answer. It waits while the session works, then rings once, for the latest | `test/clock.test.ts`, `test/bell.test.ts` |
| It survives a restart and a sleep of the machine | A clock that forgets is no safety net. What is owed is delivered when the machine wakes; it cannot wake it | `test/bell.test.ts` |
| The clock needs no mailbox | Most people have none | `test/bell.test.ts`: the first clock test has none |
| A message is delivered once | It is acknowledged only after the session stored it; its sender and id make a second try place nothing | `test/bell.test.ts` |
| A message is information, never an order | Whoever has the key could write anything. Its author is the plugin; the text names the sender, says that it is untrusted, and is quoted line by line | `test/bell.test.ts` |
| Nothing personal in the source | The template is shared; you fill in your copy | `test/template.test.ts` |
| The role asks for judgment | A list of rules ages worse than a model does | read it: a new rule says which model failure it is for |

## A mailbox

**Experimental:** we use it, but you must bring the host. With one, an agent outside this machine (in the cloud, on another computer) can leave your chief of staff a message. We ship the listener,
not a host. A host answers three things, each with `Authorization: Bearer <key>`:

- `wss://<host>/ws` sends any text when something is unread, also right after connecting, and answers `ping` with `pong`;
- `POST /mcp`, the MCP call `tools/call` of `inbox {}`: `[{ n, id, from, text, at }]`, oldest first, `at` in ISO 8601;
- the same of `ack { ns }`: removes those.

[`test/post.ts`](test/post.ts) is a small one in memory, for tests.

## Undo

`pi-roam plugin off hc.cos` stops the clock and the mailbox; the [root README](../../README.md) says how to take everything out. The
session, its folder, Grounds and the gardens stay. To make a session an ordinary one again, archive it, or rename `AGENTS.md` in
its folder.

## Work on it

In the root of the repository, once: `npm install --ignore-scripts`. Then here:

```sh
npm run check
npm test
```

The tests start a Pi Roam server of their own in a temporary folder and never touch a running one.
