import { Worker } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";
import { j } from "@notionhq/workers/schema-builder";
import {
	aitApi,
	getWeblogToken,
	toDateStr,
	isoToMonthLabel,
	pickCoverPhoto,
	formatLocation,
	titleCase,
	eachRsvpPage,
} from "./client.js";

const worker = new Worker();
export default worker;

// 15 req/min — safe floor for the city_owner tier.
const aitPacer = worker.pacer("aitApi", { allowedRequests: 15, intervalMs: 60_000 });

// First-time setup: deploy once with HUB_BOOTSTRAP=1 to create the 7 databases with
// minimal schemas (title + primary key only), then deploy again without it to ADD the
// rich columns. Adding properties to an existing managed DB is always allowed.
// NOTE: this environment cannot create managed databases with RELATION properties
// (deploy fails). Cross-database links are built externally via scripts/link-relations.ts,
// which matches the *_Token text columns below. See docs/NOTION_GUIDE.md.
const BOOTSTRAP = process.env.HUB_BOOTSTRAP === "1";

// Build a schema: the minimal {title, pk} during bootstrap, the full schema otherwise.
// Generic over the full schema's shape so the primary-key property stays statically
// known. When the title property IS the primary key, pass the same name for both.
function schemaOf<T extends Record<string, unknown>>(
	titleProp: string,
	pkProp: string,
	full: T,
): { properties: T } {
	if (!BOOTSTRAP) return { properties: full };
	const minimal: Record<string, unknown> = { [titleProp]: Schema.title() };
	if (pkProp !== titleProp) minimal[pkProp] = Schema.richText();
	return { properties: minimal as T };
}

// Map the API's lowercase recommendation tokens to friendly select labels.
const RECOMMENDATION_LABELS: Record<string, string> = {
	accept: "Accept",
	waitlist: "Waitlist",
	ask_for_more_info: "Ask for more info",
	reject: "Reject",
};

// ── Databases ────────────────────────────────────────────────────────────────────

const members = worker.database("hubMembers", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Members",
	primaryKeyProperty: "Client Token",
	schema: schemaOf("Name", "Client Token", {
		"Name": Schema.title(),
		"Client Token": Schema.richText(),
		"Job Title": Schema.richText(),
		"Bio": Schema.richText(),
		"Location": Schema.richText(),
		"AI Score": Schema.number(),
		"Significance": Schema.number(),
		"Networking": Schema.number(),
		"Profile Link": Schema.number(),
		"Social": Schema.number(),
		"AI Recommendation": Schema.select([
			{ name: "Accept", color: "green" },
			{ name: "Waitlist", color: "yellow" },
			{ name: "Ask for more info", color: "orange" },
			{ name: "Reject", color: "red" },
		]),
		"Total RSVPs": Schema.number(),
		"Events Attended": Schema.number(),
		"Talks Submitted": Schema.number(),
		"Talks Approved": Schema.number(),
		"First Seen": Schema.date(),
		"Last Seen": Schema.date(),
		"Is Organizer": Schema.checkbox(),
		"Is Speaker": Schema.checkbox(),
	}),
});

const events = worker.database("hubEvents", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Events",
	primaryKeyProperty: "Meetup Token",
	schema: schemaOf("Name", "Meetup Token", {
		"Name": Schema.title(),
		"Meetup Token": Schema.richText(),
		"Date": Schema.date(),
		"Status": Schema.select([
			{ name: "Completed", color: "green" },
			{ name: "Upcoming", color: "blue" },
			{ name: "Cancelled", color: "red" },
		]),
		"Venue": Schema.richText(),
		"City": Schema.richText(),
		"Region": Schema.richText(),
		"Event URL": Schema.url(),
		"Capacity": Schema.number(),
		"Attending": Schema.number(),
		"Waitlisted": Schema.number(),
		"Cancelled": Schema.number(),
		"Completed": Schema.number(),
		"Fill Rate %": Schema.number(),
		"Page Views": Schema.number(),
		"Conversion %": Schema.number(),
		"Organizer": Schema.richText(),
		"Organizer Token": Schema.richText(),
		"Cover Photo": Schema.file(),
		"Photo Count": Schema.number(),
		"Month Label": Schema.richText(),
	}),
});

