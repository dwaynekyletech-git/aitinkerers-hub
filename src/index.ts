import { Worker } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";
import { blogJson, blogText, toolsHtml, managementHtml } from "./client.js";
import { parseCSV, parseSponsors, parseRsvpPage, parseCheckedInTokens, toISODate, monthLabelToDate, parseEventDate, isoToMonthLabel } from "./parsers.js";

const worker = new Worker();
export default worker;

// Rate-limit all outbound DREAM.page calls to 5 req/s
const dreamApi = worker.pacer("dreamApi", { allowedRequests: 5, intervalMs: 1000 });

// ── Databases ─────────────────────────────────────────────────────────────────

const subscribers = worker.database("subscribers", {
	type: "managed",
	initialTitle: "AI Tinkerers — Subscribers",
	primaryKeyProperty: "Subscriber Token",
	schema: {
		properties: {
			"Name": Schema.title(),
			"Subscriber Token": Schema.richText(),
			"Joined": Schema.date(),
			"LinkedIn": Schema.url(),
			"Twitter": Schema.richText(),
			"GitHub": Schema.url(),
		},
	},
});

const events = worker.database("events", {
	type: "managed",
	initialTitle: "AI Tinkerers — Events",
	primaryKeyProperty: "Event Token",
	schema: {
		properties: {
			"Name": Schema.title(),
			"Event Token": Schema.richText(),
			"Date": Schema.date(),
			"RSVPs": Schema.number(),
			"Check-ins": Schema.number(),
			"Show Rate %": Schema.number(),
			"New Subscribers": Schema.number(),
			"Email Opens": Schema.number(),
			"Email Clicks": Schema.number(),
			"Month": Schema.relation("monthlyMetricsSync", { twoWay: true, relatedPropertyName: "Events" }),
		},
	},
});

const monthlyMetrics = worker.database("monthlyMetrics", {
	type: "managed",
	initialTitle: "AI Tinkerers — Monthly Metrics",
	primaryKeyProperty: "Month",
	schema: {
		properties: {
			"Month": Schema.title(),
			"Sort Month": Schema.date(),
			"Total Subscribers": Schema.number(),
			"New Subscribers": Schema.number(),
			"Unsubscribes": Schema.number(),
			"Net Growth": Schema.number(),
			"Emails Sent": Schema.number(),
			"Open Rate %": Schema.number(),
			"Click Rate %": Schema.number(),
			"Rolling 3-Month Growth": Schema.number(),
		},
	},
});

const sponsors = worker.database("sponsors", {
	type: "managed",
	initialTitle: "AI Tinkerers DFW — Sponsors",
	primaryKeyProperty: "Sponsor Key",
	schema: {
		properties: {
			"Name": Schema.title(),
			"Sponsor Key": Schema.richText(),
			"Type": Schema.select([
				{ name: "Venue", color: "blue" },
				{ name: "Vendor", color: "green" },
				{ name: "Investor", color: "yellow" },
				{ name: "Partner", color: "purple" },
			]),
			"Last Active": Schema.date(),
			"Cities Count": Schema.number(),
		},
	},
});

const attendees = worker.database("attendees", {
	type: "managed",
	initialTitle: "AI Tinkerers — Attendees",
	primaryKeyProperty: "RSVP Token",
	schema: {
		properties: {
			"Name": Schema.title(),
			"RSVP Token": Schema.richText(),
			"Event": Schema.relation("eventsSync", { twoWay: true, relatedPropertyName: "Attendees" }),
			"RSVP State": Schema.select([
				{ name: "attending", color: "green" },
				{ name: "waitlisted", color: "yellow" },
				{ name: "cancelled_by_user", color: "red" },
			]),
			"Checked In": Schema.checkbox(),
			"AI Score": Schema.number(),
			"LinkedIn": Schema.url(),
			"Subscriber Token": Schema.richText(),
			"First Event": Schema.checkbox(),
		},
	},
});

// ── Sync: Subscribers ─────────────────────────────────────────────────────────
// Full replace daily — export_subscribers returns a CSV with all 250+ subscribers.

