# AI Tinkerers Hub — Notion Operator's Guide

Everything you need to do **outside the code** to run and use the hub. The TypeScript
worker is already built and deployed; this guide covers the Notion side: how it all fits
together, deploying changes, cleaning up old data, and — the fun part — turning the raw
synced databases into a hub you actually use.

Written to be read top to bottom the first time, then used as a reference.

---

## 1. The mental model

A **Notion Worker** is a small program (this repo) that runs on Notion's cloud. It has
**capabilities**. We use two kinds:

- **Syncs** — pull data from the AI Tinkerers API into Notion **databases** on a schedule.
- **Tools** — functions a Notion **Custom Agent** (an AI assistant) can call to answer
  questions using live API data.

Each capability has a **key** (a short string like `hubMembersSync`). The CLI (`ntn`)
uses these keys to trigger, inspect, and manage capabilities.

### "Managed" databases — the one rule that explains everything

Our 7 databases are **managed**: the worker owns them. That means:

- **Only syncs write to them.** You cannot type data into a synced cell — those columns
  are read-only and show a 🔒. The sync overwrites them on every run.
- **You _can_ add your own columns.** Any property you add yourself (a manual note, a
  rollup, a relation you draw) is left alone by the sync. This is how you extend the hub.
- **Schemas are additive-only.** The worker can _add_ a column to a managed database but
  can never _remove_ one or _change its type_. (This is why we created brand-new databases
  instead of reshaping the old ones — see §4.)

Mark this: **syncs own their columns; you own everything you add.**

---

## 2. One-time setup

You only do this once per machine.

### Install the CLI and log in
```bash
npm install              # installs deps incl. the ntn CLI used by this repo
ntn login                # opens a browser to connect your Notion workspace
ntn whoami               # confirms you're connected
```

### Secrets: `.env` vs the cloud
The worker needs the AI Tinkerers API key. There are **two** places secrets live:

| Where | Used by | How to set |
|---|---|---|
| `.env` file (local) | `--local` runs on your machine | edit the file |
| Cloud runtime | the deployed worker | `ntn workers env push` |

`.env` (already created for you) holds:
```
NOTION_API_TOKEN=...     # only needed if a capability calls Notion directly (ours don't rely on it)
AIT_API_KEY=sk_...       # the AI Tinkerers Agents API key — REQUIRED
AIT_WEBLOG_TOKEN=blog__… # DFW chapter id (optional; auto-resolved if blank)
HUB_BOOTSTRAP=0          # leave 0 normally; see §3 for first-time DB creation
```

After editing `.env`, push it to the cloud so the deployed worker sees the same values:
```bash
ntn workers env push --yes
```

> **Note on NOTION_API_TOKEN:** this is a *connection token* you create at
> <https://app.notion.com/developers/connections>. Our syncs write through the managed-database
> mechanism (not this token), so you don't strictly need it for them — but it's required if you
> ever add a capability that calls the Notion API directly, and for the cleanup option in §4.

---

## 3. Deploying

```bash
ntn workers deploy          # builds in the cloud and publishes all capabilities
```

After a deploy you'll see the list of capabilities (7 syncs + 4 tools).

### The two-step bootstrap (only matters when creating NEW databases)

Notion will refuse to **create** a brand-new managed database that already has relations
and select columns — but it's happy to **add** those columns to a database that already
exists. So first-time creation is two deploys, controlled by the `HUB_BOOTSTRAP` flag:

```bash
# Step 1 — create the 7 databases with bare schemas (title + id only)
#   set HUB_BOOTSTRAP=1 in .env, then:
ntn workers env push --yes
ntn workers deploy

# Step 2 — add all the rich columns + relations
#   set HUB_BOOTSTRAP=0 in .env, then:
ntn workers env push --yes
ntn workers deploy
```

You already did this — the databases exist. You'd only repeat it if you blow them away and
start over. For everyday changes (new column, new sync, schedule tweak), a single
`ntn workers deploy` is all you need, because adding to an existing database is always allowed.

### Watching syncs
```bash
ntn workers sync status                 # live dashboard (Ctrl-C to exit)
ntn workers sync status --no-watch      # print once and exit
```
Statuses: **HEALTHY** (last run ok), **INITIALIZING** (never run yet), **WARNING** (1–2
fails), **ERROR** (3+ fails), **DISABLED**.

### Running a sync now
Most syncs run **daily** on their own. To force one immediately:
```bash
ntn workers sync trigger hubMembersSync            # real run, writes to Notion
ntn workers sync trigger hubMembersSync --preview --local   # dry run, prints output, writes nothing
```

