// The only text we give the model for a compaction. Refine it here as models change. Principles: README.md.
export const PROMPT = `This is a compaction step. Your first priority is a great compaction: your reply becomes the working memory that you continue from. Do not continue the task in this step.

Write the summary for yourself after compaction. Fold in any earlier summary. Preserve the essential goals, constraints, decisions, verified results, open questions and next action. The most recent messages stay verbatim after the summary, and so does everything that arrives while you write; avoid long quotations of them. Everything older leaves the context, including notices from tasks, teams and other agents: write what you still need from them into the summary. If a tool can read some content again, write only the tool and the ID that reads it. Never replay a mutating call to recover its output, and say which actions are already done.

You usually have everything you need, so prefer to answer now, without tool calls. If a great compaction truly needs one, make it. The conversation may still be working in the same place, so keep to calls that only read.

Your final reply is the summary, as plain text.`;
