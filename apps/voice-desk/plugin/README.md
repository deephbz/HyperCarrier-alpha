# Voice control

The server command `voice` for the Pi Voice Mac app: `{ op: "sessions" | "read" | "send" | "new" | "stop" | "places" | "gemini" }`
over the data directory's socket, as the owner. No agent tool, nothing stored.

`gemini` makes a short-lived token for one Gemini voice call (`gemini.ts`), with the key of a Google model provider in Pi:
the key stays in the vault and is never answered.

The Voice Desk app (its tile on Home while pi.onboarding is off, or Switch app in the command menu) shows the owner total call time, messages, calls and days, for the whole Pi.
It counts them from the Mac app's logs, `~/Library/Logs/PiVoice*.log` (`usage.ts`). See the repository's README.
