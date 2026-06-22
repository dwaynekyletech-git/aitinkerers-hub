/**
 * HTTP client for DREAM.page — routes through a curl_cffi proxy so requests
 * pass Cloudflare's Chrome TLS fingerprint check. Node.js's native fetch uses
 * a different JA3 fingerprint and gets 403'd by CF Bot Management.
 *
 * When PROXY_URL is set (deployed workers), calls the proxy over HTTP.
 * Falls back to shelling out to the local Python helper for local development.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const BLOG_BASE  = "https://dallas-fort-worth.aitinkerers.org/blog";
const TOOLS_BASE = "https://dallas-fort-worth.aitinkerers.org/tools";

const HELPER = join(process.cwd(), "scripts", "dreampage_fetch.py");

async function cfFetch(url: string): Promise<string> {
	const cookie = process.env.DREAMPAGE_COOKIE ?? "";
	const csrf   = process.env.DREAMPAGE_CSRF_TOKEN ?? "";
	const proxyUrl = process.env.PROXY_URL;

	if (proxyUrl) {
		const res = await fetch(`${proxyUrl}/fetch`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Authorization": `Bearer ${process.env.PROXY_SECRET ?? ""}`,
			},
			body: JSON.stringify({ url, cookie, csrf }),
		});
		if (!res.ok) {
			throw new Error(`DREAM.page fetch failed (HTTP ${res.status}): ${url}`);
		}
		return res.text();
	}

	// Local fallback: shell out to the Python/curl_cffi helper
	try {
		const buf = execFileSync("python3", [HELPER, url, cookie, csrf], {
			maxBuffer: 20 * 1024 * 1024,
			timeout: 30_000,
		});
		return buf.toString("utf8");
	} catch (err: any) {
		const code = err.status ?? err.code ?? "?";
		throw new Error(`DREAM.page fetch failed (HTTP ${code}): ${url}`);
	}
}

function blogUrl(endpoint: string, params: Record<string, string> = {}): string {
	const token = process.env.DREAMPAGE_WEBLOG_TOKEN ?? "";
	const url   = new URL(`${BLOG_BASE}/${endpoint}`);
	url.searchParams.set("weblog_token", token);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return url.toString();
}

function toolsUrl(endpoint: string, params: Record<string, string> = {}): string {
	const url = new URL(`${TOOLS_BASE}/${endpoint}`);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return url.toString();
}

export async function blogJson(endpoint: string, params: Record<string, string> = {}): Promise<any> {
	const text = await cfFetch(blogUrl(endpoint, params));
	return JSON.parse(text);
}

export async function blogText(endpoint: string, params: Record<string, string> = {}): Promise<string> {
	return cfFetch(blogUrl(endpoint, params));
}

export async function toolsHtml(endpoint: string, params: Record<string, string> = {}): Promise<string> {
	return cfFetch(toolsUrl(endpoint, params));
}

export async function managementHtml(path: string): Promise<string> {
	return cfFetch(`https://dallas-fort-worth.aitinkerers.org${path}`);
}
