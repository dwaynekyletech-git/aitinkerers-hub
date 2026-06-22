import { Worker } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";
import { aitApi, getWeblogToken, toDateStr, isoToMonthLabel } from "./client.js";

const worker = new Worker();
export default worker;

// 15 req/min — safe floor for city_owner tier (lowest limit is 20 rpm on analytics endpoints)
const aitPacer = worker.pacer("aitApi", { allowedRequests: 15, intervalMs: 60_000 });

// ── Databases ──────────────────────────────────────────────────────────────────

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
			"Attending": Schema.number(),
			"Waitlisted": Schema.number(),
			"Cancelled": Schema.number(),
			"Capacity": Schema.number(),
			"Show Rate %": Schema.number(),
			"Page Views": Schema.number(),
			"URL": Schema.url(),
			"Month": Schema.relation("monthlyMetricsSync", { twoWay: true, relatedPropertyName: "Events" }),
			// Legacy columns from DREAM.page scraper — kept for schema compatibility
			"Check-ins": Schema.number(),
			"New Subscribers": Schema.number(),
			"Email Opens": Schema.number(),
			"Email Clicks": Schema.number(),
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
			// Legacy columns — kept for schema compatibility, not populated by new API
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
			"Website": Schema.url(),
			// Type must remain select — can't change property type on an existing database
			"Type": Schema.select([
				{ name: "Venue", color: "blue" },
				{ name: "Vendor", color: "green" },
				{ name: "Investor", color: "yellow" },
				{ name: "Partner", color: "purple" },
			]),
			"City": Schema.richText(),
			"Events Sponsored": Schema.number(),
			"Profile": Schema.richText(),
			// Legacy columns — kept for schema compatibility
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
			"Event": Schema.relation("eventsSync"),
			"RSVP State": Schema.select([
				{ name: "attending", color: "green" },
				{ name: "waitlisted", color: "yellow" },
				{ name: "cancelled_by_user", color: "red" },
				{ name: "checked_in", color: "blue" },
				{ name: "no_show", color: "gray" },
				{ name: "denied", color: "orange" },
			]),
			"Speaker Status": Schema.select([
				{ name: "main_stage", color: "blue" },
				{ name: "approved", color: "green" },
				{ name: "submitted", color: "yellow" },
				{ name: "not_approved", color: "red" },
			]),
			"AI Score": Schema.number(),
			"LinkedIn": Schema.url(),
			// Legacy columns — kept for schema compatibility
			"Checked In": Schema.checkbox(),
			"Subscriber Token": Schema.richText(),
			"First Event": Schema.checkbox(),
		},
	},
});

// ── Sync: Events ──────────────────────────────────────────────────────────────
// meetup_performance_get returns up to 200 events with RSVP counts + page-view
// traffic in a single call — replaces event_funnel_data + HTML scraping.

worker.sync("eventsSync", {
	database: events,
	mode: "replace",
	schedule: "1d",
	execute: async () => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		await aitPacer.wait();
		const today = toDateStr(new Date());
		const data = await aitApi("/meetups/performance", {
			weblog_token: weblogToken,
			date_from: "2020-01-01",
			date_to: today,
			limit: 200,
		});
		const evts: any[] = data?.events ?? [];

		return {
			hasMore: false,
			changes: evts.map(e => {
				// `completed` = checked-in attendance; fall back to `attending` for upcoming events
				const attending = e.rsvps?.completed ?? e.rsvps?.attending ?? 0;
				const registered = e.rsvps?.registered ?? 0;
				const showRate = registered > 0 ? Math.round((attending / registered) * 100) : 0;
				const monthLabel = isoToMonthLabel(e.starts_at ?? "");
				return {
					type: "upsert" as const,
					key: e.meetup_token,
					properties: {
						"Name": Builder.title(e.event_name ?? ""),
						"Event Token": Builder.richText(e.meetup_token ?? ""),
						"Date": Builder.date(e.starts_at ? e.starts_at.slice(0, 10) : ""),
						"RSVPs": Builder.number(registered),
						"Attending": Builder.number(attending),
						"Waitlisted": Builder.number(e.rsvps?.waitlisted ?? 0),
						"Cancelled": Builder.number(e.rsvps?.cancelled ?? 0),
						"Capacity": Builder.number(e.rsvps?.capacity ?? 0),
						"Show Rate %": Builder.number(showRate),
						"Page Views": Builder.number(e.traffic?.page_views ?? 0),
						"URL": Builder.url(e.event_url ?? ""),
						...(monthLabel ? { "Month": [Builder.relation(monthLabel)] } : {}),
					},
				};
			}),
		};
	},
});

// ── Sync: Monthly Metrics ─────────────────────────────────────────────────────
// subscriber_growth_stats returns monthly buckets with `label: "YYYY-MM"` and
// `subscribers` (total count). New Subscribers is computed as delta from prior month.

