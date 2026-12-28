# Security

Report a vulnerability privately with
[GitHub's form](https://github.com/deephbz/HyperCarrier-alpha/security/advisories/new). Do not open an issue for it, and
leave out private session content. We fix the newest release only.

What to know before you install:

- A Pi Roam plugin's server code runs with your rights on your machine, as any program you start does. These seven do.
- Agents can read and write to every session their owner can (AmPi's reach tools). So a person you let write in one of your
  sessions can ask its agent about the others: turn `hc.ampi` off before you share. A message from another agent or from a
  mailbox is marked with its sender. That is a label, not a barrier against a hostile text.
- A garden's code is written by an agent. It runs in a Node process without file, network or child-process access, for 2
  seconds, and the browser gets checked data only.
- Grounds holds what you and your agents wrote, unencrypted, in the Pi's data folder with its history. An agent writes there only
  if you named its session. What agents write is shown as text and Markdown, never run as code.
- The Voice Desk command listens on the Pi's private socket, which only your user can open. The Mac app is built and signed on
  your machine.
