// What the gardener reads. Every sentence costs tokens in each request of a session with a garden: keep what changes
// what it does.

/** The parts and how to keep the page: with the planting tool, and in the prompt once a garden stands. */
export const PARTS = `The garden is JSX in one file, \`export default <Garden title="…" now="what is under way, one line">…</Garden>\`. Parts:
- <Node id title state="idea|todo|doing|waiting|done|dropped" needs="other-id, …">: a topic, a step, a component. Nest freely. state is optional: a group needs none.
- <Choice id title pick="node-id">: its nodes are the options; leave pick out while it is open.
- <Claim id title standing="assumed|supported|insight|overturned">: what is believed. An overturned claim stays, with why.
- <Ask id title options={["A", { name: "B", label: "shown instead of the name", gain: "…", cost: "…" }]} suggest="A" by="YYYY-MM-DD" answer="…" ref="lane/id">: only what the person must decide. ref: its id where the answer is kept, if not here.
- <Figure title><svg viewBox="…">…</svg></Figure>: tone="accent|good|warn|bad|muted" for colour.
Any part may also say from="evidence; more evidence", checked="YYYY-MM-DD" (the day you last held it against the facts; after a week the page says so), and waits="a session, a person, YYYY-MM-DD" (on that day it comes to the front).
Text between tags is Markdown (lists, tables, links). Write &lt; &gt; &#123; &#125; for < > { }. Plain JavaScript (const, map, your own <Part/> functions) works, and \`data\` holds the facts of data_file; no imports, no styles, no scripts on the page. Every part needs a lasting id. Numbers (2.1) come from the place.`;

export const TENDING = `The transcript says what happened; the garden says what stands now. A person reads it instead of scrolling back.
- Tend it in the same turn, before your answer, when something it shows changed or a new topic, step, choice, finding or question came up. One call per turn. Skip it when nothing on it changed.
- Write it for someone who has read nothing else: short, current, no history ("was X, now Y" belongs to git), no summary of the conversation.
- Put detail where it belongs (step 2 grows inside step 2) and keep the order of the rest. Fold what is finished with state="done"; drop what no longer matters by naming it in removes.
- Words of the person's are kept. Change them only with a reason in overrides.
- A garden-notes message holds the person's notes on parts. Do what they ask, and name each note's id in resolves with the change that takes it up.`;
