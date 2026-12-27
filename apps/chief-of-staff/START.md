# Ten minutes to your chief of staff

At the end you have one session that keeps the overview, a garden, a first keeper and a clock that wakes your chief of
staff twice a day. You need HyperCarrier ([install](../../README.md#install): three commands) and Pi Roam signed in to a model:
its first page asks for that.

## 1. Copy the role (1 minute)

```sh
mkdir ~/chief-of-staff
curl -fsSL https://github.com/deephbz/HyperCarrier-alpha/archive/refs/tags/v0.3.0-alpha.1.tar.gz |
  tar xz -C ~/chief-of-staff --strip-components=4 HyperCarrier-alpha-0.3.0-alpha.1/apps/chief-of-staff/template
```

`~/chief-of-staff` is yours now: edit it, and an update won't touch it. Open `owner.md` there and fill in the four lines from "Call me" on. The rest can wait: your chief of staff
can ask you.

## 2. Make the session (2 minutes)

In Pi Roam open **Coding**. Above the message box press **Work without a project**, then **New project…**. Click its name, "Project", and call it
"Chief of Staff"; at Folder press **Choose**, **Browse…** and `~/chief-of-staff`; then **Make**. Choose your best model below the message
box, and send:

> Name this session "Chief of Staff". Read owner.md and sources.md, and ask me what you need to fill the gaps, at most
> three questions. Then start your garden: who keeps what, and what waits for me.

It knows its role without being told: Pi Roam reads `AGENTS.md` from the folder a session works in. If it answers like an
ordinary agent, check that the session works in `~/chief-of-staff`.

## 3. Look at the garden (1 minute)

The garden opens beside the conversation. Tap **Note** on any part to say what is wrong, or answer a question right there. Then press
**Send together**: the session gets all of it as one message. An almost empty garden is right for the first day.

## 4. Add the first keeper (3 minutes)

A keeper is a session that looks after one topic. Pick a real one with a folder of its own. In **Coding** press **New**, make a project of that folder as in step 2, and send the
keeper its first message yourself. From then on the two can write to each other.

> Name this session after our topic: (name). You are its keeper. Your rules are in ~/chief-of-staff/keeper.md: read them first. The goal: (one sentence). Done means:
> (one sentence). Then start your garden.

Then tell your chief of staff:

> The session "(its name)" is the keeper of (the topic). Read its garden, put it in yours, and tell me if its goal is unclear.

Later say "which keeper should take this?", and it proposes a session. It cannot make one by itself: Pi Roam gives an agent rights in its
own session only. It may ask you for more; whether it gets them is up to you.

## 5. Set the clock (1 minute)

Ask your chief of staff, and it wakes itself from then on:

> Set your clock. Copy the example hc.cos.example.jsonc in your folder to hc.cos.json in this Pi's config folder (`pi-roam paths` names it; make it if it is missing), with your own session id
> and my time zone from owner.md. Then add a wake-up named "test", once, two minutes from now, and tell me when it rang.

`pi-roam config` shows the wake-ups and when each last rang. By hand it is the same file.

## 6. Put it on top (1 minute)

> Write hc.home.json in the same config folder, so that this session is on top of my HC Home:
> {"top": {"session": "<your id>"}, "apps": ["pi.coding.app", "hc.garden.app", "hc.ampi.app", "hc.studies.app"]}

In Settings → Preferences → This Pi → Start app, choose **HC Home**. The session is now the first thing you see, and ⌘J opens
it from anywhere on a Mac.

## Tomorrow

- Your morning check arrives by itself. If it told you nothing useful, say so: it can change its own prompt.
- Gardens, in the app switcher, shows all gardens on one page.
- Add a keeper when a topic keeps coming back, not before. Three good ones beat ten idle ones.

## If something doesn't work

| You see | Do |
| --- | --- |
| The clock never rings | `pi-roam config`: is `hc.cos.json` read, is the session id right? A sleeping machine rings when it wakes |
| "Not taken by the session" | The session is archived, or has no model |
| The chief does the work itself | Say "which keeper should take this?". It should hand out what takes longer than a minute |
| You want it gone | [Undo](README.md#undo) |
