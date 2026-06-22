# AI Tinkerers Hub — Notion Worker

A Notion Worker that syncs community data from the AI Tinkerers DFW platform into four organized Notion databases. Run it locally on demand, or deploy to Notion's cloud for automatic daily syncs.

---

## What It Does

Pulls four data sources from `dallas-fort-worth.aitinkerers.org` and writes them into your Notion workspace:

| Sync | Source Endpoint | Records | Frequency |
|---|---|---|---|
| `subscribersSync` | `/blog/export_subscribers` (CSV) | ~250, grows over time | Daily |
| `eventsSync` | `/blog/event_funnel_data` (JSON) | 1 per event | Daily |
| `monthlyMetricsSync` | `/blog/subscriber_growth_data` + `/blog/email_performance_data` (JSON) | 1 row per month, 14 months | Daily |
| `sponsorsSync` | `/tools/sponsors?city=Dallas+Fort+Worth` (HTML) | ~13 DFW sponsors | Daily |

All syncs run in **replace mode** — each run fetches the complete current dataset and Notion reconciles additions, updates, and deletions automatically. No incremental state to manage.

---

## Project Structure

```
aitinkerers-hub/
├── src/
│   ├── index.ts              # Worker entry point — databases, schemas, and syncs
│   ├── client.ts             # HTTP client for DREAM.page API (shells to Python)
│   └── parsers.ts            # CSV parser, HTML sponsor scraper, date helpers
├── scripts/
│   └── dreampage_fetch.py    # Python/curl_cffi helper that bypasses Cloudflare TLS inspection
├── workers.json              # Notion Worker registration (workspace + worker IDs)
├── .env                      # Credentials — never commit this file
├── .env.example              # Template for .env
├── package.json
└── tsconfig.json
```

---

## Why the Python Script Exists

The DREAM.page backend sits behind **Cloudflare Bot Management**, which validates every request against the **JA3 TLS fingerprint** of the HTTP client. Node.js native `fetch` has a different fingerprint than Chrome and gets blocked with `HTTP 403` — even when session cookies are valid.

The fix: `src/client.ts` shells out to `scripts/dreampage_fetch.py`, which uses Python's `curl_cffi` library with `impersonate="chrome"`. This replays Chrome's exact TLS handshake and passes Cloudflare's check.

```
Notion Worker (TypeScript / Node.js)
    └── src/client.ts
        └── execFileSync("python3", ["scripts/dreampage_fetch.py", url, cookie, csrf])
            └── curl_cffi.requests.get(url, impersonate="chrome")
                └── DREAM.page API  ✅
```

> **Cloud deployment note:** This Python subprocess bridge works locally. For deployed workers on Notion's hosted cloud, a different approach would be needed — either a lightweight Python proxy service, or a REST API key from the AI Tinkerers platform team (the `/api/*` endpoints exist but require a bearer token not exposed in the frontend).

---

## Notion Databases

### AI Tinkerers — Subscribers

One row per subscriber. `Subscriber Token` (e.g. `sub_LOT_GF2rzVM`) is the stable unique ID used for upserts.

| Property | Type | Notes |
|---|---|---|
| Name | Title | First + Last; falls back to "Anonymous" |
| Subscriber Token | Rich Text | Stable unique ID — primary key |
| Joined | Date | ISO date of subscription |
| LinkedIn | URL | ~62% fill rate |
| Twitter | Rich Text | ~10% fill rate |
| GitHub | URL | ~27% fill rate |

---

### AI Tinkerers — Events

One row per meetup event. `Event Token` (e.g. `mu_dzRgXQ24gTA`) is the stable unique ID.

| Property | Type | Notes |
|---|---|---|
| Name | Title | Full event title |
| Event Token | Rich Text | Stable unique ID — primary key |
| Date | Date | Event date |
| RSVPs | Number | Total RSVPs |
| Check-ins | Number | Actual attendees at the door |
| Show Rate % | Number | `check_ins / rsvps × 100` |
| New Subscribers | Number | Net new subscribers from this event |
| Email Opens | Number | Pre-event promotional email opens |
| Email Clicks | Number | Pre-event promotional email clicks |

---

### AI Tinkerers — Monthly Metrics

One row per calendar month (e.g. `"Jun 2026"`), keyed by month label. Merges subscriber growth data with email performance data from two API calls.

