// Parsers for DREAM.page data formats

// ── CSV ───────────────────────────────────────────────────────────────────────

export function parseCSV(text: string): Record<string, string>[] {
	const lines = text.trim().split("\n");
	if (lines.length < 2) return [];
	const headers = parseCSVLine(lines[0]);
	return lines.slice(1).map(line => {
		const values = parseCSVLine(line);
		return Object.fromEntries(headers.map((h, i) => [h.trim(), (values[i] ?? "").trim()]));
	});
}

function parseCSVLine(line: string): string[] {
	const fields: string[] = [];
	let current = "";
	let inQuotes = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"' && !inQuotes) { inQuotes = true; continue; }
		if (ch === '"' && inQuotes) {
			if (line[i + 1] === '"') { current += '"'; i++; }
			else inQuotes = false;
			continue;
		}
		if (ch === ',' && !inQuotes) { fields.push(current); current = ""; continue; }
		current += ch;
	}
	fields.push(current);
	return fields;
}

// ── Sponsor HTML scraper ──────────────────────────────────────────────────────

export interface Sponsor {
	name: string;
	type: "Venue" | "Vendor" | "Investor" | "Partner" | null;
	lastSeen: string | null; // "Jun 2026"
	citiesCount: number | null;
}

const SPONSOR_JUNK = new Set([
	"cookie_policy.sh", "Dallas", "Houston", "Austin", "Seattle",
	"London", "Toronto", "Tokyo", "Sydney", "Singapore", "Berlin", "Paris",
]);
const SPONSOR_SKIP = /^(Venue|Vendor|Investor|Partner|View|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d|—|#)/i;

export function parseSponsors(html: string): Sponsor[] {
	let plain = html
		.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
		.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
		.replace(/<template[^>]*>[\s\S]*?<\/template>/gi, "")
		.replace(/<[^>]+>/g, "\n")
		.replace(/&amp;/g, "&")
		.replace(/&[a-z]+;/g, "")
		.replace(/\n{3,}/g, "\n\n");

	const start = plain.indexOf("Sponsor Directory");
	if (start > 0) plain = plain.slice(start);

	const out: Sponsor[] = [];
	const seen = new Set<string>();

	for (const block of plain.split("View people").slice(0, -1)) {
		const lines = block.split("\n").map(l => l.trim()).filter(l => l.length > 1);
		if (lines.length < 2) continue;

		const typeM = block.match(/\b(Venue|Vendor|Investor|Partner)\b/i);
		const dateM = block.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\b/);
		const countM = block.match(/—\s*(\d+)/);

		const cands = lines.filter(l =>
			!SPONSOR_JUNK.has(l) &&
			!SPONSOR_SKIP.test(l) &&
			l.length > 2 &&
			l.length < 80 &&
			!/https?:\/\/|^\d|\d{4,}|,\s*\d/.test(l)
		);
		const name = cands[0]?.trim();
		if (!name || seen.has(name)) continue;
		seen.add(name);

		const rawType = typeM?.[1];
		const type = rawType
			? ((rawType[0].toUpperCase() + rawType.slice(1).toLowerCase()) as Sponsor["type"])
			: null;

		out.push({
			name,
			type,
			lastSeen: dateM ? dateM[0] : null,
			citiesCount: countM ? parseInt(countM[1]) : null,
		});
	}
	return out;
}

// ── RSVP HTML scraper ─────────────────────────────────────────────────────────

export interface RsvpRecord {
	rsvpToken: string;
	name: string;
	state: "attending" | "waitlisted" | "cancelled_by_user";
	score: number;
	linkedinSlug: string;
	subscriberToken: string;
	clientToken: string;
	firstEvent: boolean;
}

export function parseRsvpPage(html: string): { records: RsvpRecord[]; totalPages: number } {
	const rowPattern = /<tr\b[^>]*data-rsvp-token='([^']+)'[^>]*>(.*?)(?=<tr\b|<\/tbody>)/gs;
	const records: RsvpRecord[] = [];

	for (const m of html.matchAll(rowPattern)) {
		const [, rsvpToken, row] = m;
		const name = row.match(/<a[^>]+\/profile\/[^'"]+['"][^>]*>([^<]+)<\/a>/)?.[1]?.trim() ?? "";
		const rawState = row.match(/data-rsvp-state='([^']+)'/)?.[1] ?? "attending";
		const state = (["attending", "waitlisted", "cancelled_by_user"].includes(rawState)
			? rawState : "attending") as RsvpRecord["state"];
		const score = parseInt(row.match(/data-score='(\d+)'/)?.[1] ?? "0", 10);
		const linkedinSlug = row.match(/href='https:\/\/www\.linkedin\.com\/in\/([^'/?]+)/)?.[1] ?? "";
		const subscriberToken = row.match(/data-subscriber-token='([^']+)'/)?.[1] ?? "";
		const clientToken = row.match(/data-client-token='([^']+)'/)?.[1] ?? "";
		const firstEvent = row.includes("1st Event");
		records.push({ rsvpToken, name, state, score, linkedinSlug, subscriberToken, clientToken, firstEvent });
	}

	const pageNums = [...html.matchAll(/screen-rsvps\?page=(\d+)/g)].map(m => parseInt(m[1], 10));
	const totalPages = pageNums.length > 0 ? Math.max(...pageNums) : 1;

	return { records, totalPages };
}

export function parseCheckedInTokens(html: string): Set<string> {
	const tokens = new Set<string>();
	for (const m of html.matchAll(/<tr\b[^>]*data-rsvp-token='([^']+)'/g)) {
		tokens.add(m[1]);
	}
	return tokens;
}

// ── Date helpers ──────────────────────────────────────────────────────────────

const MONTH: Record<string, string> = {
	Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
	Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

const MONTH_NAMES = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export function toISODate(value: string | null | undefined): string {
	if (!value) return "";
	const d = new Date(value);
	return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

// "Jun 2026" → "2026-06-01"
export function monthLabelToDate(label: string): string {
	const m = label.trim().match(/^(\w{3})\s+(\d{4})$/);
	if (m && MONTH[m[1]]) return `${m[2]}-${MONTH[m[1]]}-01`;
	return toISODate(`${label} 1`);
}

// "2026-06-04" → "Jun 2026"
export function isoToMonthLabel(isoDate: string): string {
	const m = isoDate.match(/^(\d{4})-(\d{2})/);
	if (!m) return "";
	const name = MONTH_NAMES[parseInt(m[2]) - 1];
	return name ? `${name} ${m[1]}` : "";
}

// "Jun 04, 2026" → "2026-06-04"
export function parseEventDate(value: string | null | undefined): string {
	if (!value) return "";
	const m = value.trim().match(/^(\w{3})\s+(\d{1,2}),\s+(\d{4})$/);
	if (m && MONTH[m[1]]) return `${m[3]}-${MONTH[m[1]]}-${m[2].padStart(2, "0")}`;
	return toISODate(value);
}