const monthlyMetrics = worker.database("hubMetrics", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Monthly Metrics",
	primaryKeyProperty: "Month",
	schema: schemaOf("Month", "Month", {
		"Month": Schema.title(),
		"Sort Month": Schema.date(),
		"Total Subscribers": Schema.number(),
		"New Subscribers": Schema.number(),
	}),
});

const attendees = worker.database("hubAttendees", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Attendees",
	primaryKeyProperty: "RSVP Token",
	schema: schemaOf("Name", "RSVP Token", {
		"Name": Schema.title(),
		"RSVP Token": Schema.richText(),
		"Event Token": Schema.richText(),
		"Event Name": Schema.richText(),
		"Member Token": Schema.richText(),
		"RSVP State": Schema.select([
			{ name: "attending", color: "green" },
			{ name: "waitlisted", color: "yellow" },
			{ name: "cancelled_by_user", color: "red" },
			{ name: "checked_in", color: "blue" },
			{ name: "no_show", color: "gray" },
			{ name: "denied", color: "orange" },
		]),
		"Checked In": Schema.checkbox(),
		"Checked In At": Schema.date(),
		"RSVP Date": Schema.date(),
		"Job Title": Schema.richText(),
		"Is Sponsor": Schema.checkbox(),
		"Is Organizer": Schema.checkbox(),
		"AI Score": Schema.number(),
	}),
});

const speakers = worker.database("hubSpeakers", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Speakers",
	primaryKeyProperty: "RSVP Token",
	schema: schemaOf("Talk Title", "RSVP Token", {
		"Talk Title": Schema.title(),
		"RSVP Token": Schema.richText(),
		"Event Token": Schema.richText(),
		"Event Name": Schema.richText(),
		"Speaker Token": Schema.richText(),
		"Speaker Name": Schema.richText(),
		"Status": Schema.select([
			{ name: "submitted", color: "yellow" },
			{ name: "approved", color: "green" },
			{ name: "main_stage", color: "blue" },
			{ name: "not_approved", color: "red" },
		]),
		"Description": Schema.richText(),
		"Submitted At": Schema.date(),
		"Approved At": Schema.date(),
	}),
});

const subscribers = worker.database("hubSubscribers", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Subscribers",
	primaryKeyProperty: "Subscriber Token",
	schema: schemaOf("Name", "Subscriber Token", {
		"Name": Schema.title(),
		"Subscriber Token": Schema.richText(),
		"Job Title": Schema.richText(),
		"Member Token": Schema.richText(),
		"Tags": Schema.multiSelect([]),
	}),
});

const sponsors = worker.database("hubSponsors", {
	type: "managed",
	initialTitle: "AI Tinkerers Hub — Sponsors",
	primaryKeyProperty: "Sponsor Key",
	schema: schemaOf("Name", "Sponsor Key", {
		"Name": Schema.title(),
		"Sponsor Key": Schema.richText(),
		"Type": Schema.select([
			{ name: "Venue", color: "blue" },
			{ name: "Vendor", color: "green" },
			{ name: "Investor", color: "yellow" },
			{ name: "Partner", color: "purple" },
		]),
		"City": Schema.richText(),
		"Events Sponsored": Schema.number(),
		"Total Spend": Schema.number(),
		"Profile": Schema.richText(),
	}),
});

// ── Sync: Events ──────────────────────────────────────────────────────────────────
// Merge meetups/search (venue, organizer, photos, status) with meetups/performance
// (rsvp counts + page-view traffic), joined by meetup_token.

