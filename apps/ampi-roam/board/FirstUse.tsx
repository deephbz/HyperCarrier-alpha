// Explain the first two actions using only native provider visibility, not inferred sign-in or inference status.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { homePath, useHeld, useLinkHref } from "@earendil-works/pi-roam/v1/web";
import css from "./first-use.module.css";
const fields = ["complete", "providers"] as const;
export function FirstUse({
	workspace,
	start,
}: {
	workspace: WorkspaceId;
	start: string;
}) {
	const href = useLinkHref();
	const hold = useHeld(SessionModels, { workspace, agents: "new" }, fields);
	const count =
		hold.kind === "ready" && hold.held.data.complete
			? hold.held.data.providers.length
			: undefined;
	return (
		<section className={css.setup} aria-label="Get started">
			<h2>Start your first project</h2>
			<p>
				Sessions run on this Pi. You can leave and come back from another
				signed-in device.
			</p>
			<ol>
				<li>
					<strong>
						{count ? "Choose a model" : "Connect a model provider"}
					</strong>
					<p>
						{count === undefined
							? hold.kind === "loading"
								? "Checking available providers…"
								: "Check provider access in Home."
							: count === 0
								? "New sessions here have no model provider yet. Sign in with your own account."
								: `${count} ${count === 1 ? "provider is" : "providers are"} listed for new sessions. Check the model in Session defaults.`}
					</p>
					<a href={href(homePath([]))}>
						{count ? "Review models" : "Set up a model"} in Home →
					</a>
				</li>
				<li>
					<strong>Give a session its first task</strong>
					<p>
						Choose a project folder in Coding or work without one. Come back to
						AmPi to read replies, review artifacts and see requests.
					</p>
					<a href={start}>Start a session →</a>
				</li>
			</ol>
			<details>
				<summary>Working with a team?</summary>
				<p>
					Start a separate session for each topic. Ask its main agent to start
					subagents. Select a subagent in the session to read its conversation,
					then choose Main to return.
				</p>
			</details>
		</section>
	);
}