| Property | Type | Notes |
|---|---|---|
| Month | Title | e.g. "Jun 2026" — also the primary key |
| Total Subscribers | Number | Cumulative count at end of month |
| New Subscribers | Number | Joined this month |
| Unsubscribes | Number | Left this month |
| Net Growth | Number | New minus Unsubscribes |
| Emails Sent | Number | Total emails sent this month |
| Open Rate % | Number | e.g. 51.7 = 51.7% |
| Click Rate % | Number | |
| Rolling 3-Month Growth | Number | 3-month rolling net subscriber growth |

---

### AI Tinkerers DFW — Sponsors

One row per sponsor, keyed by a normalized slug of the company name (e.g. `parr-library`). Scraped from the server-rendered HTML sponsor directory.

| Property | Type | Notes |
|---|---|---|
| Name | Title | Company or organization name |
| Sponsor Key | Rich Text | Normalized slug — primary key |
| Type | Select | Venue / Vendor / Investor / Partner |
| Last Active | Date | Most recent month they sponsored an event |
| Cities Count | Number | How many AI Tinkerers cities they've sponsored |

**Multi-city support:** The `?city=` query parameter works across all 231 AI Tinkerers chapters. Change the city in `src/index.ts` to pull sponsors for any chapter:
```typescript
const html = await toolsHtml("sponsors", { city: "Austin" });
```

---

## Setup

### Prerequisites

- **Node.js ≥ 22** and **npm ≥ 10.9**
- **Python 3** with `curl_cffi`:
  ```bash
  pip install curl_cffi
  ```
- **Notion Workers CLI** (`ntn`) ≥ 0.17:
  ```bash
  npm install -g @notionhq/workers-cli
  ntn login
  ```

### Install Dependencies

```bash
cd aitinkerers-hub
npm install
```

### Configure Environment Variables

```bash
cp .env.example .env
```

Open `.env` and fill in the values:

```env
NOTION_API_TOKEN=ntn_...            # Notion connection token
DREAMPAGE_WEBLOG_TOKEN=blog__BNbxQDeq7k  # Static for DFW — already set
DREAMPAGE_COOKIE="..."              # Full browser session cookie string
DREAMPAGE_CSRF_TOKEN=...            # CSRF token from browser headers
```

#### Getting the Notion API Token

Go to `https://app.notion.com/developers/connections`, create a connection, and copy the token.

#### Getting DREAM.page Credentials

1. Open Chrome → `https://dallas-fort-worth.aitinkerers.org/blog/account`
2. Open DevTools (Cmd+Option+I) → **Network** tab → refresh the page
3. Click any request → **Headers** tab → scroll to **Request Headers**
4. Copy the full `cookie` header value → paste as `DREAMPAGE_COOKIE`
5. Copy the `x-csrf-token` header value → paste as `DREAMPAGE_CSRF_TOKEN`

---

## Commands

### Type Check (no side effects)
```bash
npm run check
```
Runs the TypeScript compiler without emitting. Catches type errors before you run anything.

### Preview a Sync — dry run, no writes to Notion
```bash
ntn workers sync trigger subscribersSync --local --preview
ntn workers sync trigger eventsSync --local --preview
ntn workers sync trigger monthlyMetricsSync --local --preview
ntn workers sync trigger sponsorsSync --local --preview
```
Prints the full list of upserts that *would* be written. Use this to verify data before committing.

### Run a Sync — writes to Notion
```bash
ntn workers sync trigger subscribersSync --local
ntn workers sync trigger eventsSync --local
ntn workers sync trigger monthlyMetricsSync --local
ntn workers sync trigger sponsorsSync --local
```

### Run All Syncs at Once
```bash
for sync in subscribersSync eventsSync monthlyMetricsSync sponsorsSync; do
  ntn workers sync trigger $sync --local
done
```

### Deploy to Notion Cloud (automatic daily syncs)
```bash
ntn workers deploy
```
After deploying, all four syncs run on their `"1d"` schedule without manual intervention. See the cloud deployment note under "Why the Python Script Exists" for current limitations.