worker.sync("hubEventsSync", {
	database: events,
	mode: "replace",
	schedule: "1d",
	execute: async () => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();

		await aitPacer.wait();
		const searchData = await aitApi("/meetups/search", { weblog_token: weblogToken, limit: 100 });
		const meta: any[] = searchData?.matches ?? [];

		await aitPacer.wait();
		const perfData = await aitApi("/meetups/performance", {
			weblog_token: weblogToken,
			date_from: "2020-01-01",
			date_to: toDateStr(new Date()),
			limit: 200,
		});
		const perfByToken = new Map<string, any>();
		for (const e of perfData?.events ?? []) perfByToken.set(e.meetup_token, e);

		return {
			hasMore: false,
			changes: meta.map((m) => {
				const perf = perfByToken.get(m.meetup_token) ?? {};
				const rsvps = { ...(m.rsvps ?? {}), ...(perf.rsvps ?? {}) };
				const completed = rsvps.completed ?? rsvps.attending ?? 0;
				const capacity = rsvps.capacity ?? 0;
				const pageViews = perf.traffic?.page_views ?? 0;
				const fillRate = capacity > 0 ? Math.round((completed / capacity) * 100) : 0;
				const conversion = pageViews > 0 ? Math.round((completed / pageViews) * 100) : 0;
				const dateIso: string = m.starts_at ?? "";
				const coverUrl = pickCoverPhoto(m.gallery_preview);
				return {
					type: "upsert" as const,
					key: m.meetup_token,
					properties: {
						"Name": Builder.title(m.event_name ?? ""),
						"Meetup Token": Builder.richText(m.meetup_token ?? ""),
						"Date": Builder.date(dateIso ? dateIso.slice(0, 10) : ""),
						"Status": Builder.select(titleCase(m.status ?? "")),
						"Venue": Builder.richText(m.location ?? ""),
						"City": Builder.richText(m.city ?? ""),
						"Region": Builder.richText(m.region ?? ""),
						"Event URL": Builder.url(m.event_url ?? ""),
						"Capacity": Builder.number(capacity),
						"Attending": Builder.number(rsvps.attending ?? 0),
						"Waitlisted": Builder.number(rsvps.waitlisted ?? 0),
						"Cancelled": Builder.number(rsvps.cancelled ?? 0),
						"Completed": Builder.number(completed),
						"Fill Rate %": Builder.number(fillRate),
						"Page Views": Builder.number(pageViews),
						"Conversion %": Builder.number(conversion),
						"Organizer": Builder.richText(m.organizer?.name ?? ""),
						"Organizer Token": Builder.richText(m.organizer?.client_token ?? ""),
						"Photo Count": Builder.number(m.gallery_count ?? 0),
						...(coverUrl ? { "Cover Photo": Builder.file(coverUrl, "cover") } : {}),
						"Month Label": Builder.richText(isoToMonthLabel(dateIso)),
					},
				};
			}),
		};
	},
});

// ── Sync: Monthly Metrics ─────────────────────────────────────────────────────────
// subscriber_growth_stats returns cumulative monthly buckets; New Subscribers is the
// month-over-month delta.

