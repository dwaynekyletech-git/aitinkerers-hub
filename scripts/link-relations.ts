/**
 * link-relations.ts — build + populate the cross-database relations the Notion Worker can't.
 *
 * This Notion Workers environment refuses to create managed databases with relation
 * properties, so the worker instead writes plain *_Token / *_Name TEXT columns. This driver
 * turns those into real two-way relations by calling the **Notion CLI** (`ntn api`), which
 * authenticates as *you* (`ntn login`) — no NOTION_API_TOKEN and no integration sharing needed.
 *
 * It uses the current Notion API, where a database's schema lives on its DATA SOURCE
 * (`/v1/data_sources/{id}`) and relations reference a `data_source_id`.
 *
 * Idempotent and self-healing: run it any time (e.g. after the daily syncs add new rows) and
 * it only creates columns / writes links that are missing or wrong.
 *
 * Prereq: `ntn login` (one-time). Run:  npx tsx scripts/link-relations.ts
 */

import { execFileSync } from "node:child_process";

// ── Data source IDs of the 7 hub databases (the "collection://" ids). ────────────────
// Get them any time with: ntn datasources resolve <database-id>
const DS = {
	members: "13719b1a-7af2-4147-991f-45a3e2822b2f",
	events: "6a557ce0-3343-4125-b4bc-5ee3cf17a9de",
	attendees: "acbd3c0f-f4c1-40f4-9224-969dcf66dd70",
	speakers: "591edfbb-ef3f-46ed-99e8-7d069c300e45",
	subscribers: "7b98ca92-57b4-43f5-bd99-3227a20bdea9",
	metrics: "0a0a7788-2454-4762-9756-3399cd3af972",
};

// ── Relation specs: source.relationProp → target, matched by source token = target key ──
interface RelSpec {
	label: string;
	sourceDs: string;
	tokenProp: string;     // text column on the source holding the target's key value
	relationProp: string;  // relation column to create/fill on the source
	targetDs: string;
	targetKeyProp: string; // property on the target whose value the token matches
	backRefName: string;   // name for the auto-created reverse column on the target
}

const SPECS: RelSpec[] = [
	{ label: "Attendees → Event", sourceDs: DS.attendees, tokenProp: "Event Token", relationProp: "Event", targetDs: DS.events, targetKeyProp: "Meetup Token", backRefName: "Attendees" },
	{ label: "Attendees → Member", sourceDs: DS.attendees, tokenProp: "Member Token", relationProp: "Member", targetDs: DS.members, targetKeyProp: "Client Token", backRefName: "RSVPs" },
	{ label: "Speakers → Event", sourceDs: DS.speakers, tokenProp: "Event Token", relationProp: "Event", targetDs: DS.events, targetKeyProp: "Meetup Token", backRefName: "Speakers" },
	{ label: "Speakers → Member", sourceDs: DS.speakers, tokenProp: "Speaker Token", relationProp: "Speaker", targetDs: DS.members, targetKeyProp: "Client Token", backRefName: "Talks" },
	{ label: "Events → Organizer", sourceDs: DS.events, tokenProp: "Organizer Token", relationProp: "Organized By", targetDs: DS.members, targetKeyProp: "Client Token", backRefName: "Organized Events" },
	{ label: "Events → Month", sourceDs: DS.events, tokenProp: "Month Label", relationProp: "Month", targetDs: DS.metrics, targetKeyProp: "Month", backRefName: "Events" },
	{ label: "Subscribers → Member", sourceDs: DS.subscribers, tokenProp: "Member Token", relationProp: "Member", targetDs: DS.members, targetKeyProp: "Client Token", backRefName: "Subscription" },
];