### Reading logs when something breaks
```bash
ntn workers runs list --plain | grep hubMembersSync | head -1 | cut -f1 | xargs ntn workers runs logs
```

---

## 4. Cleaning up the old databases

When we rebuilt the hub from scratch we created 7 new databases and left the old ones
**orphaned** (no sync writes to them anymore). There's also one **empty duplicate** that a
failed deploy created before we fixed it. None of these hurt anything, but they clutter your
workspace and the duplicate name is confusing.

**Why you delete these in the Notion app, not via code:** the worker's databases aren't
shared with any API integration, the `ntn` CLI has no "delete database" command, and
deleting is destructive — so the safe, reversible path is the UI. (Notion's trash is
restorable for 30 days, so this is low-risk.)

### Delete these 6 (right-click in the sidebar → **Move to Trash**)

| Database | Why | ID (last 4) |
|---|---|---|
| `AI Tinkerers — Events` | old worker | …`bc8e` |
| `AI Tinkerers — Monthly Metrics` | old worker | …`167e` |
| `AI Tinkerers — Subscribers` | old worker | …`8541` |
| `AI Tinkerers — Attendees` | old worker | …`7145` |
| `AI Tinkerers DFW — Sponsors` | old worker | …`48c2` |
| `AI Tinkerers Hub — Members` ← **the EMPTY one** | failed-deploy duplicate | …`21ea` |

⚠️ **There are two databases named "AI Tinkerers Hub — Members."** Keep the one with **185
rows** (ID ending …`30a6`); trash the **empty** one (ending …`21ea`). Open each and check the
row count before deleting if unsure.

### Keep these 7 (the live hub) — do not delete

| Database | ID (last 4) |
|---|---|
| `AI Tinkerers Hub — Members` | …`30a6` |
| `AI Tinkerers Hub — Events` | …`c2b8` |
| `AI Tinkerers Hub — Attendees` | …`e289` |
| `AI Tinkerers Hub — Speakers` | …`b030` |
| `AI Tinkerers Hub — Subscribers` | …`e7ee` |
| `AI Tinkerers Hub — Monthly Metrics` | …`3685` |
| `AI Tinkerers Hub — Sponsors` | …`a928` |

Your own top-level **`AI Tinkerers Hub`** page (…`721a`) is untouched — that's yours to build on (§5).

> **How database deletion works:** "Move to Trash" sets the database to archived. It vanishes
> from the sidebar but lives in **Trash** (bottom of the left sidebar) for 30 days, where you
> can **Restore** it. After 30 days it's permanently deleted. To delete immediately and
> permanently, empty it from Trash.

---

## 5. Building the hub in Notion (the fun part)

The syncs give you raw tables. Now you shape them into something usable. Everything here is
done in the Notion app and is **non-destructive** — views and added columns never interfere
with the sync.

### The seven databases and how they connect

```
Subscribers ─(Member)─► Members ◄─(RSVPs/Member)─ Attendees ─(Attendees/Event)─► Events
                          ▲                                                          │
                          ├─(Talks/Speaker)─► Speakers ─(Speakers/Event)────────────┤
                          └─(Organized By)──────────────────────────────────────────┘
                                                                  Events ─(Month)─► Monthly Metrics
```

- **Members** is the heart — one row per person: AI builder score, recommendation, computed
  history (Total RSVPs, Events Attended, Talks Submitted/Approved, First/Last Seen).
- **Attendees** is one row per RSVP.
- **Speakers** is the talk pipeline (only people who submitted a talk).
- **Events** is your event record; **Monthly Metrics / Sponsors** are reporting tables.

> ⚠️ **Important — how the links are actually built.** This Notion Workers environment
> can't create relation columns (a platform limitation we hit and verified). So the **syncs
> store the connections as text** — every Attendee row carries an `Event Token`, `Event Name`,
> and `Member Token`; Speakers carry event + speaker tokens; Events carry an `Organizer Token`
> and `Month Label`. That's enough to **group and filter** today (e.g. group Attendees by
> `Event Name` = who came to each event). To turn those into real **clickable relations**, run
> the linking script — see **"Building the relations"** below. (Sponsors↔Events still isn't in
> the API at all; link those by hand — see "Linking Sponsors to Events.")

### Views — same data, different lens

A **view** is a saved lens on a database: a filter + sort + layout. One database can have
many. Click **+ New view** at the top of any database.

| Layout | Best for | Example |
|---|---|---|
| **Table** | scanning everything | Members master list |
| **Board** (kanban) | a pipeline with stages | Speakers grouped by Status |
| **Gallery** | visual cards | Events (shows the Cover Photo) |
| **Calendar** | things with dates | Events by Date |