### Other Useful CLI Commands
```bash
ntn workers list                        # list all registered workers
ntn workers sync status                 # live-updating sync run status
ntn workers sync state reset <syncKey>  # restart a sync from scratch
ntn workers capabilities disable <key> # pause a sync
ntn workers capabilities enable <key>  # resume a sync
ntn workers env set KEY=value           # set a secret for deployed workers
ntn workers env pull                    # pull deployed secrets to local .env
```

---

## Maintenance

### When Syncs Return 403 Errors

Your `_sloppy_joe_web_session` cookie has expired (typical lifespan: 2–4 weeks of inactivity). To refresh:

1. Open Chrome → `https://dallas-fort-worth.aitinkerers.org/blog/account`
2. DevTools → Network → refresh the page → click any request
3. Copy the fresh `cookie` header → update `DREAMPAGE_COOKIE` in `.env`
4. Copy the fresh `x-csrf-token` header → update `DREAMPAGE_CSRF_TOKEN` in `.env`

**Cookie lifespan reference:**

| Cookie | Lifespan |
|---|---|
| `client_session_token` | Expires April 2027 — long-lived |
| `_sloppy_joe_web_session` | 2–4 weeks of inactivity — most likely to need refreshing |
| `cf_clearance` | Replaced by the `curl_cffi` Chrome impersonation — no longer needed |

---

## Available Endpoints (Not Yet Synced)

These endpoints were discovered during exploration and could power additional Notion databases:

| Endpoint | Returns |
|---|---|
| `/blog/cohort_retention_data` | Newsletter retention by subscriber cohort |
| `/blog/email_client_deliverability_data` | Monthly delivery, bounce, and complaint rates |
| `/blog/opt_out_metrics` | Monthly unsubscribe counts and 3-month rolling rate |
| `/blog/recent_growth_drivers_rows` | Per-event subscriber growth stats |

**Gated endpoints** (require a bearer API key from AI Tinkerers HQ — not exposed in the frontend):
- `/api/sponsors` — full sponsor REST API
- `/api/mc/posts` — message board posts

---

## Adding a New Sync

1. Add a `worker.database(...)` block in `src/index.ts` with the schema
2. Add a `worker.sync(...)` block with `execute` that calls `blogJson`, `blogText`, or `toolsHtml`
3. Add any new parsers to `src/parsers.ts`
4. Test with `npm run check`, then `--local --preview` before writing to Notion

---

## Notion Workers Reference