// ── Notion call via the CLI (`ntn api`) — auth is your `ntn login`. ───────────────────
function ntnApi(path: string, method: "GET" | "POST" | "PATCH" = "GET", body?: unknown): any {
	const args = ["api", path];
	if (method !== "GET") args.push("-X", method);
	if (body !== undefined) args.push("-d", JSON.stringify(body));
	let out: string;
	try {
		out = execFileSync("ntn", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	} catch (e: any) {
		const msg = String(e.stderr || e.stdout || e.message || "").trim();
		throw new Error(`ntn api ${method} ${path} → ${msg.slice(0, 300)}`);
	}
	try { return JSON.parse(out); } catch { return {}; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Pull a plain-text value out of a title or rich_text property.
function getText(prop: any): string {
	if (!prop) return "";
	const arr = prop.type === "title" ? prop.title : prop.type === "rich_text" ? prop.rich_text : null;
	if (!arr) return "";
	return arr.map((t: any) => t.plain_text ?? "").join("").trim();
}

// Fetch every page of a data source (handles pagination).
function queryAll(dsId: string): any[] {
	const pages: any[] = [];
	let cursor: string | undefined;
	do {
		const data = ntnApi(`/v1/data_sources/${dsId}/query`, "POST", {
			page_size: 100,
			...(cursor ? { start_cursor: cursor } : {}),
		});
		pages.push(...(data.results ?? []));
		cursor = data.has_more ? data.next_cursor : undefined;
	} while (cursor);
	return pages;
}

// Ensure the source data source has the relation column; create it (two-way) if missing.
function ensureRelation(spec: RelSpec): void {
	const ds = ntnApi(`/v1/data_sources/${spec.sourceDs}`);
	if (ds.properties?.[spec.relationProp]?.type === "relation") return;

	const created = ntnApi(`/v1/data_sources/${spec.sourceDs}`, "PATCH", {
		properties: {
			[spec.relationProp]: {
				relation: { data_source_id: spec.targetDs, type: "dual_property", dual_property: {} },
			},
		},
	});

	// Best-effort: rename the auto-generated reverse column on the target.
	const syncedId = created.properties?.[spec.relationProp]?.relation?.dual_property?.synced_property_id;
	if (syncedId) {
		try {
			ntnApi(`/v1/data_sources/${spec.targetDs}`, "PATCH", {
				properties: { [syncedId]: { name: spec.backRefName } },
			});
		} catch (e) {
			console.warn(`  (couldn't rename reverse column to "${spec.backRefName}": ${(e as Error).message})`);
		}
	}
	console.log(`  created relation column "${spec.relationProp}" (↔ "${spec.backRefName}")`);
}

async function runSpec(spec: RelSpec): Promise<void> {
	console.log(`\n▶ ${spec.label}`);
	ensureRelation(spec);

	// Index the target: key value → page id.
	const index = new Map<string, string>();
	for (const p of queryAll(spec.targetDs)) {
		const key = getText(p.properties[spec.targetKeyProp]);
		if (key) index.set(key, p.id);
	}

	// Walk the source and set each relation by matching its token.
	const sourcePages = queryAll(spec.sourceDs);
	let linked = 0, already = 0, missing = 0, blank = 0;
	for (const p of sourcePages) {
		const token = getText(p.properties[spec.tokenProp]);
		if (!token) { blank++; continue; }
		const targetId = index.get(token);
		if (!targetId) { missing++; continue; }

		const current: string[] = (p.properties[spec.relationProp]?.relation ?? []).map((r: any) => r.id);
		if (current.length === 1 && current[0] === targetId) { already++; continue; }

		ntnApi(`/v1/pages/${p.id}`, "PATCH", {
			properties: { [spec.relationProp]: { relation: [{ id: targetId }] } },
		});
		linked++;
		await sleep(200); // gentle throttle on writes
	}
	console.log(`  linked ${linked}, already ${already}, no-match ${missing}, blank ${blank} (of ${sourcePages.length})`);
}

async function main() {
	console.log("Linking AI Tinkerers Hub relations via the Notion CLI (ntn api)…");
	for (const spec of SPECS) {
		try {
			await runSpec(spec);
		} catch (e) {
			console.error(`✗ ${spec.label}: ${(e as Error).message}`);
		}
	}
	console.log("\nDone.");
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
