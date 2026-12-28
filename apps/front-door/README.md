# HC Home

You direct many agent sessions through one of them, a chief of staff. That session should be the first thing you see and
one press away, not one more row in a long list. HC Home is a Home of your own in place of Pi Roam's: the session
on top, your apps below it, one way to Settings. The plugin is `hc.home`, its app `hc.home.app`.

## What it adds

- **HC Home**: a large card for the session, with how many asks wait for you and whether it works; a tile per app;
  Settings in the corner. On a phone, one column.
- **Coding's rail**: the session's row above New, Search and the list, in place while the list scrolls. In a collapsed
  rail it is the glyph with its count; on a phone it is first in the drawer.
- **A command**, "Open Chief of Staff", in ⌘K, with the key ⌘J on a Mac. Change the key in Settings → Keyboard shortcuts.
- **Settings → Original Home**: Pi Roam's own Home, unchanged.

The command keeps its name when `title` calls the session something else. Inside a widget's frame the key does nothing: Pi
Roam gives a frame its own keys. Press beside the frame first, or use the row in the rail.

Without settings, HC Home lists every app; besides it, only the Original Home row in Settings is added.

## Install, choose, undo

It comes with HyperCarrier: the [root README](../../README.md) installs it. No restart is needed.

Then Settings → Preferences → This Pi → Start app: HC Home. The Pi mark and `/` lead there from then on. To go back,
choose Home there, which is Pi Roam's own. Do that first if you also turn the plugin off (`pi-roam plugin off hc.home`): without it, Pi Roam opens Coding.

## Settings

`hc.home.json` in the Pi's config folder (`pi-roam paths`). A saved edit applies at once. Every part is optional.

```jsonc
{
  "top": {
    "session": "01a2…",                 // the session on top
    "title": "Chief of Staff",          // what to call it; this is the default
    "board": {                          // only if you keep your asks on a board of your own, see below
      "workspace": "01a2…",
      "widget": "01a2…",
      "open": ["Part done"],            // answers that leave an ask open
      "later": { "answer": "Remind me later", "days": 2, "zone": "Asia/Tokyo" }
    }
  },
  "apps": [                             // the tiles, in order; without it, a list of every app
    "pi.coding.app", "hc.garden.app", "hc.ampi.app", "hc.studies.app",
    { "app": "some.other.app", "glyph": ["...y...", ".c.y.b.", "cc.y.bb", ".c.y.b.", "...y..."] }
  ]
}
```

`pi-roam config` shows whether the file is read and what in it can't be used. An app that isn't installed is left out. A glyph is rows of cells: `c` coral, `y` yellow, `b` blue, `s` cyan, `.` none.
AmPi's, Gardens' and Studies' rows leave Coding's rail while `apps` lists them: HC Home holds them, and ⌘K opens them. Their plugins
are not changed.

## What counts as waiting

What waits in the [Grounds](../grounds/README.md) the session keeps: each ask from the day it comes to the front. Without
one, the questions in the session's [garden](../garden/README.md) that you have not answered. Without either there is no
number.

**A board instead.** With `board`, the count comes from the shared state of an HTML widget, which holds:

| Key | Value |
| --- | --- |
| `entry:<key>` or `x:entry:<key>` | `{ kind, by?, from?, stalls? }`: an ask is `choose` or `do`; `by` its last day, `from` its first, `stalls` what stands still without an answer |
| `said:<key>` | `{ option?, at }`: your answer, and when |

An ask with neither `by` nor `stalls` presses nobody and never counts. Another counts from its first day, else from a
week before its last, else at once, until an answer closes it. `later`'s answer hides it for those days, never past the
day before its last.

## Desired properties

| Property | Why | Check |
| --- | --- | --- |
| The count is right or absent | A false 0 hides work, an old number sends you for nothing | `test/waiting.test.ts`; no number while the garden or the board can't be read, and the questions of a real Grounds and a real garden in `test/front-door.test.ts` |
| The session is one press away on every page | It is the point of the plugin | `test/front-door.test.ts`: rail open, scrolled, collapsed, phone drawer; the key on four pages, ⌘K |
| No dead button | A press that does nothing costs trust | the same file: a session that can't be opened has no link, row or key, and HC Home says so |
| Everything returns when it is off | It is one person's taste | it changes nothing of Pi's or of another plugin's; the test runs it without settings |
| Nothing personal in the source | The source is shared | sessions, names and the board's words are settings |
| Only the Pi's owners see it | The count and the session are theirs | `admitOwner`; others get the list of apps |

## Work on it

In the root of the repository, once: `npm install --ignore-scripts`. Then here:

```sh
npm run check
npm test
```

The browser tests need `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`; with `PI_ROAM_SHOTS=<folder>/` they keep their
pictures. They start a Pi of their own and never touch a running one.

Pi Roam offers no place for a row that stays above New and the list, so `rail.tsx` and `rail.module.css` know its page
(`data-coding-sidebar`, `data-coding-drawer-kept`, `data-coding-compact-top`). If a later Pi Roam renames these, the row is
drawn below New instead and scrolls with the list. The browser test fails then.