worker.sync("monthlyMetricsSync", {
	database: monthlyMetrics,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		const twoYearsAgo = toDateStr(new Date(Date.now() - 730 * 24 * 60 * 60 * 1000));
		const today = toDateStr(new Date());

		await aitPacer.wait();
		const growthData = await aitApi("/subscribers/growth_stats", {
			weblog_token: weblogToken,
			date_from: twoYearsAgo,
			date_to: today,
			bucket: "month",
		});

		const subSeries: any[] = growthData?.series ?? [];

		return {
			hasMore: false,
			changes: subSeries.map((month: any, idx: number) => {
				// API label is "YYYY-MM" — convert to "Mon YYYY" for human-readable key
				const label = isoToMonthLabel(month.label ?? "");
				const total = month.subscribers ?? 0;
				const prev = idx > 0 ? (subSeries[idx - 1]?.subscribers ?? 0) : total;
				return {
					type: "upsert" as const,
					key: label,
					properties: {
						"Month": Builder.title(label),
						"Sort Month": Builder.date(month.label ? `${month.label}-01` : ""),
						"Total Subscribers": Builder.number(total),
						"New Subscribers": Builder.number(total - prev),
					},
				};
			}),
		};
	},
});

// ── Sync: Sponsors ────────────────────────────────────────────────────────────
// sponsor_search requires a non-empty `query` and caps at 25 results per call.
// We run multiple broad queries and deduplicate by sponsor_token to maximize
// coverage of DFW sponsors without a dedicated list-all endpoint.

worker.sync("sponsorsSync", {
	database: sponsors,
	mode: "replace",
	schedule: "manual",
	execute: async () => {
		const seen = new Map<string, any>();
		for (const query of ["a", "e", "the", "tech", "ai", "group", "co", "s"]) {
			await aitPacer.wait();
			const data = await aitApi("/sponsors/search", {
				city: "Dallas Fort Worth",
				query,
				limit: 25,
			});
			for (const s of data?.matches ?? []) {
				if (s.sponsor_token && !seen.has(s.sponsor_token)) seen.set(s.sponsor_token, s);
			}
		}

		return {
			hasMore: false,
			changes: Array.from(seen.values()).map(s => ({
				type: "upsert" as const,
				key: s.sponsor_token as string,
				properties: {
					"Name": Builder.title(s.name ?? ""),
					"Sponsor Key": Builder.richText(s.sponsor_token ?? ""),
					// Capitalize to match existing select options (e.g. "vendor" → "Vendor")
					"Type": Builder.select(s.primary_tag ? s.primary_tag.charAt(0).toUpperCase() + s.primary_tag.slice(1) : ""),
					"City": Builder.richText((s.cities as string[] | undefined)?.[0] ?? ""),
					"Events Sponsored": Builder.number(s.total_events_sponsored ?? 0),
					"Profile": Builder.richText(s.short_profile ?? ""),
				},
			})),
		};
	},
});

// ── Sync: Attendees ───────────────────────────────────────────────────────────
// Paginates via offset across all events. Each execution fetches one 25-record
// page for the current event; when a page returns <25 records the event is
// exhausted and we advance to the next one.
// State shape: { eventTokens: string[], eventIdx: number, offset: number }

worker.sync("attendeesSync", {
	database: attendees,
	mode: "replace",
	schedule: "manual",
	execute: async (st: any) => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();

		// First execution: load all event tokens.
		if (!st?.eventTokens) {
			await aitPacer.wait();
			const perf = await aitApi("/meetups/performance", {
				weblog_token: weblogToken,
				date_from: "2020-01-01",
				date_to: toDateStr(new Date()),
				limit: 200,
			});
			const tokens: string[] = (perf?.events ?? []).map((e: any) => e.meetup_token as string);
			return {
				hasMore: tokens.length > 0,
				changes: [],
				nextState: { eventTokens: tokens, eventIdx: 0, offset: 0 },
			};
		}

		const tokens: string[] = st.eventTokens;
		const eventIdx: number = st.eventIdx ?? 0;
		const offset: number = st.offset ?? 0;

		if (eventIdx >= tokens.length) return { hasMore: false, changes: [] };

		const meetupToken = tokens[eventIdx];

		await aitPacer.wait();
		const data = await aitApi("/rsvps/search", { meetup_token: meetupToken, limit: 25, offset });
		const results: any[] = data?.results ?? [];

		// A page with fewer than 25 records means this event is exhausted.
		const lastPageForEvent = results.length < 25;
		const nextEventIdx = lastPageForEvent ? eventIdx + 1 : eventIdx;
		const nextOffset = lastPageForEvent ? 0 : offset + 25;
		const hasMore = !lastPageForEvent || nextEventIdx < tokens.length;

		return {
			hasMore,
			nextState: hasMore ? { eventTokens: tokens, eventIdx: nextEventIdx, offset: nextOffset } : undefined,
			changes: results.map(r => {
				const rsvpToken = r.rsvp?.rsvp_token ?? "";
				const speakerStatus = r.rsvp?.speaker_status;
				return {
					type: "upsert" as const,
					key: rsvpToken,
					properties: {
						"Name": Builder.title(r.client?.name ?? ""),
						"RSVP Token": Builder.richText(rsvpToken),
						"Event": [Builder.relation(meetupToken)],
						"RSVP State": Builder.select(r.rsvp?.state ?? "attending"),
						...(speakerStatus && speakerStatus !== "none" ? { "Speaker Status": Builder.select(speakerStatus) } : {}),
						"AI Score": Builder.number(r.client?.meetup_score ?? 0),
					},
				};
			}),
		};
	},
});