worker.sync("subscribersSync", {
	database: subscribers,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		await dreamApi.wait();
		const csv = await blogText("export_subscribers");
		const rows = parseCSV(csv);

		return {
			hasMore: false,
			changes: rows.map(row => {
				const name = [row["First Name"], row["Last Name"]].filter(Boolean).join(" ") || "Anonymous";
				return {
					type: "upsert" as const,
					key: row["Token"],
					properties: {
						"Name": Builder.title(name),
						"Subscriber Token": Builder.richText(row["Token"] ?? ""),
						"Joined": Builder.date(toISODate(row["Created At"])),
						"LinkedIn": Builder.url(row["LinkedIn"] || ""),
						"Twitter": Builder.richText(row["Twitter"] || ""),
						"GitHub": Builder.url(row["Github"] || ""),
					},
				};
			}),
		};
	},
});

// ── Sync: Events ──────────────────────────────────────────────────────────────
// Full replace daily — event_funnel_data returns all events with full funnel stats.

worker.sync("eventsSync", {
	database: events,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		await dreamApi.wait();
		const data = await blogJson("event_funnel_data");
		const evts: any[] = data.event_funnel?.events ?? [];

		return {
			hasMore: false,
			changes: evts.map(e => {
				const showRate = e.rsvps > 0 ? Math.round((e.check_ins / e.rsvps) * 100) : 0;
				const eventMonth = isoToMonthLabel(parseEventDate(e.date));
				return {
					type: "upsert" as const,
					key: e.meetup_token,
					properties: {
						"Name": Builder.title(e.title),
						"Event Token": Builder.richText(e.meetup_token),
						"Date": Builder.date(parseEventDate(e.date)),
						"RSVPs": Builder.number(e.rsvps ?? 0),
						"Check-ins": Builder.number(e.check_ins ?? 0),
						"Show Rate %": Builder.number(showRate),
						"New Subscribers": Builder.number(e.new_subscribers ?? 0),
						"Email Opens": Builder.number(e.opens ?? 0),
						"Email Clicks": Builder.number(e.clicks ?? 0),
						...(eventMonth ? { "Month": [Builder.relation(eventMonth)] } : {}),
					},
				};
			}),
		};
	},
});

// ── Sync: Monthly Metrics ─────────────────────────────────────────────────────
// Merges subscriber_growth_data + email_performance_data into one row per month.

worker.sync("monthlyMetricsSync", {
	database: monthlyMetrics,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		await dreamApi.wait();
		const growth = await blogJson("subscriber_growth_data", { months: "14" });
		await dreamApi.wait();
		const emailData = await blogJson("email_performance_data");

		const netGrowth = growth.monthly_net_growth ?? {};
		const momentum: { labels: string[]; rolling_net_growth: number[] } = growth.momentum ?? {};
		const emailPerf = emailData.email_performance ?? {};

		// Index email data by month label
		const emailByMonth = new Map<string, { sent: number; open_rate: number | null; click_rate: number | null }>();
		(emailPerf.labels ?? [] as string[]).forEach((label: string, i: number) => {
			emailByMonth.set(label, {
				sent: emailPerf.sent?.[i] ?? 0,
				open_rate: emailPerf.open_rate?.[i] ?? null,
				click_rate: emailPerf.click_rate?.[i] ?? null,
			});
		});

		// Index total subscribers by month label
		const totalByMonth = new Map<string, number>();
		(growth.labels ?? [] as string[]).forEach((label: string, i: number) => {
			totalByMonth.set(label, growth.subscribers?.[i] ?? 0);
		});

		// Index 3-month rolling growth by label
		const momentumByMonth = new Map<string, number>();
		(momentum.labels ?? []).forEach((label: string, i: number) => {
			momentumByMonth.set(label, momentum.rolling_net_growth?.[i] ?? 0);
		});

		const labels: string[] = netGrowth.labels ?? [];
		return {
			hasMore: false,
			changes: labels.map((label: string, i: number) => {
				const em = emailByMonth.get(label) ?? { sent: 0, open_rate: null, click_rate: null };
				return {
					type: "upsert" as const,
					key: label,
					properties: {
						"Month": Builder.title(label),
						"Sort Month": Builder.date(monthLabelToDate(label)),
						"Total Subscribers": Builder.number(totalByMonth.get(label) ?? 0),
						"New Subscribers": Builder.number(netGrowth.new_subscribers?.[i] ?? 0),
						"Unsubscribes": Builder.number(netGrowth.unsubscribes?.[i] ?? 0),
						"Net Growth": Builder.number(netGrowth.net_growth?.[i] ?? 0),
						"Emails Sent": Builder.number(em.sent),
						"Open Rate %": Builder.number(em.open_rate ?? 0),
						"Click Rate %": Builder.number(em.click_rate ?? 0),
						"Rolling 3-Month Growth": Builder.number(momentumByMonth.get(label) ?? 0),
					},
				};
			}),
		};
	},
});

