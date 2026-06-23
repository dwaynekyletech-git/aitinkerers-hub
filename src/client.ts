/**
 * Thin client for the AI Tinkerers Agents API.
 * Base: https://aitinkerers.org/api/agents/v1
 * Auth: AIT_API_KEY env var (Bearer token)
 */

const API_BASE = "https://aitinkerers.org/api/agents/v1";

export async function aitApi(endpoint: string, body: Record<string, unknown> = {}): Promise<any> {
	const key = process.env.AIT_API_KEY ?? "";
	const res = await fetch(`${API_BASE}${endpoint}`, {
		method: "POST",
		headers: {
			"Authorization": `Bearer ${key}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
	});
	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`AIT API ${endpoint} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
	}
	const json = await res.json() as { ok: boolean; data: unknown; error?: { message?: string } };
	if (!json.ok) throw new Error(`AIT API ${endpoint} error: ${json.error?.message ?? JSON.stringify(json)}`);
	return json.data;
}

// Resolve and cache the Dallas Fort Worth weblog token.
// Set AIT_WEBLOG_TOKEN in .env to skip the lookup.
let _weblogToken: string | null = null;

export async function getWeblogToken(): Promise<string> {
	if (process.env.AIT_WEBLOG_TOKEN) return process.env.AIT_WEBLOG_TOKEN;
	if (_weblogToken) return _weblogToken;
	const data = await aitApi("/weblogs/lookup_city", { city: "Dallas Fort Worth" });
	const matches: any[] = data?.matches ?? [];
	const token = matches[0]?.weblog_token as string | undefined;
	if (!token) throw new Error("Could not resolve DFW weblog token — set AIT_WEBLOG_TOKEN in .env");
	_weblogToken = token;
	return token;
}

// ── Date helpers ──────────────────────────────────────────────────────────────

export function toDateStr(d: Date): string {
	return d.toISOString().slice(0, 10);
}

const MONTH_NAMES = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const MONTH_NUM: Record<string, string> = Object.fromEntries(
	MONTH_NAMES.map((name, i) => [name, String(i + 1).padStart(2, "0")])
);

// "2026-06-04T..." → "Jun 2026"
export function isoToMonthLabel(iso: string): string {
	const m = iso.match(/^(\d{4})-(\d{2})/);
	if (!m) return "";
	const name = MONTH_NAMES[parseInt(m[2]) - 1];
	return name ? `${name} ${m[1]}` : "";
}

// "Jun 2026" → "2026-06-01"
export function monthLabelToDate(label: string): string {
	const m = label.trim().match(/^(\w{3})\s+(\d{4})$/);
	if (m && MONTH_NUM[m[1]]) return `${m[2]}-${MONTH_NUM[m[1]]}-01`;
	return "";
}

// ── Domain helpers ──────────────────────────────────────────────────────────────

export interface GalleryPhoto {
	url?: string;
	caption?: string;
	quality_score?: number;
}

// Reduce an event's gallery_preview[] to the single highest-quality image URL.
export function pickCoverPhoto(gallery: GalleryPhoto[] | undefined | null): string {
	if (!gallery || gallery.length === 0) return "";
	const best = gallery.reduce((top, p) =>
		(p.quality_score ?? 0) > (top.quality_score ?? 0) ? p : top
	);
	return best.url ?? "";
}

// Pull a single city/state/country line out of a client.location object.
export function formatLocation(loc: any): string {
	if (!loc) return "";
	const parts = [loc.city, loc.state, loc.country].filter(Boolean);
	if (parts.length) return parts.join(", ");
	return loc.inferred_location ?? "";
}

// Title-case a lowercase API tag ("vendor" → "Vendor").
export function titleCase(s: string): string {
	return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

// Paginate rsvps/search weblog-wide. Calls onPage for each batch; pacer.wait() runs before each request.
// Returns total record count. Use inside a sync that loops internally (e.g. membersSync collect phase).
export async function eachRsvpPage(
	weblogToken: string,
	pacer: { wait: () => Promise<void> },
	onPage: (results: any[]) => void,
	pageSize = 100,
): Promise<number> {
	let offset = 0;
	let total = 0;
	for (;;) {
		await pacer.wait();
		const data = await aitApi("/rsvps/search", { weblog_token: weblogToken, limit: pageSize, offset });
		const results: any[] = data?.results ?? [];
		onPage(results);
		total += results.length;
		const next = data?.next_offset;
		if (!data?.truncated || next == null || results.length === 0) break;
		offset = next;
	}
	return total;
}