Full SDK documentation: [developers.notion.com/workers](https://developers.notion.com/workers/get-started/overview)

The sections below are preserved from the framework template for quick reference.

### Quick start

Install the `ntn` CLI and scaffold a new worker:

```shell
curl -fsSL https://ntn.dev | bash
ntn workers new my-worker
cd my-worker
```

> [!TIP]
> The template ships with a `/sync` slash command in your coding agent (Claude Code, Codex, etc.) that scaffolds a new sync capability interactively — it asks about your data source, mode, and pagination, then generates working code.

## Tools quickstart

A tool gives your Notion agent a new ability. Here's a simple greeting tool in `src/index.ts`:

```ts
import { Worker } from "@notionhq/workers";
import { j } from "@notionhq/workers/schema-builder";

const worker = new Worker();
export default worker;

worker.tool("sayHello", {
	title: "Say Hello",
	description: "Returns a friendly greeting for the given name.",
	schema: j.object({
		name: j.string().describe("The name to greet."),
	}),
	execute: ({ name }) => `Hello, ${name}!`,
});
```

Deploy and add the tool to your agent:

```shell
ntn workers deploy
```

![Adding a custom tool to your Notion agent](docs/custom-tool.png)

## Syncs quickstart

A sync pulls data from an external source into a Notion database.

**Fast path:** run the `/sync` slash command in your coding agent (Claude Code, Codex, etc.) to scaffold a sync interactively. It walks through the data source, picks `replace` vs `incremental` + backfill, designs pagination, and writes the code into `src/index.ts`.

**Manual path:** here's a simple sync in `src/index.ts`:

```ts
import { Worker } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";

const worker = new Worker();
export default worker;

const issues = worker.database("issues", {
	type: "managed",
	initialTitle: "Issues",
	primaryKeyProperty: "Issue ID",
	schema: {
		properties: {
			Title: Schema.title(),
			"Issue ID": Schema.richText(),
		},
	},
});

const issueTracker = worker.pacer("issueTracker", { allowedRequests: 10, intervalMs: 1000 });

worker.sync("issuesSync", {
	database: issues,
	execute: async () => {
		await issueTracker.wait();
		const items = await fetchIssues(); // your data source
		return {
			changes: items.map((issue) => ({
				type: "upsert" as const,
				key: issue.id,
				properties: {
					Title: Builder.title(issue.title),
					"Issue ID": Builder.richText(issue.id),
				},
			})),
			hasMore: false,
		};
	},
});
```

Deploy and your sync runs automatically on a schedule (default: every 30 minutes):

```shell
ntn workers deploy
ntn workers sync status
```

## Webhooks quickstart

A webhook exposes an HTTP endpoint that external services (GitHub, Stripe, etc.) can call to push events into your worker:

```ts
import { Worker } from "@notionhq/workers";

const worker = new Worker();
export default worker;

worker.webhook("onExternalEvent", {
	title: "External Event Handler",
	description: "Processes incoming webhook requests",
	execute: async (events) => {
		for (const event of events) {
			console.log("Delivery:", event.deliveryId);
			console.log("Method:", event.method);
			console.log("Body:", event.body);
		}
	},
});
```

Deploy and grab the webhook URL to give to the external service:

```shell
ntn workers deploy
ntn workers webhooks list
```

## Tools reference

### Schema builder

Use the schema builder (`j`) to define tool inputs. It auto-sets `required` and `additionalProperties`, and provides TypeScript type inference:

```ts
import { j } from "@notionhq/workers/schema-builder";

schema: j.object({
	query: j.string().describe("Search query"),
	limit: j.number().describe("Max results").nullable(),
})
```

Use `.nullable()` to mark a field as optional. Use `.describe()` to tell the agent what the field is for.

### Output schema

Optionally define the shape of what your tool returns:

```ts
worker.tool("search", {
	title: "Search",
	description: "Search for items",
	schema: j.object({
		query: j.string().describe("Search query"),
	}),
	outputSchema: j.object({
		results: j.array(j.string()),
	}),
	execute: async ({ query }) => {
		return { results: [] };
	},
});
```

### Execute function

The `execute` function receives the validated input and a context object:

```ts
execute: async (input, context) => {
	// context.notion — authenticated Notion SDK client
	const { query, limit = 10 } = input;
	return { results: [] };
}
```

## Syncs reference

### Databases and schema

Declare databases with `worker.database()` and define schemas with `Schema` helpers. Build property values with `Builder`:

```ts
import * as Schema from "@notionhq/workers/schema";
import * as Builder from "@notionhq/workers/builder";

const records = worker.database("records", {
	type: "managed",
	initialTitle: "My Data",
	primaryKeyProperty: "ID",
	schema: {
		properties: {
			Name: Schema.title(),
			ID: Schema.richText(),
		},
	},
});

// In execute, return changes with matching property values:
properties: {
	Name: Builder.title("Item name"),
	ID: Builder.richText("item-1"),
}
```

`primaryKeyProperty` specifies which property to use as the unique key for each record.

### Sync modes

**Replace** (`mode: "replace"`) — each sync cycle returns the full dataset. After the final `hasMore: false`, any records not seen are deleted:

```ts
worker.sync("teamsSync", {
	database: teams,
	mode: "replace",
	execute: async (state) => {
		const page = state?.page ?? 1;
		await myApi.wait();
		const { items, hasMore } = await fetchPage(page, 100);
		return {
			changes: items.map((item) => ({
				type: "upsert" as const,
				key: item.id,
				properties: { Name: Builder.title(item.name), ID: Builder.richText(item.id) },
			})),
			hasMore,
			nextState: hasMore ? { page: page + 1 } : undefined,
		};
	},
});
```

**Incremental** (`mode: "incremental"`) — each cycle returns only what changed since the last run. Records not mentioned are left unchanged. Deletions must be explicit:

```ts
worker.sync("eventsSync", {
	database: events,
	mode: "incremental",
	execute: async (state) => {
		await myApi.wait();
		const { upserts, deletes, nextCursor } = await fetchChanges(state?.cursor);
		return {
			changes: [
				...upserts.map((item) => ({
					type: "upsert" as const,
					key: item.id,
					properties: { Name: Builder.title(item.name), ID: Builder.richText(item.id) },
				})),
				...deletes.map((id) => ({ type: "delete" as const, key: id })),
			],
			hasMore: Boolean(nextCursor),
			nextState: nextCursor ? { cursor: nextCursor } : undefined,
		};
	},
});
```

Use `replace` for smaller datasets (<1k records). Use `incremental` for larger datasets or when the API supports change tracking.

### Pagination

Syncs run as a chain of `execute` calls within a sync cycle:

1. Return changes with `hasMore: true` and a `nextState` value
2. The runtime calls `execute` again with that state
3. Continue until you return `hasMore: false`

`nextState` can be any serializable value — a cursor string, page number, timestamp, or object. Start with batch sizes of ~100 changes.

### Schedule

By default syncs run every 30 minutes. Set `schedule` to an interval like `"15m"`, `"1h"`, `"1d"` (min `"1m"`, max `"7d"`), `"continuous"`, or `"manual"`:

```ts
worker.sync("fastSync", {
	database: myDb,
	schedule: "5m",
	// ...
});
```

### Relations

Two databases can relate to each other using `Schema.relation()` and `Builder.relation()`:

```ts
const projects = worker.database("projects", {
	type: "managed",
	initialTitle: "Projects",
	primaryKeyProperty: "Project ID",
	schema: {
		properties: {
			Name: Schema.title(),
			"Project ID": Schema.richText(),
		},
	},
});

const tasks = worker.database("tasks", {
	type: "managed",
	initialTitle: "Tasks",
	primaryKeyProperty: "Task ID",
	schema: {
		properties: {
			Name: Schema.title(),
			"Task ID": Schema.richText(),
			Project: Schema.relation("projectsSync", {
				twoWay: true,
				relatedPropertyName: "Tasks",
			}),
		},
	},
});

worker.sync("projectsSync", {
	database: projects,
	execute: async () => { /* ... */ },
});

worker.sync("tasksSync", {
	database: tasks,
	execute: async () => {
		const items = await fetchTasks();
		return {
			changes: items.map((task) => ({
				type: "upsert" as const,
				key: task.id,
				properties: {
					Name: Builder.title(task.name),
					"Task ID": Builder.richText(task.id),
					Project: [Builder.relation(task.projectId)],
				},
			})),
			hasMore: false,
		};
	},
});
```

### Sync CLI commands

```shell
ntn workers sync status              # live-updating status
ntn workers sync trigger <key> --preview  # preview output without writing to the database
ntn workers sync trigger <key>           # trigger a real sync immediately
ntn workers sync state reset <key>   # restart from scratch
ntn workers capabilities disable <key>  # pause a sync
ntn workers capabilities enable <key>   # resume a sync
```

> [!NOTE]
> Deploying does **not** reset sync state — syncs resume from their last cursor position. Use `ntn workers sync state reset <key>` to restart from scratch.

## Webhooks reference

### The event object

The `execute` function receives an array of `WebhookEvent` objects:

| Property | Type | Description |
| :-- | :-- | :-- |
| `deliveryId` | `string` | Unique ID for this delivery, stable across retries. |
| `body` | `Record<string, unknown>` | Parsed JSON body (`{}` if not a JSON object). |
| `rawBody` | `string` | Original request body as a string. Use for signature verification. |
| `headers` | `Record<string, string>` | Request headers (lowercased names). |
| `method` | `string` | HTTP method (webhook URLs accept `POST`). |

### Verifying requests

Most webhook providers sign requests with a shared secret. Verify using `event.rawBody` and `event.headers`, and throw `WebhookVerificationError` when verification fails:

```ts
import * as crypto from "node:crypto";
import { WebhookVerificationError, Worker } from "@notionhq/workers";

const worker = new Worker();
export default worker;

function verifyGitHubSignature(
	rawBody: string,
	headers: Record<string, string>,
): void {
	const secret = process.env.GITHUB_WEBHOOK_SECRET;
	if (!secret) {
		throw new WebhookVerificationError("GITHUB_WEBHOOK_SECRET not configured");
	}

	const signature = headers["x-hub-signature-256"];
	if (!signature?.startsWith("sha256=")) {
		throw new WebhookVerificationError("Invalid GitHub signature");
	}

	const expected = `sha256=${crypto
		.createHmac("sha256", secret)
		.update(rawBody)
		.digest("hex")}`;

	if (
		signature.length !== expected.length ||
		!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
	) {
		throw new WebhookVerificationError("Invalid GitHub signature");
	}
}

worker.webhook("onGithubPush", {
	title: "GitHub Push Webhook",
	description: "Handles push events from GitHub repositories",
	execute: async (events) => {
		for (const event of events) {
			verifyGitHubSignature(event.rawBody, event.headers);
			console.log("Verified GitHub event:", event.body);
		}
	},
});
```

Store the signing secret before deploying:

```shell
ntn workers env set GITHUB_WEBHOOK_SECRET=your-secret
```

> [!WARNING]
> After 5 consecutive `WebhookVerificationError` failures, Notion blocks the webhook. Redeploy the worker to reset the counter.

### Webhook URLs

Each webhook gets a unique URL that acts as a shared secret:

```text
https://www.notion.so/webhooks/worker/{spaceId}/{workerId}/{uniqueWebhookId}/{webhookName}
```

Use the CLI to view URLs:

```shell
ntn workers webhooks list
```

> [!WARNING]
> Treat webhook URLs as secrets. Anyone with the full URL can send events unless you add signature verification.

### Execution and retries

Webhook requests are acknowledged with `202 Accepted` and your handler runs asynchronously. If your handler throws a non-verification error, Notion retries the run up to 3 times. `WebhookVerificationError` is never retried.

### Webhook CLI commands

```shell
ntn workers webhooks list              # show webhook URLs
```

## Authentication & secrets

### Secrets

Store API keys and credentials:

```shell
ntn workers env set API_KEY=your-secret
```

For local development, pull secrets to a `.env` file:

```shell
ntn workers env pull
```

Access them via `process.env`:

```ts
const apiKey = process.env.API_KEY;
```

### OAuth

For services requiring user authorization (GitHub, Google, etc.):

```ts
const githubAuth = worker.oauth("githubAuth", {
	name: "github-oauth",
	authorizationEndpoint: "https://github.com/login/oauth/authorize",
	tokenEndpoint: "https://github.com/login/oauth/access_token",
	scope: "repo user",
	clientId: process.env.GITHUB_CLIENT_ID ?? "",
	clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
});
```

> [!NOTE]
> A Notion-managed OAuth shorthand (`{ provider: "google" }`) also exists but is in alpha and behind a feature flag. Most developers should use the user-managed approach shown above.

After deploying, configure your OAuth provider's redirect URL:

```shell
ntn workers oauth show-redirect-url
ntn workers oauth start githubAuth
```

Use the token in your tools:

```ts
worker.tool("getGitHubRepos", {
	title: "Get GitHub Repos",
	description: "Fetch user's GitHub repositories",
	schema: j.object({}),
	execute: async () => {
		const token = await githubAuth.accessToken();
		const response = await fetch("https://api.github.com/user/repos", {
			headers: { Authorization: `Bearer ${token}` },
		});
		return response.json();
	},
});
```

## What you can build

<details open>
<summary><strong>Sync external data into Notion</strong></summary>

```ts
const customers = worker.database("customers", {
	type: "managed",
	initialTitle: "Customers",
	primaryKeyProperty: "Customer ID",
	schema: {
		properties: {
			Name: Schema.title(),
			"Customer ID": Schema.richText(),
			Email: Schema.richText(),
		},
	},
});

const crm = worker.pacer("crm", { allowedRequests: 10, intervalMs: 1000 });

worker.sync("customersSync", {
	database: customers,
	execute: async (state) => {
		const page = state?.page ?? 1;
		await crm.wait();
		const { customers: items, hasMore } = await fetchCustomers(page);
		return {
			changes: items.map((c) => ({
				type: "upsert" as const,
				key: c.id,
				properties: {
					Name: Builder.title(c.name),
					"Customer ID": Builder.richText(c.id),
					Email: Builder.richText(c.email),
				},
			})),
			hasMore,
			nextState: hasMore ? { page: page + 1 } : undefined,
		};
	},
});
```

</details>

<details>
<summary><strong>Give agents a phone with Twilio</strong></summary>

```ts
worker.tool("sendSMS", {
	title: "Send SMS",
	description: "Send a text message to a phone number",
	schema: j.object({
		to: j.string().describe("Phone number in E.164 format"),
		message: j.string().describe("Message to send"),
	}),
	execute: async ({ to, message }) => {
		const response = await fetch(
			`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`,
			{
				method: "POST",
				headers: {
					Authorization: `Basic ${Buffer.from(
						`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`,
					).toString("base64")}`,
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: new URLSearchParams({
					To: to,
					From: process.env.TWILIO_PHONE_NUMBER ?? "",
					Body: message,
				}),
			},
		);

		if (!response.ok) throw new Error(`Twilio API error: ${response.statusText}`);
		return "Message sent successfully";
	},
});
```

</details>

<details>
<summary><strong>Post to Discord, WhatsApp, and Teams</strong></summary>

```ts
worker.tool("postToDiscord", {
	title: "Post to Discord",
	description: "Send a message to a Discord channel",
	schema: j.object({
		message: j.string().describe("Message to post"),
	}),
	execute: async ({ message }) => {
		const response = await fetch(process.env.DISCORD_WEBHOOK_URL ?? "", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content: message }),
		});

		if (!response.ok) throw new Error(`Discord API error: ${response.statusText}`);
		return "Posted to Discord";
	},
});
```

</details>

<details>
<summary><strong>Turn a Notion page into a podcast with ElevenLabs</strong></summary>

```ts
worker.tool("createPodcast", {
	title: "Create Podcast from Page",
	description: "Convert page content to audio using ElevenLabs",
	schema: j.object({
		content: j.string().describe("Page content to convert"),
		voiceId: j.string().describe("ElevenLabs voice ID"),
	}),
	execute: async ({ content, voiceId }) => {
		const response = await fetch(
			`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
			{
				method: "POST",
				headers: {
					"xi-api-key": process.env.ELEVENLABS_API_KEY ?? "",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ text: content, model_id: "eleven_monolingual_v1" }),
			},
		);

		if (!response.ok) throw new Error(`ElevenLabs API error: ${response.statusText}`);
		const audioBuffer = await response.arrayBuffer();
		return `Generated ${audioBuffer.byteLength} bytes of audio`;
	},
});
```

</details>

<details>
<summary><strong>Get live stocks, weather, and traffic</strong></summary>

```ts
worker.tool("getWeather", {
	title: "Get Weather",
	description: "Get current weather for a location",
	schema: j.object({
		location: j.string().describe("City name or zip code"),
	}),
	execute: async ({ location }) => {
		const response = await fetch(
			`https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(location)}&appid=${process.env.OPENWEATHER_API_KEY}&units=metric`,
		);

		if (!response.ok) throw new Error(`Weather API error: ${response.statusText}`);

		const data = await response.json();
		return `${data.name}: ${data.main.temp}°C, ${data.weather[0].description}`;
	},
});
```
</details>

## Helpful CLI commands

```shell
# Deploy your worker to Notion
ntn workers deploy