worker.sync("hubMetricsSync", {
	database: monthlyMetrics,
	mode: "replace",
	schedule: "1d",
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
		const series: any[] = growthData?.series ?? [];

		return {
			hasMore: false,
			changes: series.map((month, idx) => {
				const label = isoToMonthLabel(month.label ?? "");
				const total = month.subscribers ?? 0;
				const prev = idx > 0 ? (series[idx - 1]?.subscribers ?? 0) : total;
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

// ── Sync: Attendees ───────────────────────────────────────────────────────────────
// One row per RSVP. Paginates rsvps/search weblog-wide (100/page) and emits each page.

worker.sync("hubAttendeesSync", {
	database: attendees,
	mode: "replace",
	schedule: "1d",
	execute: async (st: any) => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		const offset: number = st?.offset ?? 0;

		await aitPacer.wait();
		const data = await aitApi("/rsvps/search", { weblog_token: weblogToken, limit: 100, offset });
		const results: any[] = data?.results ?? [];
		const next = data?.next_offset;
		const hasMore = Boolean(data?.truncated && next != null && results.length > 0);

		return {
			hasMore,
			nextState: hasMore ? { offset: next } : undefined,
			changes: results.map((r) => {
				const rsvp = r.rsvp ?? {};
				const client = r.client ?? {};
				return {
					type: "upsert" as const,
					key: rsvp.rsvp_token ?? "",
					properties: {
						"Name": Builder.title(client.name || "Anonymous"),
						"RSVP Token": Builder.richText(rsvp.rsvp_token ?? ""),
						"Event Token": Builder.richText(rsvp.meetup_token ?? ""),
						"Event Name": Builder.richText(r.meetup?.event_name ?? ""),
						"Member Token": Builder.richText(client.client_token ?? ""),
						"RSVP State": Builder.select(rsvp.state ?? "attending"),
						"Checked In": Builder.checkbox(Boolean(rsvp.checked_in)),
						...(rsvp.checked_in_at ? { "Checked In At": Builder.date(rsvp.checked_in_at.slice(0, 10)) } : {}),
						...(rsvp.created_at ? { "RSVP Date": Builder.date(rsvp.created_at.slice(0, 10)) } : {}),
						"Job Title": Builder.richText(client.title ?? ""),
						"Is Sponsor": Builder.checkbox(Boolean(rsvp.tagged_sponsor)),
						"Is Organizer": Builder.checkbox(Boolean(rsvp.tagged_organizer)),
						"AI Score": Builder.number(client.meetup_score ?? 0),
					},
				};
			}),
		};
	},
});

// ── Sync: Speakers ────────────────────────────────────────────────────────────────
// Pipeline view — only RSVPs where a talk was submitted (speaker_status != "none").

worker.sync("hubSpeakersSync", {
	database: speakers,
	mode: "replace",
	schedule: "1d",
	execute: async (st: any) => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		const offset: number = st?.offset ?? 0;

		await aitPacer.wait();
		const data = await aitApi("/rsvps/search", { weblog_token: weblogToken, limit: 100, offset });
		const results: any[] = data?.results ?? [];
		const next = data?.next_offset;
		const hasMore = Boolean(data?.truncated && next != null && results.length > 0);

		const speakerRows = results.filter(
			(r) => r.rsvp?.speaker_status && r.rsvp.speaker_status !== "none",
		);

		return {
			hasMore,
			nextState: hasMore ? { offset: next } : undefined,
			changes: speakerRows.map((r) => {
				const rsvp = r.rsvp ?? {};
				const client = r.client ?? {};
				return {
					type: "upsert" as const,
					key: rsvp.rsvp_token ?? "",
					properties: {
						"Talk Title": Builder.title(rsvp.speaker_title || `${client.name || "Speaker"} — talk`),
						"RSVP Token": Builder.richText(rsvp.rsvp_token ?? ""),
						"Event Token": Builder.richText(rsvp.meetup_token ?? ""),
						"Event Name": Builder.richText(r.meetup?.event_name ?? ""),
						"Speaker Token": Builder.richText(client.client_token ?? ""),
						"Speaker Name": Builder.richText(client.name ?? ""),
						"Status": Builder.select(rsvp.speaker_status),
						"Description": Builder.richText(rsvp.speaker_description ?? ""),
						...(rsvp.speaker_submitted_at ? { "Submitted At": Builder.date(rsvp.speaker_submitted_at.slice(0, 10)) } : {}),
						...(rsvp.speaker_approved_at ? { "Approved At": Builder.date(rsvp.speaker_approved_at.slice(0, 10)) } : {}),
					},
				};
			}),
		};
	},
});

// ── Sync: Members ─────────────────────────────────────────────────────────────────
// The hub's center. One row per distinct client_token, with aggregates computed across
// the entire RSVP history. Two-phase: execution #1 pulls the full rsvp stream into a
// map and tallies per-member stats, then emits 100/cycle out of nextState.

interface MemberAgg {
	client_token: string;
	name: string;
	title: string;
	bio: string;
	location: string;
	score: number;
	significance: number;
	networking: number;
	profileLink: number;
	social: number;
	recommendation: string;
	totalRsvps: number;
	attending: number;
	talksSubmitted: number;
	talksApproved: number;
	firstSeen: string;
	lastSeen: string;
	isOrganizer: boolean;
	isSpeaker: boolean;
}

function memberChange(m: MemberAgg) {
	return {
		type: "upsert" as const,
		key: m.client_token,
		properties: {
			"Name": Builder.title(m.name || "Anonymous"),
			"Client Token": Builder.richText(m.client_token),
			"Job Title": Builder.richText(m.title),
			"Bio": Builder.richText(m.bio),
			"Location": Builder.richText(m.location),
			"AI Score": Builder.number(m.score),
			"Significance": Builder.number(m.significance),
			"Networking": Builder.number(m.networking),
			"Profile Link": Builder.number(m.profileLink),
			"Social": Builder.number(m.social),
			...(m.recommendation ? { "AI Recommendation": Builder.select(m.recommendation) } : {}),
			"Total RSVPs": Builder.number(m.totalRsvps),
			"Events Attended": Builder.number(m.attending),
			"Talks Submitted": Builder.number(m.talksSubmitted),
			"Talks Approved": Builder.number(m.talksApproved),
			...(m.firstSeen ? { "First Seen": Builder.date(m.firstSeen) } : {}),
			...(m.lastSeen ? { "Last Seen": Builder.date(m.lastSeen) } : {}),
			"Is Organizer": Builder.checkbox(m.isOrganizer),
			"Is Speaker": Builder.checkbox(m.isSpeaker),
		},
	};
}

worker.sync("hubMembersSync", {
	database: members,
	mode: "replace",
	schedule: "1d",
	execute: async (st: any) => {
		// Recompute the member map from the rsvp stream each cycle and emit a stable
		// 100-row slice by offset. State stays tiny ({offset}) — never carry the array
		// across cycles, which would blow the sync-state size limit.
		const offset: number = st?.offset ?? 0;

		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		const map = new Map<string, MemberAgg>();

		await eachRsvpPage(weblogToken, aitPacer, (results) => {
			for (const r of results) {
				const c = r.client ?? {};
				const token: string | undefined = c.client_token;
				if (!token) continue;
				const rsvp = r.rsvp ?? {};
				const eventDate: string =
					r.meetup?.starts_at_local_date ?? (rsvp.created_at ? rsvp.created_at.slice(0, 10) : "");

				let m = map.get(token);
				if (!m) {
					m = {
						client_token: token,
						name: c.name || "Anonymous",
						title: c.title ?? "",
						bio: c.short_bio ?? "",
						location: formatLocation(c.location),
						score: c.meetup_score ?? 0,
						significance: c.inferred_significance_score ?? 0,
						networking: c.networking_profile_score ?? 0,
						profileLink: c.profile_link_score ?? 0,
						social: c.social_media_score ?? 0,
						recommendation: RECOMMENDATION_LABELS[c.meetup_score_eval?.recommendation] ?? "",
						totalRsvps: 0,
						attending: 0,
						talksSubmitted: 0,
						talksApproved: 0,
						firstSeen: eventDate,
						lastSeen: eventDate,
						isOrganizer: false,
						isSpeaker: false,
					};
					map.set(token, m);
				}

				m.totalRsvps += 1;
				if (rsvp.state === "attending" || rsvp.checked_in) m.attending += 1;
				if (rsvp.speaker_submitted_at) m.talksSubmitted += 1;
				if (rsvp.speaker_approved_at || rsvp.speaker_status === "approved" || rsvp.speaker_status === "main_stage") {
					m.talksApproved += 1;
				}
				if (rsvp.speaker_status && rsvp.speaker_status !== "none") m.isSpeaker = true;
				if (rsvp.tagged_organizer) m.isOrganizer = true;
				if (eventDate && (!m.firstSeen || eventDate < m.firstSeen)) m.firstSeen = eventDate;
				if (eventDate && (!m.lastSeen || eventDate > m.lastSeen)) m.lastSeen = eventDate;
				// Keep the highest-scoring profile snapshot for this member.
				if ((c.meetup_score ?? 0) > m.score) m.score = c.meetup_score;
			}
		});

		// Stable ordering so offset slices line up across recomputes.
		const arr = Array.from(map.values()).sort((a, b) =>
			a.client_token < b.client_token ? -1 : a.client_token > b.client_token ? 1 : 0,
		);
		const batch = arr.slice(offset, offset + 100);
		const nextOffset = offset + batch.length;
		const more = nextOffset < arr.length;
		return {
			hasMore: more,
			nextState: more ? { offset: nextOffset } : undefined,
			changes: batch.map(memberChange),
		};
	},
});

// ── Sync: Subscribers ─────────────────────────────────────────────────────────────
// LIMITATION: subscribers/search caps at 25 fuzzy matches per query and ignores offset,
// and there is no list-all endpoint. We sweep the whole alphabet and dedup, but full
// enumeration of every subscriber is not possible — this is a best-effort newsletter
// index. The authoritative people-CRM is the Members database (built from the complete
// RSVP stream); accurate subscriber COUNTS live in Monthly Metrics (growth_stats).

worker.sync("hubSubscribersSync", {
	database: subscribers,
	mode: "replace",
	schedule: "1d",
	execute: async () => {
		await aitPacer.wait();
		const weblogToken = await getWeblogToken();
		const seen = new Map<string, any>();
		for (const query of "abcdefghijklmnopqrstuvwxyz".split("")) {
			await aitPacer.wait();
			const data = await aitApi("/subscribers/search", { weblog_token: weblogToken, query, limit: 500 });
			for (const s of data?.matches ?? []) {
				if (s.subscriber_token && !seen.has(s.subscriber_token)) seen.set(s.subscriber_token, s);
			}
		}
		return {
			hasMore: false,
			changes: Array.from(seen.values()).map((s) => {
				const tags: string[] = Array.isArray(s.tags) ? s.tags : [];
				return {
					type: "upsert" as const,
					key: s.subscriber_token as string,
					properties: {
						"Name": Builder.title(s.name || "Anonymous"),
						"Subscriber Token": Builder.richText(s.subscriber_token ?? ""),
						"Job Title": Builder.richText(s.title ?? ""),
						"Member Token": Builder.richText(s.client_token ?? ""),
						...(tags.length ? { "Tags": Builder.multiSelect(...tags) } : {}),
					},
				};
			}),
		};
	},
});

// ── Sync: Sponsors ────────────────────────────────────────────────────────────────
// sponsor_search requires a non-empty query and caps at 25; sweep broad queries and
// dedup by sponsor_token.

worker.sync("hubSponsorsSync", {
	database: sponsors,
	mode: "replace",
	schedule: "1d",
	execute: async () => {
		const seen = new Map<string, any>();
		for (const query of ["a", "e", "the", "tech", "ai", "group", "co", "s"]) {
			await aitPacer.wait();
			const data = await aitApi("/sponsors/search", { city: "Dallas Fort Worth", query, limit: 25 });
			for (const s of data?.matches ?? []) {
				if (s.sponsor_token && !seen.has(s.sponsor_token)) seen.set(s.sponsor_token, s);
			}
		}
		return {
			hasMore: false,
			changes: Array.from(seen.values()).map((s) => ({
				type: "upsert" as const,
				key: s.sponsor_token as string,
				properties: {
					"Name": Builder.title(s.name ?? ""),
					"Sponsor Key": Builder.richText(s.sponsor_token ?? ""),
					"Type": Builder.select(titleCase(s.primary_tag ?? "")),
					"City": Builder.richText((s.cities as string[] | undefined)?.[0] ?? ""),
					"Events Sponsored": Builder.number(s.total_events_sponsored ?? 0),
					"Total Spend": Builder.number(s.total_spend_dollars ?? 0),
					"Profile": Builder.richText(s.short_profile ?? ""),
				},
			})),
		};
	},
});

// ── Tools (Notion Custom Agent) ────────────────────────────────────────────────────
// These let a Notion Custom Agent query the live AI Tinkerers API in natural language.
// They read the API directly (not the synced databases) so answers are always current.

worker.tool("searchMembers", {
	title: "Search Members",
	description:
		"Search AI Tinkerers DFW community members by name, company, or keyword. Returns each member's job title, AI builder score, hiring-style recommendation, and city.",
	schema: j.object({
		query: j.string().describe("Name, company, or keyword to search for"),
		limit: j.number().nullable().describe("Max results (default 10)"),
	}),
	execute: async ({ query, limit }) => {
		const weblogToken = await getWeblogToken();
		const data = await aitApi("/clients/search", { weblog_token: weblogToken, query, limit: limit ?? 10 });
		const matches: any[] = data?.matches ?? [];
		if (!matches.length) return `No members found for "${query}".`;
		return matches
			.map((m) => {
				const rec = m.meetup_score_eval?.recommendation ?? "n/a";
				return `• ${m.name}${m.title ? ` — ${m.title}` : ""} | score ${m.meetup_score ?? "?"} (${rec})${m.city ? ` | ${m.city}` : ""}`;
			})
			.join("\n");
	},
});

worker.tool("memberProfile", {
	title: "Member Profile",
	description:
		"Get a detailed profile for one community member by name: bio, AI builder score with recommendation, and their RSVP / talk activity history.",
	schema: j.object({
		name: j.string().describe("Member's name"),
	}),
	execute: async ({ name }) => {
		const weblogToken = await getWeblogToken();
		const search = await aitApi("/clients/search", { weblog_token: weblogToken, query: name, limit: 1 });
		const hit = (search?.matches ?? [])[0];
		if (!hit) return `No member found matching "${name}".`;
		const data = await aitApi("/clients/get", { client_token: hit.client_token });
		const c = data?.client ?? hit;
		const act = data?.rsvp_activity_summary ?? {};
		const rec = c.meetup_score_eval?.recommendation ?? "n/a";
		return [
			`${c.name}${c.title ? ` — ${c.title}` : ""}`,
			c.short_bio ? `Bio: ${c.short_bio}` : "",
			`AI Score: ${c.meetup_score ?? "?"} (${rec})`,
			`Activity: ${act.total_rsvps ?? 0} RSVPs · ${act.attending_count ?? 0} attended · ${act.talks_submitted_count ?? 0} talks submitted · ${act.talks_approved_count ?? 0} approved`,
		]
			.filter(Boolean)
			.join("\n");
	},
});

worker.tool("findSpeakerCandidates", {
	title: "Find Speaker Candidates",
	description:
		"Find high-scoring community members who could be invited to speak. Searches members matching a keyword and returns those at or above a minimum AI builder score, sorted high to low. Cross-reference the Speakers database to skip anyone who has already presented.",
	schema: j.object({
		query: j.string().describe("Keyword, company, or topic to search (the API requires a query)"),
		minScore: j.number().nullable().describe("Minimum AI builder score (default 700)"),
		limit: j.number().nullable().describe("Max candidates (default 10)"),
	}),
	execute: async ({ query, minScore, limit }) => {
		const weblogToken = await getWeblogToken();
		const data = await aitApi("/clients/search", { weblog_token: weblogToken, query, limit: 25 });
		const min = minScore ?? 700;
		const cands = (data?.matches ?? [])
			.filter((m: any) => (m.meetup_score ?? 0) >= min)
			.sort((a: any, b: any) => (b.meetup_score ?? 0) - (a.meetup_score ?? 0))
			.slice(0, limit ?? 10);
		if (!cands.length) return `No candidates at or above ${min} for "${query}".`;
		return cands
			.map((m: any) => {
				const rec = m.meetup_score_eval?.recommendation ?? "n/a";
				return `• ${m.name}${m.title ? ` — ${m.title}` : ""} | score ${m.meetup_score} (${rec})${m.city ? ` | ${m.city}` : ""}`;
			})
			.join("\n");
	},
});

worker.tool("eventStats", {
	title: "Event Stats",
	description:
		"Summarize attendance and page-view traffic across AI Tinkerers DFW events. Optionally filter to events whose name contains a keyword.",
	schema: j.object({
		nameContains: j.string().nullable().describe("Only include events whose name contains this text"),
	}),
	execute: async ({ nameContains }) => {
		const weblogToken = await getWeblogToken();
		const data = await aitApi("/meetups/performance", {
			weblog_token: weblogToken,
			date_from: "2020-01-01",
			date_to: toDateStr(new Date()),
			limit: 200,
		});
		let evts: any[] = data?.events ?? [];
		if (nameContains) {
			const needle = String(nameContains).toLowerCase();
			evts = evts.filter((e) => (e.event_name ?? "").toLowerCase().includes(needle));
		}
		if (!evts.length) return "No events found.";
		return evts
			.map((e) => {
				const r = e.rsvps ?? {};
				const completed = r.completed ?? r.attending ?? 0;
				return `• ${e.starts_at?.slice(0, 10) ?? "?"} ${e.event_name} — ${completed} attended / ${r.capacity ?? "?"} cap · ${e.traffic?.page_views ?? 0} views`;
			})
			.join("\n");
	},
});