// ── Sync: Sponsors ────────────────────────────────────────────────────────────
// Scrapes the HTML sponsor directory, deduplicates by normalized name slug.

worker.sync("sponsorsSync", {
	database: sponsors,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		await dreamApi.wait();
		const html = await toolsHtml("sponsors", { city: "Dallas Fort Worth" });
		const parsed = parseSponsors(html);

		// Deduplicate: first occurrence of each normalized key wins
		const seen = new Map<string, typeof parsed[0]>();
		for (const s of parsed) {
			const key = s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
			if (!seen.has(key)) seen.set(key, s);
		}

		return {
			hasMore: false,
			changes: Array.from(seen.entries()).map(([key, s]) => ({
				type: "upsert" as const,
				key,
				properties: {
					"Name": Builder.title(s.name),
					"Sponsor Key": Builder.richText(key),
					"Type": Builder.select(s.type ?? "Vendor"),
					...(s.lastSeen ? { "Last Active": Builder.date(monthLabelToDate(s.lastSeen)) } : {}),
					"Cities Count": Builder.number(s.citiesCount ?? 0),
				},
			})),
		};
	},
});

// ── Sync: Attendees ───────────────────────────────────────────────────────────
// One record per RSVP (person × event). Paginates one event per execution.
// Scrapes the management screen-rsvps page for RSVP details + checked-in status.

worker.sync("attendeesSync", {
	database: attendees,
	mode: "replace",
	schedule: "manual",
	execute: async (state) => {
		await dreamApi.wait();
		const data = await blogJson("event_funnel_data");
		const evts: any[] = data.event_funnel?.events ?? [];

		const eventIdx = (state as any)?.eventIdx ?? 0;
		if (eventIdx >= evts.length) return { hasMore: false, changes: [] };

		const evt = evts[eventIdx];
		const token = evt.meetup_token as string;
		const basePath = `/meetup/manage/${token}/screen-rsvps`;

		// Fetch page 1, then any additional pages
		await dreamApi.wait();
		const page1Html = await managementHtml(basePath);
		const { records: allRecords, totalPages } = parseRsvpPage(page1Html);

		for (let p = 2; p <= totalPages; p++) {
			await dreamApi.wait();
			const pageHtml = await managementHtml(`${basePath}?page=${p}`);
			allRecords.push(...parseRsvpPage(pageHtml).records);
		}

		// Fetch checked-in set (separate filtered view)
		await dreamApi.wait();
		const checkedInHtml = await managementHtml(
			`${basePath}?filter%5Brsvp_state%5D=checked_in`,
		);
		const checkedInTokens = parseCheckedInTokens(checkedInHtml);

		const changes = allRecords.map(r => ({
			type: "upsert" as const,
			key: r.rsvpToken,
			properties: {
				"Name": Builder.title(r.name),
				"RSVP Token": Builder.richText(r.rsvpToken),
				"Event": [Builder.relation(token)],
				"RSVP State": Builder.select(r.state),
				"Checked In": Builder.checkbox(checkedInTokens.has(r.rsvpToken)),
				"AI Score": Builder.number(r.score),
				...(r.linkedinSlug ? { "LinkedIn": Builder.url(`https://www.linkedin.com/in/${r.linkedinSlug}`) } : {}),
				"Subscriber Token": Builder.richText(r.subscriberToken),
				"First Event": Builder.checkbox(r.firstEvent),
			},
		}));

		return {
			changes,
			hasMore: eventIdx + 1 < evts.length,
			nextState: { eventIdx: eventIdx + 1 },
		};
	},
});