# Test a tool locally
ntn workers exec <toolName> --local -d '{"key": "value"}'

# Monitor sync status (live-updating)
ntn workers sync status

# Preview sync output without writing to the database
ntn workers sync trigger <syncKey> --preview

# Trigger a real sync immediately (writes to the database, bypasses schedule)
ntn workers sync trigger <syncKey>

# Reset sync state (restart from scratch)
ntn workers sync state reset <syncKey>

# List all capabilities
ntn workers capabilities list

# Pause / resume a sync
ntn workers capabilities disable <syncKey>
ntn workers capabilities enable <syncKey>

# List webhook URLs
ntn workers webhooks list

# Manage authentication
ntn login
ntn logout

# Store API keys and secrets
ntn workers env set API_KEY=your-secret

# View execution logs
ntn workers runs logs <runId>

# Start OAuth flow
ntn workers oauth start <oauthName>

# Show OAuth redirect URL (set this in your provider's app settings)
ntn workers oauth show-redirect-url

# Display help for all commands
ntn --help
```

## Local development

```shell
npm run check # type-check
npm run build # emit dist/
```

Store secrets in `.env` for local development:

```shell
ntn workers env pull
```

## Learn more

Read the full [Workers documentation](https://developers.notion.com/workers/get-started/overview) or join the [Notion Dev Slack](https://join.slack.com/t/notiondevs/shared_invite/zt-3u9oid9q8-HLUBmMVWYK~g9HFo4U4raA).
