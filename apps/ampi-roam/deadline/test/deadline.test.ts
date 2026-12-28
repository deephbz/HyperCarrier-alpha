// A command that would wait for a person does not. A command that never ends comes back as an error its agent can act on; one with its own timeout keeps it. Real
// commands under Pi Roam's own bash, with a deadline of a second; then the whole plugin, for what a model is told.
// First, so that also a direct `node --test` works in a fresh HOME: a test below writes and removes ~/.config/pi/agent-env.sh.
import "../../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, testServer, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { createCodingTools, fauxAssistantMessage, fauxText, NodeExecutionEnv, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { deadlineExtension } from "../worker.ts";

type Tool = NonNullable<ReturnType<typeof createCodingTools>["tools"]>[number];
const bash = createCodingTools().tools!.find(({ name }) => name === "bash")!;
const wrapped = (seconds?: number) => {
	const [wrap] = deadlineExtension(seconds).wraps!;
	assert.ok(wrap?.kind === "tool" && wrap.tool === "bash");
	return (wrap.wrap as (tool: Tool) => Tool)(bash);
};

describe("a command", () => {
	let folder: string, said = "";
	const run = async (args: { command: string; timeout?: number }, home?: string) => {
		said = "";
		const api = {
			env: new NodeExecutionEnv({ cwd: folder, ...(home === undefined ? {} : { shellEnv: { ...process.env, HOME: home } as Record<string, string> }) }), diagnostic() {},
			output: (text: string) => { said += text; }, retainedOutput: () => ({ text: said, truncated: false }),
		} as unknown as ToolExecutionApi;
		const from = Date.now();
		try {
			await wrapped(1).execute(args as never, api, ctx);
			return { took: Date.now() - from };
		} catch (error) {
			return { took: Date.now() - from, error: (error as Error).message };
		}
	};
	before(() => { folder = mkdtempSync(join(tmpdir(), "deadline-")); });
	after(() => rmSync(folder, { recursive: true, force: true }));

	// A case fails, a server keeps the process, and nobody hears of it.
	it("that is a finished test run held open by a server ends, and says why", async () => {
		writeFileSync(join(folder, "held.test.mjs"), 'import { createServer } from "node:http"; import { test } from "node:test";\ntest("x", () => { createServer().listen(0); throw new Error("broken"); });');
		const { error, took } = await run({ command: "env -u NODE_TEST_CONTEXT node --test held.test.mjs" });
		assert.match(error ?? "", /still running after 1 seconds and was ended.*with a timeout/);
		assert.ok(took < 15_000, `${took} ms`);
	});
	it("with a timeout of its own runs that long", async () => {
		assert.equal((await run({ command: "sleep 2; echo done", timeout: 20 })).error, undefined);
		assert.match(said, /done/);
		assert.equal((await run({ command: "sleep 20", timeout: 2 })).error, "Command timed out after 2 seconds");
	});
	// An editor would wait in a command that no person sees.
	it("opens no editor and asks no person, unless it names an editor itself", async () => {
		const before = { ...process.env };
		Object.assign(process.env, { EDITOR: "sleep 30;:", VISUAL: "sleep 30;:", GIT_CONFIG_GLOBAL: join(folder, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });
		writeFileSync(join(folder, "gitconfig"), '[user]\n name = t\n email = t@example.invalid\n[core]\n editor = "printf owner >"\n pager = "sleep 30;:"\n');
		try {
			const { error, took } = await run({ timeout: 25, command: `git init -q r && cd r && for i in 1 2 3; do echo $i > f$i; git add .; git commit -qm c$i; done
				git rebase -q -i HEAD~2 && echo "rebased $(git log --oneline | wc -l | tr -d ' ')"
				git commit --allow-empty || echo "no message, no commit"
				git commit -q --amend && echo "amended $(git log -1 --format=%s)"
				git -c core.editor='printf named >' commit -q --amend && echo "by -c $(git log -1 --format=%s)"
				GIT_EDITOR='printf given >' git commit -q --amend && echo "by variable $(git log -1 --format=%s)"
				used() { "$@" git rebase -i HEAD~2 2>&1 | grep -q "nothing to do" && echo "used $2"; }
				used env GIT_EDITOR=": >"; used env GIT_SEQUENCE_EDITOR=": >"
				for name in core.editor sequence.editor; do git -c $name=": >" rebase -i HEAD~2 2>&1 | grep -q "nothing to do" && echo "used $name"; done
				python3 -c 'import pty; pty.spawn(["git", "commit", "-q", "--amend"])'; echo "in a terminal $(git log -1 --format=%s)"
				$VISUAL && $EDITOR && echo "$GIT_TERMINAL_PROMPT $PAGER $(git var GIT_PAGER)"` });
			assert.equal(error, undefined, said);
			assert.ok(took < 25_000, `${took} ms`);
			for (const line of ["rebased 3", "no message, no commit", "amended c3", "by -c named", "by variable given", "used GIT_EDITOR=: >", "used GIT_SEQUENCE_EDITOR=: >", "used core.editor", "used sequence.editor", "in a terminal owner", "0 cat cat"])
				assert.ok(said.includes(`${line}\n`), `${line} in:\n${said}`);
		} finally {
			for (const name of ["EDITOR", "VISUAL", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
		}
	});
	// When macOS opens Pi Roam at login the PATH is bare, and no command under the home folder is found.
	it("finds what the machine's agent-env.sh adds, and works without that file", async () => {
		const setup = join(homedir(), ".config/pi/agent-env.sh");
		assert.equal((await run({ command: "echo plain", timeout: 20 })).error, undefined);
		assert.equal(said, "plain\n");
		mkdirSync(join(setup, ".."), { recursive: true });
		writeFileSync(setup, 'PATH="/added/by/setup:$PATH"\n');
		try {
			await run({ command: "echo $PATH", timeout: 20 });
			assert.match(said, /^\/added\/by\/setup:/);
		} finally {
			rmSync(setup);
		}
	});
	// Over SSH the command runs under another home than Pi's: an SSH environment is stood in for by one with its own HOME.
	it("reads the agent-env.sh of the machine it runs on, not that of Pi's own", async () => {
		const there = join(folder, "home of another machine"), here = join(homedir(), ".config/pi/agent-env.sh");
		for (const [file, said] of [[here, "here"], [join(there, ".config/pi/agent-env.sh"), "there"]] as const) {
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, `SETUP=${said}\n`);
		}
		try {
			await run({ command: "echo $SETUP; bash -c 'echo $SETUP'", timeout: 20 }, there);
			assert.equal(said, "there\nthere\n");
		} finally {
			rmSync(here);
		}
	});
	it("that fails by itself fails as before", async () => {
		assert.equal((await run({ command: "exit 3" })).error, undefined);
	});
});

it("a model is told the deadline and no longer that there is none", async () => {
	const ampi = fileURLToPath(new URL("../../", import.meta.url));
	const coding = fileURLToPath(new URL("../plugins/tools/", import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json")));
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, ampi] }, ctx);
	const h = await testHarness(server, { plugins: [coding, ampi], settings: "agent thing" }, ctx);
	try {
		let told = "";
		h.respond([async (request) => {
			told = JSON.stringify(request);
			return fauxAssistantMessage([fauxText("ok")]);
		}]);
		await h.ask("hello", ctx);
		assert.match(told, /Without a timeout a command ends after 60 minutes/);
		assert.match(told, /3600 without one/);
		assert.doesNotMatch(told, /no default timeout/);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(ctx);
		await server.close(ctx);
	}
});
