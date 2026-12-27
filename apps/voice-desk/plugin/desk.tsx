// The Voice Desk app: voice usage totals and days for the whole Pi, read again every few seconds while it is in front.
import { Card, Heading, Table, Text } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { type AppProps, ErrorLine, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { type Usage, VoiceUsage } from "./contract.ts";
import styles from "./desk.module.css";
import { messages } from "./messages.ts";
import { ENGINES, PLANS, percentOf } from "./plans.ts";

const READY = ["ready"] as const;
const EVERY_MS = 5_000;

const duration = (seconds: number) => {
	const minutes = Math.floor(seconds / 60);
	if (minutes === 0) return `${seconds}s`;
	return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const dollars = (value: number) => `$${value.toFixed(2)}`;
const percent = (value: number) => (value > 0 && value < 0.1 ? "<0.1%" : `${value.toFixed(1)}%`);
const date = (at: number | string) =>
	new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

export function VoiceDesk(_props: AppProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(VoiceUsage, {}, READY);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const plain = held?.plain;
	const action = useAction(held);
	const [usage, setUsage] = useState<Static<typeof Usage>>();
	const { overlap } = action;
	useEffect(() => {
		if (plain === undefined) return;
		let current = true;
		const load = async () => {
			if (document.hidden) return;
			const answer = await overlap((ctx) => plain.read({}, ctx));
			if (current && answer.kind === "done") setUsage(answer.value);
		};
		void load();
		const timer = setInterval(load, EVERY_MS);
		document.addEventListener("visibilitychange", load);
		return () => {
			current = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", load);
		};
	}, [plain, overlap]);

	return (
		<div className={styles.page}>
			<div className={styles.column}>
				<div>
					<Heading level={1}>{t("app")}</Heading>
					{usage?.since == null ? null : (
						<Text className={styles.dim}>
							{t("since", date(usage.since))}
							{usage.inCall ? ` · ${t("inCall")}` : ""}
						</Text>
					)}
				</div>
				{hold.kind === "unavailable" ? <Text>{t("ownerOnly")}</Text> : null}
				{hold.kind === "failed" ? <ErrorLine text={hold.error} /> : null}
				<ErrorLine text={action.error} />
				{usage === undefined ? (
					hold.kind === "loading" || (hold.kind === "ready" && action.error === undefined) ? (
						<Text>{t("loading")}</Text>
					) : null
				) : usage.days.length === 0 ? (
					<Text>{t("empty")}</Text>
				) : (
					<Totals usage={usage} />
				)}
			</div>
		</div>
	);
}

function Totals({ usage: { total, recent, days } }: { readonly usage: Static<typeof Usage> }) {
	const { t } = useMessages(messages);
	return (
		<>
			<div className={styles.cards}>
				<Card label={t("time")} value={duration(total.seconds)} />
				<Card label={t("messages")} value={total.messages} description={t("messagesNote")} />
				<Card label={t("calls")} value={total.calls} />
				<Card
					label={t("cost")}
					value={dollars(ENGINES.reduce((sum, one) => sum + (total[one.seconds] / 60) * one.dollarsPerMinute, 0))}
					description={t("costNote")}
				/>
			</div>
			<div>
				<Heading level={2}>{t("engines")}</Heading>
				<Table.Container>
					<Table.Root>
						<Table.Head>
							<Table.Row>
								<Table.HeaderCell>{t("engine")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("callTime")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("perMinute")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("cost")}</Table.HeaderCell>
							</Table.Row>
						</Table.Head>
						<Table.Body>
							{ENGINES.map(({ engine, seconds, dollarsPerMinute }) => (
								<Table.Row key={engine}>
									<Table.Cell>{t(engine)}</Table.Cell>
									<Table.Cell align="end">{duration(total[seconds])}</Table.Cell>
									<Table.Cell align="end">{dollars(dollarsPerMinute)}</Table.Cell>
									<Table.Cell align="end">{dollars((total[seconds] / 60) * dollarsPerMinute)}</Table.Cell>
								</Table.Row>
							))}
						</Table.Body>
					</Table.Root>
				</Table.Container>
				<Text className={styles.dim}>{t("enginesNote")}</Text>
			</div>
			<div>
				<Heading level={2}>{t("limits")}</Heading>
				<Table.Container>
					<Table.Root>
						<Table.Head>
							<Table.Row>
								<Table.HeaderCell>{t("plan")}</Table.HeaderCell>
								<Table.HeaderCell>
									{t("fiveHours")}
									<Table.CellSecondary>{t("fiveHoursNote", duration(recent.fiveHours))}</Table.CellSecondary>
								</Table.HeaderCell>
								<Table.HeaderCell>
									{t("week")}
									<Table.CellSecondary>{t("weekNote", duration(recent.week))}</Table.CellSecondary>
								</Table.HeaderCell>
							</Table.Row>
						</Table.Head>
						<Table.Body>
							{PLANS.map(({ plan, fiveHours, week }) => (
								<Table.Row key={plan}>
									<Table.Cell>{t(plan)}</Table.Cell>
									<Table.Cell>
										{fiveHours === undefined
											? t("noLimit")
											: t("about", percent(percentOf(recent.fiveHours, fiveHours)))}
									</Table.Cell>
									<Table.Cell>
										{t(plan === "plus" ? "about" : "guess", percent(percentOf(recent.week, week)))}
									</Table.Cell>
								</Table.Row>
							))}
						</Table.Body>
					</Table.Root>
				</Table.Container>
				<Text className={styles.dim}>{t("limitsNote")}</Text>
			</div>
			<div>
				<Heading level={2}>{t("byDay")}</Heading>
				<Table.Container>
					<Table.Root>
						<Table.Head>
							<Table.Row>
								<Table.HeaderCell>{t("day")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("callTime")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("calls")}</Table.HeaderCell>
								<Table.HeaderCell align="end">{t("messages")}</Table.HeaderCell>
							</Table.Row>
						</Table.Head>
						<Table.Body>
							{days.map((day) => (
								<Table.Row key={day.day}>
									<Table.Cell>{date(`${day.day}T12:00`)}</Table.Cell>
									<Table.Cell align="end">{duration(day.seconds)}</Table.Cell>
									<Table.Cell align="end">{day.calls}</Table.Cell>
									<Table.Cell align="end">{day.messages}</Table.Cell>
								</Table.Row>
							))}
						</Table.Body>
					</Table.Root>
				</Table.Container>
			</div>
		</>
	);
}