**Try these first:**

1. **Top builders** (Members → Table): Filter `AI Score` ≥ 700, Sort `AI Score` ↓.
   Instantly your strongest community members.
2. **Speaker pipeline** (Speakers → Board): Group by `Status`. Drag-free kanban of
   submitted → approved → main_stage.
3. **Event gallery** (Events → Gallery): Card preview = `Cover Photo`. A visual history of meetups.
4. **Who came to the last event** (Attendees → Table): Filter `Event` is [pick event],
   Sort `AI Score` ↓. Great for follow-ups.
5. **Speaker prospects** (Members → Table): Filter `Is Speaker` = unchecked **and**
   `AI Score` ≥ 700. People worth inviting to talk.

### Filters & sorts

Click **Filter** → choose a property → operator → value. Stack multiple (they AND together;
switch to OR in the filter menu). Click **Sort** → property → ascending/descending.
Because the data is structured, filters like "members in Dallas with score above 800 who
haven't spoken" are a few clicks.

### Grouping

In a Board view, **Group by** a select/status property (e.g. Speakers by `Status`,
Attendees by `RSVP State`). In a Table view you can also group to get collapsible sections
with subtotals.

### Linked databases (build a dashboard page)

Your `AI Tinkerers Hub` page can show **linked views** of these databases without duplicating
data. On that page type `/linked` → **Linked view of database** → pick e.g. `Hub — Members`,
then apply a filter. Add several linked views (top builders, upcoming event, speaker pipeline)
to make a single control center. Edits to the underlying data flow everywhere.

### Building the relations (the linking script)

The worker can't create relation columns in this environment, so a small driver script
(`scripts/link-relations.ts`) does it through the **Notion CLI** (`ntn api`) — which fully
supports relations. It creates the two-way relation columns (Attendees↔Events, Attendees↔Members,
Speakers↔Events/Members, Events→Organizer, Events↔Monthly Metrics) and fills them in by matching
the `*_Token` text columns. Idempotent and self-healing — safe to run any time.

It authenticates as **you** via `ntn login` (the same login you use to deploy), so there's **no
API token to manage and no databases to share** — the CLI already sees everything your account
can. The only prerequisite is being logged in:

```bash
ntn login                          # one-time (you've already done this to deploy)
npx tsx scripts/link-relations.ts  # build / refresh all relations
```

It prints, per relation, how many links it created / were already correct / had no match. Re-run
it after a new event's attendees sync in to link the new rows (or wire it to a daily cron).

> Under the hood it just calls `ntn api /v1/data_sources/{id}` and `ntn api /v1/pages/{id} -X PATCH`.
> If you ever recreate the databases, refresh the data-source IDs at the top of the script with
> `ntn datasources resolve <database-id>`.

### Rollups — let Notion compute across relations (learn this one)

**After** the linking script has run, the relation columns exist (Members gets `RSVPs` and
`Talks`; Events gets `Attendees` and `Speakers`), and you can summarize across them with a
**rollup** — a column that computes over a related database.

Example — count each member's RSVPs live:
1. Open **Members**, add a property, type **Rollup**.
2. **Relation:** `RSVPs` (the back-link the script created from Attendees).
3. **Property:** `RSVP Token`, **Calculate:** `Count`.

Now each member shows a live RSVP count next to our synced `Total RSVPs` — they should match.

**Great rollups to add:**
- On **Events**: rollup `Attendees` → `AI Score` → **Average** = "how strong was this event's crowd."
- On **Events**: rollup `Attendees` → count = a live attendance number straight from the linked RSVPs.
- On **Events**: rollup `Speakers` → count = number of talks.
- On **Members**: rollup `Talks` → `Status` → show whether they've ever hit `main_stage`.

> **No relations yet? Use grouping instead.** Even before you run the script, you can answer
> "who came to each event" by opening **Attendees**, grouping by **`Event Name`** (a text
> column the sync fills). Relations make it clickable; grouping gets you the answer today.

### Linking Sponsors to Events (manual)

