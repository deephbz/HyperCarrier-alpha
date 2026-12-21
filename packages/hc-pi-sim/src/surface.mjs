// Agent surface capture: what an extension puts in front of the model, read from recorded provider requests.
// Scope: the anthropic request family (system, tools, messages). Golden files pin the surface so a wording,
// schema or tool-inventory change shows up as a reviewable diff instead of passing silently.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SimWorld } from './world.mjs';

const textOf = system => typeof system === 'string' ? system : (system ?? []).map(block => block.text ?? '').join('\n');
const linesOf = system => textOf(system).split('\n');

function block(entry) {
  if (typeof entry === 'string') return entry;
  if (entry.type === 'text') return entry.text;
  if (entry.type === 'tool_use') return { tool_use: entry.name, input: entry.input };
  if (entry.type === 'tool_result') return { tool_result: Array.isArray(entry.content) ? entry.content.map(block) : entry.content, ...(entry.is_error ? { is_error: true } : {}) };
  if (entry.type === 'thinking') return { thinking: entry.thinking };
  return { [entry.type]: true };
}
const message = entry => ({ role: entry.role, content: Array.isArray(entry.content) ? entry.content.map(block) : entry.content });
const samePrefix = (previous, next) => previous.length <= next.length && previous.every((entry, index) => JSON.stringify(message(entry)) === JSON.stringify(message(next[index])));

/** Baseline: the system lines and tool names Pi sends with no extension loaded. Opens and closes its own world. */
export async function captureSurfaceBaseline(options = {}) {
  const world = await SimWorld.create({ seed: 1, ...options, extensionPaths: [], extensionFactories: [], replies: [{ text: 'Baseline' }] });
  try {
    await world.prompt('Baseline');
    const body = world.requests[0].body;
    return { root: world.root, systemLines: linesOf(body.system).map(line => line.replaceAll(world.root, '<root>')), tools: (body.tools ?? []).map(tool => tool.name) };
  } finally { await world.close(); }
}

/**
 * Surface of one world: extension tools with the request indexes where each was offered, system lines absent from the
 * baseline, and per-request messages added since the previous request (or the full list when the history was rewritten).
 * `normalize(value)` runs last on the whole surface; the world root is always replaced by `<root>`.
 */
export function captureAgentSurface(world, { baseline = { systemLines: [], tools: [] }, normalize = value => value } = {}) {
  if (world.family !== 'anthropic') throw new Error(`captureAgentSurface supports the anthropic family, not ${world.family}`);
  const baseLines = new Set(baseline.systemLines), baseTools = new Set(baseline.tools);
  const tools = new Map(), system = [], requests = [];
  let previous = [];
  world.requests.forEach((request, index) => {
    const body = request.body;
    for (const tool of body.tools ?? []) {
      if (baseTools.has(tool.name)) continue;
      const shape = { name: tool.name, description: tool.description, input_schema: tool.input_schema };
      const seen = tools.get(tool.name);
      if (!seen) tools.set(tool.name, { ...shape, requests: [index] });
      else {
        assert.deepEqual({ name: seen.name, description: seen.description, input_schema: seen.input_schema }, shape, `tool ${tool.name} changed shape at request ${index}`);
        seen.requests.push(index);
      }
    }
    for (const line of linesOf(body.system).map(text => text.replaceAll(world.root, '<root>')))
      if (!baseLines.has(line) && !system.includes(line)) system.push(line);
    const messages = body.messages ?? [];
    const rewritten = !samePrefix(previous, messages);
    requests.push({ request: index, ...(rewritten && index > 0 ? { rewritten: true } : {}), added: (rewritten ? messages : messages.slice(previous.length)).map(message) });
    previous = messages;
  });
  const surface = JSON.parse(JSON.stringify({ tools: [...tools.values()], system, requests }).replaceAll(JSON.stringify(world.root).slice(1, -1), '<root>'));
  return normalize(surface);
}

/**
 * Compare a surface with its golden JSON file. HC_PI_SIM_UPDATE_GOLDEN=1 rewrites the file instead (refused under CI).
 * Call it after world.close(): an open world refuses host file effects outside its root.
 */
export function assertSurfaceGolden(surface, goldenPath) {
  const text = `${JSON.stringify(surface, null, 2)}\n`;
  if (process.env.HC_PI_SIM_UPDATE_GOLDEN === '1') {
    if (process.env.CI) throw new Error('HC_PI_SIM_UPDATE_GOLDEN is refused under CI; regenerate goldens locally and review the diff');
    mkdirSync(dirname(goldenPath), { recursive: true }); writeFileSync(goldenPath, text); return;
  }
  if (!existsSync(goldenPath)) throw new Error(`missing surface golden ${goldenPath}; create it with HC_PI_SIM_UPDATE_GOLDEN=1 and review it`);
  assert.deepEqual(JSON.parse(text), JSON.parse(readFileSync(goldenPath, 'utf8')),
    `agent surface differs from ${goldenPath}; if the change is intended, rerun with HC_PI_SIM_UPDATE_GOLDEN=1 and review the diff`);
}
