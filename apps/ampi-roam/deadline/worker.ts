// A command that names no `timeout` ends after a while. Pi Roam's own bash waits for ever: a test run that never
// exits keeps its agent "working", and every agent that waits for it. An error that arrives puts the agent that ran the command back to work, so nobody else has to watch it. A named timeout stands.
// Nor does a command wait for an editor, a pager or a password that no person will see: `git rebase --continue`
// would open one and wait.
import { type Extension, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { ampiPlugin } from "../plugin.ts";

type Tool = NonNullable<Extension["tools"]>[number];

/** Seconds. Long enough for a slow build or test run that named no timeout; what takes longer has most likely hung. */
const DEADLINE = 3600;

/**
 * Added to the environment of an agent's commands. What a command sets itself wins. Git's editor is set as
 * configuration because GIT_EDITOR would also win over `git -c core.editor=...`, which agents write; and not
 * `sequence.editor`, which would win over GIT_EDITOR in `git rebase -i`. Without a terminal the editor keeps the text it
 * is given: a rebase goes on, a commit without a message fails. A server that an agent starts passes this environment
 * on to the terminals it opens, where a person types: there it is the editor of that person.
 */
const UNATTENDED = {
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "core.editor",
	GIT_CONFIG_VALUE_0: 'f() { [ -t 0 ] || return 0; eval "$(git config --global core.editor || echo "${VISUAL:-${EDITOR:-vi}}") \\"\\$@\\""; }; f',
	GIT_TERMINAL_PROMPT: "0",
	GIT_PAGER: "cat",
	PAGER: "cat",
	EDITOR: "true",
	VISUAL: "true",
	// The machine's own setup of an agent's shell, if there is one (../README.md): when macOS opens Pi Roam at login the PATH is bare,
	// and no command installed under the home folder is found. Bash itself puts in HOME, that of the machine the command
	// runs on, which over SSH is not this one. It passes over a file that is not there.
	BASH_ENV: "$HOME/.config/pi/agent-env.sh",
};

type Api = Parameters<Tool["execute"]>[1];

/** `api` whose environment runs a command with UNATTENDED. */
function unattended(api: Api): Api {
	const { env } = api;
	if (env === undefined) return api;
	const exec: typeof env.exec = (command, options, context) => env.exec(command, { ...options, env: { ...UNATTENDED, ...options?.env } }, context);
	return changed(api, { env: changed(env, { exec }) });
}

/** `target` with other values for some properties; the rest is read from `target` itself, whose fields may be private. */
function changed<T extends object>(target: T, values: Partial<T>): T {
	return new Proxy(target, {
		get: (_, key) => {
			if (Object.hasOwn(values, key)) return values[key as keyof T];
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export function deadlineExtension(seconds = DEADLINE) {
	const length = seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;
	const wrap = (bash: Tool): Tool => ({
		...bash,
		description: bash.description.replace("Optionally provide a timeout in seconds.", `Without a timeout a command ends after ${length}; give one for a command that needs longer.`),
		parameters: described(bash.parameters, `Timeout in seconds (optional, ${seconds} without one)`),
		execute: async (args, api, context) => {
			const given = args as { timeout?: number };
			const quiet = unattended(api);
			if (given.timeout !== undefined) return bash.execute(args, quiet, context);
			try {
				return await bash.execute({ ...given, timeout: seconds } as typeof args, quiet, context);
			} catch (error) {
				if (!(error instanceof Error) || error.message !== `Command timed out after ${seconds} seconds`) throw error;
				throw new Error(`The command was still running after ${length} and was ended, so files it wrote may be incomplete. Find out why it did not finish: a test or a server may hold the process open. If it really needs longer, run it again with a timeout.`);
			}
		},
	});
	return defineExtension({ name: ampiPlugin.id("deadline"), wraps: [{ kind: "tool", tool: "bash", wrap }] });
}

/** `schema` with another description of its `timeout`; as it is if it has none. */
function described(schema: Tool["parameters"], description: string): Tool["parameters"] {
	const { properties } = schema as { properties?: Record<string, object> };
	if (properties?.timeout === undefined) return schema;
	return { ...schema, properties: { ...properties, timeout: { ...properties.timeout, description } } } as Tool["parameters"];
}
