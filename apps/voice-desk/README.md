# Voice Desk

**Experimental.** One person uses it; it has no automated tests, and both voice services may change under it.

A Mac menu-bar app for a long voice call that runs your Pi Roam sessions while you work in other apps, and the small
Pi plugin it talks to.

- `app/`: the Swift app, for a Mac with Apple silicon and macOS 15. `app/build.sh` builds, signs and installs `~/Applications/Pi Voice.app`; it
  needs the Xcode command line tools. With more than one Pi on the Mac, it takes the one named `default`;
  `defaults write dev.deephbz.pivoice pi <name>` names another.
- `plugin/`: `hc.voice-desk`, one server command (`voice`) to list, read, message, start and stop sessions.
  It comes with HyperCarrier ([install](../../README.md#install)) and listens on the Pi's private socket only, which just your macOS
  user can open. Its app on Home, Voice Desk, shows how much you talked.

Control-Option-V starts and ends a call; Control-Option-M mutes. The menu has the voice models
and the settings of the chosen one (`app/Sources/Engines.swift`).

| Engine | Ears and voice | Brain | Cost |
| --- | --- | --- | --- |
| GPT Live | GPT Live over WebRTC, full duplex | a Codex thread with only the Pi tools | the ChatGPT sign-in of the `codex` CLI |
| Gemini Duplex 1 | a live interaction over WebRTC, full duplex | the same model's reasoning half | Gemini credits, $0.09 a minute plus reasoning |
| Gemini 4 Live | `BidiGenerateContent` over WebSocket | the voice model itself | Gemini credits, about $0.02 a minute |

Behaviour that matters:

- Every call starts on an empty conversation. New in the panel, or New Conversation in the menu, does so within a call.
- A GPT Live call ends after two hours. The app replaces it in a quiet moment before that, and after a lost
  connection, sleep or a Codex crash, seeded with the last lines said.
- Gemini's key is a Google model provider in Pi, best at Global. The app gets only a short-lived token for each call.
- Duplex takes no text during a call, and its first exchange reaches the tools in only about half of the calls (measured
  in December 2026; later ones did). So Pi speaks to it with a synthetic voice only it hears: a hello at the start, and
  news when a session finished. It may still say that it did something it did not do: the log line names each real action.
- Work sent by voice is watched; its answer is spoken when the session finishes.
- Messages reach a session as from the plugin "Pi Voice (the owner, by voice)", not as typed by you, since a model
  words them.
- New sessions take the model of your most recent session: Pi's session defaults may name none.
- Codex's realtime API and Pi Roam's plugin API are both experimental and may break with an update.

Tests: `PIVOICE_WAV=<file>` speaks from a file instead of the microphone, unseen and unheard,
`PIVOICE_CALL_SECONDS=<n>` shortens a call, `PIVOICE_TRACE=1` writes the transcript to the log (off otherwise),
`PIVOICE_EVENTS=1` also Gemini's raw events, `PIVOICE_LOG=<file>` keeps a test out of the usage totals,
`PIVOICE_ENGINE=live|duplex|gemini4`, and `--start` starts a call. Launch with `open -n --env`, so macOS asks its permission
questions for this app. Log: `~/Library/Logs/PiVoice.log`.
