---
purpose: Record how each model answer arrived over time, so that a study can tell waiting from writing.
scope: One small record per answer, in the session's own store, and how it is observed.
out-of-scope: Judging speed (trace-analytics), showing it, and usage or cost (../metrics).
---

# Timing of answers

Pi Roam stores when a request started and how long it took. It does not store
when the first text arrived or where the stream paused. This part does.

## Desired properties

1. **The request is never affected.** Nothing waits for a record. If one cannot
   be made or stored, it is missing. *Check:* `timing.test.ts`, "a request does
   not notice".
2. **Facts only.** A record says what was seen and how finely. What was not seen
   is absent, never zero. Whether a record is good enough is for its reader to
   decide. *Check:* the same file, "nothing seen".
3. **No text, and nothing a model sees.** A record is a document beside the
   conversation: it is no entry and changes neither context nor usage.
   *Check:* the same file, "beside the conversation"; `worker.test.ts` for a restart.

## The record

Document kind `hc.ampi.answer-timing`, version 1, one for each assistant entry,
under the entry's conversation; its key is the entry's id. All times are
milliseconds.

| Field | Meaning |
| --- | --- |
| `start` | When the request started; the entry's own `timestamp` |
| `ttft` | From `start` to the first text, thinking or tool arguments seen |
| `firstKind` | Which of the three came first: `text`, `thinking` or `tool` |
| `stream` | From the first content seen to the last |
| `stall`, `stalls` | Total length and number of pauses of 500 ms or more within `stream` |
| `updates` | How many times new content was seen |
| `resolution` | The step in which content is seen |

In `store.sqlite` it is the `content` of the row in `chord_revisions` whose
`document_id` is the `id` of the row in `chord_documents` with this kind, the
key, the owner `pi.harness.durable` and the namespace `conversation:<id>`.

`responseId`, the model, the usage and the total time are in the entry.

## Limits

- Pi Roam shows an answer in steps of 100 ms, so `ttft` is about one step late
  and `stream` up to two steps short. *Check:* `timing.test.ts`, "waiting,
  writing and pauses"; `REAL=1` measures it on the real clock. An answer that streams for less
  than a step has only `start`, `updates: 0` and `resolution`.
- Calls made before this existed have no record. Neither has an answer that was
  under way when the session's process stopped.
