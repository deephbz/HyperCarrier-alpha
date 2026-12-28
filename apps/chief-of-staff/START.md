# Five minutes to your chief of staff

At the end you see everything you have going on one map, one session that keeps it, and a clock that wakes that session
twice a day. You need HyperCarrier ([install](../../README.md#install): three commands) and Pi Roam signed in to a model:
its first page asks for that.

## 1. Say what you have going (2 minutes)

Open **Grounds** in the app switcher. Write everything that is on your mind, in one message and in any order, and press
**Send it**. That makes a session named "Chief of Staff" and hands it your words. It proposes a few Fields and puts what
you said in them. **Show me an example first** fills the page with an invented one, which goes with one press.

Is a Field wrong, or something missing? Note it on the page, or say it in the box below. An almost empty map is right for
the first day.

## 2. Give it its role (2 minutes)

Open the session from **Coding** and send it this:

> Fetch your role: run `mkdir -p ~/chief-of-staff && curl -fsSL https://github.com/deephbz/HyperCarrier-alpha/archive/refs/tags/v0.3.0-alpha.2.tar.gz | tar xz -k -C ~/chief-of-staff --strip-components=4 HyperCarrier-alpha-0.3.0-alpha.2/apps/chief-of-staff/template`.
> Then make ~/chief-of-staff the folder of this session, read AGENTS.md, owner.md and sources.md there, and ask me what
> you need to fill the gaps in owner.md, at most three questions.

`~/chief-of-staff` is yours from then on: edit it, and an update won't touch it. Pi Roam reads `AGENTS.md` from the folder
a session works in. If it answers like an ordinary agent, check that folder.

## 3. Set the clock and put it on top (1 minute)

> Set your clock. Copy hc.cos.example.jsonc from your folder to hc.cos.json in this Pi's config folder (`pi-roam paths` names it; make it if it is missing), with your own session id
> and my time zone from owner.md. Then add a wake-up named "test", once, two minutes from now, and tell me when it rang.
> Also write hc.home.json there, so that you are on top of my HC Home:
> {"top": {"session": "<your id>"}, "apps": ["hc.grounds.app", "pi.coding.app", "hc.garden.app", "hc.ampi.app", "hc.studies.app"]}

`pi-roam config` shows the wake-ups and when each last rang. In Settings → Preferences → This Pi → Start app, choose
**HC Home**. The session is now the first thing you see, and ⌘J opens it from anywhere on a Mac.

## Later: the first Keeper

A Keeper is a session that looks after one Field. Add one when a Field keeps coming back, not before. In **Coding** press
**New**, make a project of the folder it works in, and send:

> Name this session after our topic: (name). You are its Keeper. Your rules are in ~/chief-of-staff/keeper.md: read them first. The goal: (one sentence). Done means:
> (one sentence).

Then tell your chief of staff:

> The session "(its name)" keeps the Field (name). Give it its lane in Grounds, and tell me if its goal is unclear.

From then on the Keeper puts what needs you on the map itself, and your answers there go straight to it. Your chief of
staff cannot make a session by itself: Pi Roam gives an agent rights in its own session only. It may ask you for more;
whether it gets them is up to you.

## Tomorrow

- Your morning check arrives by itself. If it told you nothing useful, say so: it can change its own prompt.
- Three good Keepers beat ten idle ones.

## If something doesn't work

| You see | Do |
| --- | --- |
| Your words stay "not sent" in Grounds | The session has no model, or is archived. Then press Send again |
| The clock never rings | `pi-roam config`: is `hc.cos.json` read, is the session id right? A sleeping machine rings when it wakes |
| "Not taken by the session" | The session is archived, or has no model |
| A Keeper says that it keeps nothing in Grounds | Your chief of staff has not given it a lane yet |
| The chief does the work itself | Say "which Keeper should take this?". It should hand out what takes longer than a minute |
| You want it gone | [Undo](README.md#undo) |