Because the API can't tell us which sponsor backed which event, you maintain this one yourself
(it's only ~5 events). This is a **column you add**, so it stays editable — the sync never
touches columns you create:

1. Open the **Events** database → **+ Add a property** → type **Relation**.
2. Point it at **`AI Tinkerers Hub — Sponsors`**, name it `Sponsors`, and enable **Show on Sponsors**
   (so each sponsor also lists the events they backed).
3. In each event row, click the new `Sponsors` cell and pick the sponsor(s).

That's a real two-way relation you own — and you can rollup `Total Spend` on Events from it.

### A suggested Hub home page

On the `AI Tinkerers Hub` page:
- A **callout** at top with key numbers (current subscribers from Monthly Metrics, member count).
- **Linked view:** Members "Top builders" (filtered, sorted).
- **Linked view:** Events gallery (visual).
- **Linked view:** Speakers board (pipeline).
- **Linked view:** Attendees for the next/most-recent event.

---

## 6. The Custom Agent + tools

Beyond browsing tables, you can **ask** the hub questions. The worker exposes 4 **tools** that
read the **live** AI Tinkerers API (always current, even between syncs):

| Tool | What it answers |
|---|---|
| `searchMembers` | "Find members named …" → name, title, AI score, recommendation, city |
| `memberProfile` | "Tell me about [name]" → bio, score, RSVP/talk activity |
| `findSpeakerCandidates` | "High-scoring people matching [keyword] to invite to speak" |
| `eventStats` | "Attendance + traffic across events" |

### Create a Custom Agent and connect the tools
1. In Notion, go to **Notion AI → Custom Agents** (or search "Custom Agents" in settings).
2. **Create an agent** — give it a name like "AI Tinkerers Hub Assistant" and a purpose
   ("Help organizers find members, vet speakers, and report on events").
3. Under the agent's **Tools**, add the tools published by this worker
   (`searchMembers`, `memberProfile`, `findSpeakerCandidates`, `eventStats`).
4. Save. Now chat with the agent.

### Example prompts
- "Use findSpeakerCandidates to find people matching 'platform' with a score over 750."
- "Give me the profile for Dwayne Joseph."
- "Summarize attendance across all our events."

> Tools read the API directly, so they reflect reality even if a sync hasn't run yet. The
> **databases** are your browsable mirror; the **agent** is your live Q&A.

### Testing a tool yourself (optional)
```bash
ntn workers exec eventStats -d '{"nameContains": null}'           # against the deployed worker
ntn workers exec memberProfile --local -d '{"name": "Dwayne Joseph"}'   # locally via .env
```
(Every tool input field must be present; pass `null` for ones you're not using.)

---

## 7. Ongoing operations

- **What runs automatically:** all 7 syncs run **daily** (replace mode — each run re-fetches
  the full dataset and reconciles). You don't need to babysit them.
- **Force a refresh:** `ntn workers sync trigger <key>`.
- **A sync went WARNING/ERROR:** read its logs (§3). Common causes: an expired `AIT_API_KEY`
  (re-push via `ntn workers env push`), or an API change. Re-trigger after fixing.
- **Reset a sync** (start its cursor over): `ntn workers sync state reset <key>` then trigger.
- **Pause/resume a sync:** `ntn workers capabilities disable <key>` / `enable <key>`.
- **Subscriber coverage caveat:** the API's subscriber search caps results, so the
  **Subscribers** database is a best-effort index, not every subscriber. Accurate subscriber
  **counts** live in **Monthly Metrics**; the complete people list is **Members**.

### Capability keys reference
Syncs: `hubMembersSync`, `hubAttendeesSync`, `hubSpeakersSync`, `hubEventsSync`,
`hubSubscribersSync`, `hubMetricsSync`, `hubSponsorsSync`.
Tools: `searchMembers`, `memberProfile`, `findSpeakerCandidates`, `eventStats`.

---

## 8. Glossary

- **Weblog token** (`blog__…`) — the ID of the DFW chapter in the AI Tinkerers system.
- **Client token** (`client_…`) — a person's stable ID across all events. Primary key of **Members**.
- **Meetup token** (`mu_…`) — an event's stable ID. Primary key of **Events**.
- **RSVP token** (`rsvp_…`) — one person's signup to one event. Primary key of **Attendees** & **Speakers**.
- **Subscriber token** (`sub_…`) — a newsletter subscription. Primary key of **Subscribers**.
- **Managed database** — a database the worker owns; only syncs write its columns (you can add your own).
- **Capability** — one feature of the worker (a sync or a tool), addressed by its key.
- **Pacer** — a rate limiter that spaces out API calls so we don't exceed the AI Tinkerers limit.
- **Sync mode `replace`** — every run fetches the whole dataset; Notion adds/updates/deletes to match.
- **Primary key** — the column whose value uniquely identifies a row, used to match updates (upserts).
- **Rollup** — a Notion column that summarizes data from a related database (count, sum, latest, …).
- **Linked view** — a view of a database embedded on another page; shows the same live data.
- **Custom Agent** — a Notion AI assistant you configure and give tools to.
