// Short-lived tokens for Gemini's live models. The Gemini key stays in Pi's vault, kept by a Google model provider
// (Pi's own kind and sign-in form); it is read here for one request and never answered.
import {
	type Ctx,
	type KindName,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { InterfaceHolder } from "@earendil-works/pi-roam/v1/server";
import type { ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";

type C = Ctx<PiRoamPrincipal>;
type AsServer = <T>(fn: (ctx: C) => Promise<T>) => Promise<T>;

const GOOGLE = "pi.providers.google" as KindName;
const API = "https://generativelanguage.googleapis.com/v1beta";
/** The interaction models this app calls. */
const INTERACTION_MODELS = ["gemini-live-duplex-1", "gemini-live-1"];
const TOKEN_HOURS = 19; // an interaction's token may last 20 at most

/** The Google providers the owner has: Global's first, then those of `sessions`. */
async function providers(sessions: readonly string[], ctx: C) {
	const found: { workspace: WorkspaceId; thing: ProviderId }[] = [];
	for (const workspace of [PI_WORKSPACE, ...(sessions as WorkspaceId[])]) {
		const held = await ctx.get(ThingsList, { workspace, kind: GOOGLE, from: "" }).catch(() => undefined);
		if (held === undefined) continue;
		try {
			const { rows } = await until(held.list, () => true, ctx);
			for (const row of rows) found.push({ workspace, thing: row.thing as unknown as ProviderId });
		} finally {
			held.release();
		}
		if (found.length > 0) break;
	}
	return found;
}

async function post(path: string, key: string, body: unknown) {
	const response = await fetch(`${API}/${path}`, {
		method: "POST",
		headers: { "x-goog-api-key": key, "content-type": "application/json" },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(15_000),
	});
	const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
	if (!response.ok) {
		const why = (answer.error as { message?: unknown } | undefined)?.message;
		throw new Error(`Gemini: ${typeof why === "string" ? why.slice(0, 300) : `HTTP ${response.status}`}`);
	}
	return answer;
}

/** With `setup`, a new interaction of it and its token; without, a token for one `BidiGenerateContent` session. */
export async function geminiToken(
	setup: unknown,
	sessions: readonly string[],
	ctx: C,
	asServer: AsServer,
	asProvider: InterfaceHolder<typeof ModelProvider>,
) {
	const [provider] = await providers(sessions, ctx);
	if (provider === undefined) throw new Error("Add your Gemini key in Pi: Settings, New, Model provider, Google");
	const key = await asServer(async (root) => {
		const { authorize } = await asProvider(provider, root);
		return (await authorize?.({}, root))?.auth.apiKey;
	});
	if (key === undefined) throw new Error("The Google provider in Pi gives no key: sign in to it again");
	const expires = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
	if (setup === undefined) {
		const { name } = await post("auth_tokens", key, {
			uses: 1,
			expireTime: expires(2),
			newSessionExpireTime: expires(2 / 60),
		});
		return { token: String(name) };
	}
	const asked = setup as Record<string, unknown>;
	if (!INTERACTION_MODELS.includes(String(asked.model))) throw new Error(`not a live model: ${asked.model}`);
	const { id } = await post("interactions", key, { ...asked, store: false });
	const made = await post(`interactions/${encodeURIComponent(String(id))}/auth_tokens`, key, {
		expire_time: expires(TOKEN_HOURS),
	});
	return { interaction: String(id), token: String(made.auth_token) };
}
