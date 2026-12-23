# Cloudflare: from one SQLite Durable Object to one Durable Object per family (Free plan)

Research date: 2026-12-19. All Cloudflare docs pages were fetched on that date. "Page date" is the `dateModified` value in each page's metadata (the pages show no visible date). Numbers are quoted from the pages named. Arithmetic and design conclusions are under "Inferences" and are mine, not Cloudflare's.

Abbreviations: DO = Durable Object.

## 1. The "one Durable Object per tenant" pattern: addressing, isolation, routing, and the global directory

### Takeaway
Cloudflare's own best-practice page tells you to create one DO per logical unit ("tenant workspace" is one of its examples) and not to run one global object. The entry Worker stays stateless and routes by a deterministic name. The docs do not prescribe how to keep a tenant directory, so the choice between a directory DO, KV and D1 is a design decision; for 2 to 30 families a single small directory DO (or D1) fits the free plan best.

### Cited Findings
- "Create one Durable Object per logical unit that needs coordination"; examples listed: chat room, game session, document, user data, tenant workspace. "Each 'atom' of your application gets its own single-threaded execution environment with private storage." — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- "Do not create a single 'global' Durable Object that handles all requests"; "This becomes a bottleneck as traffic grows." — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- "Use `getByName()` with meaningful, deterministic strings for consistent routing." "The same input always produces the same Durable Object ID." "Use `newUniqueId()` only when you need a new, random instance and will store the mapping externally." — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Routing: "use Workers as the stateless entry point that routes requests to Durable Objects"; the Worker does authentication, validation and response formatting, the object holds the stateful logic. — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- RPC: "Projects with a compatibility date of 2024-04-03 or later should use RPC methods." Always `await` RPC calls. — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Isolation: "Each Durable Object is a single-threaded, globally-unique instance with its own persistent storage." Input gates block new events during synchronous execution; output gates hold responses until pending writes persist; non-storage I/O such as `fetch()` still allows interleaving. — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Creating a stub does not instantiate the object: "Simply creating the Durable Object Stub does not send a request to the Durable Object, and therefore the Durable Object is not yet instantiated." — [Durable Object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- Parent/child pattern (the closest the docs come to a "directory"): "create separate child Durable Objects for each entity"; "The parent coordinates and tracks children, while children handle their own state independently." The example is a parent that lists matches without waking each child. — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Number of objects is not capped: "You can create and run as many separate Durable Objects as you want within a given Durable Object namespace." Free accounts may have 100 DO classes (Paid: 500). An individual object has "a soft limit of 1,000 requests per second." — [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/) (page date 2026-11-13)
- Cloudflare's SaaS data-isolation page (page date 2026-04-24) lists: D1 "Create isolated D1 databases per customer for complete data separation" (or row-level isolation in a shared database); KV for "per-tenant settings, feature flags, and session data at the edge for low-latency reads"; Durable Objects as "Stateful objects with strongly consistent storage and coordination". It does not describe a tenant-lookup pattern. — [SaaS data isolation](https://developers.cloudflare.com/use-cases/saas/data-isolation)
- KV is eventually consistent: "Changes may take up to 60 seconds or more to be visible in other global network locations." "Negative lookups indicating that the key does not exist are also cached." "KV is optimized for high-read applications." — [How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/) (page date 2026-04-21)
- Free-plan quotas of the three directory candidates — [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) (page date 2026-12-08):
  - KV: 100,000 keys read/day, 1,000 keys written/day, 1,000 deleted/day, 1,000 list requests/day, 1 GB stored, 1,000 namespaces.
  - D1: 5 million rows read/day, 100,000 rows written/day, 5 GB total, 10 databases.
  - Durable Objects: 100,000 requests/day, 13,000 GB-s/day, 5 million rows read/day, 100,000 rows written/day, 5 GB total.

### Inferences
- Target shape: `Worker (auth + routing) → Directory lookup → env.FAMILY.getByName(tenantId)`. Tenant ids should be random, unguessable strings generated at family creation, never taken from user input, because anyone who can make the Worker call `getByName(x)` reaches tenant x's data. Isolation between objects is enforced by the platform; isolation between tenants is only as good as the Worker's routing code.
- Telegram: one bot, one webhook. The Worker reads `message.chat.id` from the update, looks it up in the directory (`chat_id → tenantId`), and forwards to that family's object. A chat with no mapping gets the "send your invite code" flow. Web: invite token → directory lookup → tenant id stored in the session cookie, so later requests skip the directory.
- Directory options on the free plan:
  - Directory DO (one extra SQLite class, e.g. `getByName("directory")`): strongly consistent, so an invite redeemed now works on the next request; costs one extra DO request per lookup that is not cached. It is a "global object", which the docs warn about, but only as a bottleneck at scale; at tens of questions per day per family it is far from the 1,000 req/s soft limit. Keep only lookups in it, never tenant content.
  - D1: also strongly consistent for a single database, separate 5M rows-read quota, queryable from the dashboard for admin work. Slightly more setup (a second binding and schema).
  - KV: cheapest reads, but a freshly written invite or chat mapping can be invisible for 60 seconds or more elsewhere, and "key not found" is cached too. That is the exact failure a join flow hits (redeem invite, then immediately send a message). The 1,000 writes/day cap is not a problem at this size.
- Recommendation for 2 to 30 families: a directory DO or D1. KV only as a read cache in front of one of them, if at all.

### Gaps
- No Cloudflare page found that documents a Telegram-webhook-to-DO routing pattern or a "tenant directory" pattern by name; the routing design above is inference from the generic Worker-routes-to-DO guidance.
- No Cloudflare blog post specifically about per-tenant DO architectures on the free plan was located. The [2025-04-07 changelog](https://developers.cloudflare.com/changelog/post/2025-04-07-durable-objects-free-tier/) announces DOs on the Free plan (SQLite-backed only) and [the D1 control-plane post](https://blog.cloudflare.com/d1-control-plane/) describes one SQLite DO per database with "one per user, application, preview environment, or tenant"; neither was fetched in full.

## 2. Workers Free plan limits as currently documented

### Takeaway
For 2 to 30 families nothing in the Workers or Durable Objects quotas is close to binding, with one exception that is not a Durable Objects limit at all: the Workers AI allocation of 10,000 neurons/day is per account and is shared by every family (section 3). The 10 ms CPU limit applies to the Worker's own invocation; Durable Objects have a separate 30-second CPU allowance per request.

### Cited Findings
Workers — [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (page date 2026-12-17):
- Requests: 100,000 per day.
- CPU time: 10 ms per HTTP request; 10 ms per Cron Trigger.
- Memory: 128 MB per isolate.
- Subrequests: 50 per invocation; 1,000 to internal services.
- Simultaneous outgoing connections: 6 per request.
- Environment variables: 64 per Worker, 5 KB each. Worker size: 64 MiB uncompressed. Startup time: 1 second. Workers per account: 100.
- Cron Triggers: 5 per account.
- Static assets: 20,000 files per Worker version; 25 MiB per file; 100 `_headers` rules; 2,100 `_redirects` (2,000 static, 100 dynamic).
- "Requests to static assets are free and unlimited." — [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) (page date 2026-12-08)

Durable Objects — [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) (page date 2026-12-11):
- Free plan: "Only Durable Objects with SQLite storage backend are available."
- Requests: "100,000 / day". Duration: "13,000 GB-s / day". SQLite rows read: "5 million / day". Rows written: "100,000 / day". SQL stored data: "5 GB (total)".
- Alarm invocations count as requests. "Each `setAlarm()` is billed as one row written." Deletes count as rows written. Key-value methods are billed as rows read/written. Every index update counts as an additional row written ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
- Each RPC session is one billed request.
- Duration is billed for the full 128 MB allocated, including when objects share an isolate. Idle objects eligible for hibernation are not billed for duration, even before the runtime actually hibernates them.
- WebSockets: a connection counts as a request; incoming messages are billed 20:1.

Durable Objects — [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/) (page date 2026-11-13):
- Number of objects: unlimited. Classes per account: 100 on Free.
- Storage per account: 5 GB on Free ("Accounts on the Workers Free plan are limited to 5 GB total Durable Objects storage"). 1 GB = 1,000,000,000 bytes.
- Storage per object: the table says "10 GB" without distinguishing plans; the FAQ on the same page says the cap is "(10 GB on Workers Paid, or 1 GB on the Free plan)". The page contradicts itself. At the cap, writes fail with "database or disk is full: SQLITE_FULL"; reads and DELETE still work.
- CPU per request: 30 seconds by default, configurable up to 5 minutes of active CPU time.
- Alarm handlers: "maximum wall time of 15 minutes."
- Key + value size 8 MB combined; max row/string/BLOB 8 MB; max SQL statement 100 KB; 100 columns per table; 100 bound parameters per query.

Cron — [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) (page date 2026-12-16):
- `* * * * *` ("At every minute") is a documented example. "Cron Triggers execute on UTC time." Changes may take up to 15 minutes to propagate.

Workers Logs — [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) (page date 2026-12-16):
- Free: daily ingestion cap of 0.5 GB (500 MB) per account; maximum retention 7 days. Max single log 256 KB (larger logs are truncated).

Workers AI rate limits — [Workers AI limits](https://developers.cloudflare.com/workers-ai/platform/limits/) (page date 2026-12-11):
- Text Generation: 300 requests/minute for models that do not require Workers Paid. Text Embeddings: 3,000 requests/minute (1,500 for bge-large-en-v1.5). Usage from local `wrangler dev` counts too.
- Some models now require the Workers Paid plan (error 5035, "Model requires Workers Paid plan") — [Workers AI errors](https://developers.cloudflare.com/workers-ai/platform/errors/); see also the [2026-07-28 changelog entry](https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/) (title only, not fetched).

### Inferences
- Load estimate for 30 families at 30 questions/day each: 900 questions/day. Even at 10 Worker requests and 10 DO requests per question that is 9,000 of each per day, under 10% of the 100,000 quotas. A per-minute cron adds 1,440 Worker invocations/day.
- Duration: 13,000 GB-s at 128 MB is about 101,500 object-seconds per day, roughly 28 hours of one object being active. An object that waits on a slow LLM `fetch()` is active for the whole wait. 900 questions at 10 seconds each is 9,000 seconds, about 1,150 GB-s, 9% of the quota. Holding an object awake for long periods (non-hibernating WebSockets, timers) is what would burn this quota.
- Storage: a few documents plus chat history per family is megabytes; 30 families will not approach 5 GB total, nor 1 GB per object (take the lower, FAQ figure as the safe one).
- Rows written: chat messages, reminders, sessions and each `setAlarm()` count; with indexes each insert is several rows. Even 20 rows per question gives 18,000/day against 100,000. Bulk document ingestion (many chunk rows with indexes or FTS) is the one place to watch.
- The Worker's 10 ms CPU limit is the tightest per-request number for the entry Worker. Awaiting a DO or `fetch()` is not CPU time, so heavy parsing (document chunking, large JSON) belongs in the DO, which has 30 s.
- Subrequests: 50 external per invocation on Free is enough for one Telegram reply plus a few LLM calls, but a cron handler that calls Telegram once per family in one invocation approaches it at 30 families; another reason for each family object to send its own reminders from its own alarm.

### Gaps
- Per-object storage cap on Free: 1 GB (FAQ) versus 10 GB (table) on the same page; unresolved by the docs.
- Not stated on the pages fetched: whether the Workers "100,000 requests/day" and the Durable Objects "100,000 requests/day" are two independent counters (they are listed as separate product lines); whether a cron invocation counts against the Workers daily requests; whether Worker-to-DO calls count against the 50 or the 1,000 "internal services" subrequest limit.
- Workers Logs: the fetched page gives 0.5 GB/day and 7 days for Free. Older Cloudflare documentation expressed the free limit as events per day with shorter retention; I could not cross-check because the observability pricing page URL returned 404. Treat the 0.5 GB / 7 days figure as current-but-single-sourced.
- The 13,000 GB-s figure and whether duration is counted while an object awaits an external `fetch()` were not separately confirmed on the lifecycle page beyond "incurs charges only when it is actively running in-memory, or idle in-memory and non-hibernateable".

## 3. What happens when a free daily limit is exceeded (Workers, Durable Objects, Workers AI)

### Takeaway
Workers and Durable Objects have documented, simple behaviour: errors until 00:00 UTC. Workers AI documents the same reset, but an open GitHub issue and a run of community threads from autumn 2026 report that after an account goes over 10,000 neurons, requests keep failing well past 00:00 UTC (in one measured case until about 24 hours after the last usage), with no Cloudflare reply. Plan as if overshooting the neuron allocation can cost the whole next day.

### Cited Findings
Documented:
- Workers: once a Free account passes 100,000 requests, Cloudflare returns Error 1027. The counter resets at midnight UTC. Per route you choose fail open (Worker is bypassed, as if no Worker were configured) or fail closed (visitor gets a 1027 error page). — [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- Durable Objects: "If you exceed any one of the free tier limits, further operations on your Durable Objects may fail with an error." "Daily free limits reset at 00:00 UTC." — [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- Workers AI: "10,000 Neurons per day at no charge". "All limits reset daily at 00:00 UTC." "If you exceed any one of the above limits, further operations will fail with an error." Free accounts cannot buy more; beyond the allocation requires Workers Paid at $0.011 per 1,000 neurons. — [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) (page date 2026-12-14)
- Workers AI documented error for this condition: internal code 3036 "Account limited", HTTP 429, "You have used up your daily free allocation of 10,000 neurons." Also 3040 "Out of capacity", HTTP 429, "Capacity temporarily exceeded, please try again." Code 4006 does not appear on the errors page. — [Workers AI errors](https://developers.cloudflare.com/workers-ai/platform/errors/)
- Neuron cost examples — [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/):
  - `@cf/meta/llama-3.3-70b-instruct-fp8-fast`: 26,668 neurons per M input tokens; 204,805 per M output tokens.
  - `@cf/meta/llama-3.1-8b-instruct`: 25,608 per M input; 75,147 per M output.
  - `@cf/baai/bge-m3` (embeddings): 1,075 per M input tokens. `@cf/baai/bge-base-en-v1.5`: 6,058 per M input.

Community reports (not confirmed by Cloudflare):
- GitHub issue "Workers AI free allocation doesn't reset at 00:00 UTC as the pricing page says", opened 2026-10-09, still open on 2026-12-19, no Cloudflare staff comment. The reporter saw error 4006 with the text "you have used up your daily free allocation of 10,000 neurons". Account 1: about 13,034 neurons used on Oct 7 at 23:32–23:36 UTC; still 4006 at 00:53 UTC on Oct 8 with analytics showing no usage since 00:00; first success at 23:51 UTC on Oct 8, about 24 h 15 min after the last usage. Account 2: limit reached Oct 8, still 4006 at 00:01 UTC Oct 9. — [cloudflare-docs issue #34137](https://github.com/cloudflare/cloudflare-docs/issues/34137)
- Later comments on the same issue: Nov 20, 2026, batch hit the limit on Nov 19, retry about 12:04 UTC Nov 20 still 4006 while the dashboard showed zero usage; Dec 14, 2026, overshoot on Dec 13 followed by 4006 from 00:12 to 01:19 UTC with the dashboard showing "Neurons used today: 0/10k", and a different model failing too (account-wide). One commenter (Nov 6) got 4006 at about 6,807 neurons used that UTC day and about 8,401 the day before, and said a rolling window was not established as the explanation. — [cloudflare-docs issue #34137](https://github.com/cloudflare/cloudflare-docs/issues/34137)
- At least nine Cloudflare Community threads with the same symptom appear in search results (titles only; the forum returned HTTP 403 to fetches), e.g. [stuck on Error 4006 after 00:00 UTC reset](https://community.cloudflare.com/t/workers-ai-free-tier-stuck-on-error-4006-after-00-00-utc-reset/970336), [dashboard shows 0/10k neurons used](https://community.cloudflare.com/t/workers-ai-4006-after-00-00-utc-reset-dashboard-shows-0-10k-neurons-used/963818), [free daily limit stuck: 4006 errors while today's usage is 0 neurons](https://community.cloudflare.com/t/workers-ai-free-daily-limit-stuck-4006-errors-while-todays-usage-is-0-neurons/942709), [quota stuck after UTC reset](https://community.cloudflare.com/t/workers-ai-quota-stuck-after-utc-reset-dashboard-shows-0-10k-but-api-returns-429/958777). Search snippets mention failures "16+ hours after the reset".

### Inferences
- The reports are consistent with enforcement over a rolling 24-hour window (or carry-over of the overshoot) while the dashboard and pricing page use the calendar UTC day. That is a hypothesis: no Cloudflare statement confirms it, and one commenter's data does not fit it cleanly.
- Code handling: treat HTTP 429 from the AI binding with either code 3036 or 4006 (or the "daily free allocation" text) as "allocation exhausted", fall back to Gemini, and do not retry Workers AI for the rest of the period. Do not rely on a 00:00 UTC recovery.
- Capacity, with assumed sizes of 3,000 input and 300 output tokens per question: llama-3.3-70b costs about 80 + 61 = 141 neurons per answer, so roughly 70 answers per day for the whole account; llama-3.1-8b about 77 + 23 = 100 neurons, roughly 100 answers per day. At 30 families × tens of questions (hundreds per day) Workers AI alone cannot carry the load on the free allocation; it covers about 2 to 5 families at that usage. Embedding with bge-m3 is cheap (1M tokens ≈ 1,075 neurons).
- Because the allocation is account-wide, one heavy family can exhaust it for all. A per-tenant daily neuron budget tracked in each family object (or in the directory) is the control that keeps it fair; stopping slightly below 10,000 also avoids triggering the reported "stuck" state, which the reports associate with going over.

### Gaps
- No official explanation of error 4006 or of the reset mechanics; the documented code is 3036. Whether 4006 is the AI binding's/REST API's surface code for the same condition is not documented.
- Community thread contents could not be read (HTTP 403); only titles and search snippets are cited.
- Gemini API free-tier limits were outside this assignment and were not researched.
- Exact error surfaced to code when the Durable Objects free limits are exceeded (exception text/code) is not given; the docs only say operations "may fail with an error".

## 4. Scheduling reminders for many tenants: per-object alarms versus per-minute cron fan-out

### Takeaway
Cloudflare's guidance is explicit: use each object's own alarm for per-entity scheduled work, set it only when there is work, and do not wake every object on a short interval. With per-family objects the per-minute cron becomes unnecessary for reminders.

### Cited Findings
- Each DO has one alarm at a time; `setAlarm()` overrides the existing one. Execution is at-least-once; on a thrown exception the handler is retried with exponential backoff starting at 2 seconds, up to 6 retries. Only one `alarm()` runs at a time per object. — [Alarms API](https://developers.cloudflare.com/durable-objects/api/alarms/)
- Many events with one alarm: store events in storage; in `alarm()` process everything due, then `setAlarm()` for the next earliest event. — [Alarms API](https://developers.cloudflare.com/durable-objects/api/alarms/)
- Alarms versus cron: alarms are finer-grained; Cron Triggers have a per-account limit while a Worker can have unlimited objects, each with its own alarm; alarms are set programmatically from inside the object. — [Alarms API](https://developers.cloudflare.com/durable-objects/api/alarms/)
- "Only schedule alarms when there is work to do"; avoid "waking up every Durable Object on short intervals (seconds)" because each invocation incurs costs. Alarms do not repeat; the handler must call `setAlarm()` again. Alarms are recommended for "per-entity scheduled tasks." — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Costs: alarm invocations count as DO requests; each `setAlarm()` is one row written. — [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- Alarm handler wall time limit: 15 minutes. — [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- Free plan: 5 Cron Triggers per account; 10 ms CPU per Cron Trigger invocation. — [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- If retries can run out, catch exceptions in `alarm()` and schedule a new alarm before returning. — [Alarms API](https://developers.cloudflare.com/durable-objects/api/alarms/)

### Inferences
- Cost of a per-minute fan-out: N objects × 1,440 minutes. N = 30 gives 43,200 DO requests/day (43% of the 100,000 quota) plus 1,440 Worker invocations, before any real traffic; N = 70 would exhaust the quota by itself. Each wake also runs the constructor and at least one query. Duration is small if each wake finishes in tens of milliseconds (30 × 1,440 × 0.05 s × 0.128 GB ≈ 276 GB-s/day), but the request count is the binding number.
- Cost of per-object alarms: one DO request per reminder that fires plus one row written per `setAlarm()`. A family with 5 reminders a day costs about 5 requests and a handful of row writes. This scales with reminders, not with minutes × families.
- Recommended shape: each family object keeps a `reminders` table and sets its single alarm to `MIN(due_at)`; `alarm()` sends everything due, then re-arms. The object sends its own Telegram messages. Keep at most one low-frequency cron (hourly or daily) as a safety net or for account-level housekeeping, and have it touch only the directory, not every family. Wrap `alarm()` in try/catch and re-arm on failure, since retries stop after 6.

### Gaps
- No documented precision guarantee for alarm firing time was found on the pages fetched (the docs describe at-least-once execution, not latency).

## 5. Migrating the existing single object into per-tenant objects

### Takeaway
No wrangler migration is needed to go from one instance to many instances of the same class: instances are created on first use by name. There is no documented way to rename an existing instance, so the cheapest path is to keep the existing `"family"` object as the first tenant and record that name in the directory. A wrangler change is only needed if a new class (for example a directory class) is added.

### Cited Findings
- The migrations reference now describes two flows: the legacy tag-based `migrations` array and a newer declarative `exports` configuration. "Both flows are supported, but a Worker can only use one at a time." A config with DO entries in both is rejected. — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- Legacy example: `[[migrations]] tag = "v1" new_sqlite_classes = [ "ChatRoom" ]`. `exports` example: `[exports.ChatRoom] type = "durable-object" storage = "sqlite"` plus the usual binding; "Cloudflare provisions a namespace for the class the first time you deploy." — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- Existing `migrations` projects do not have to move; they "can move to `exports` without any data migration", but the move is one-way: "Once a Worker has been deployed with `exports`, subsequent deploys cannot return to the legacy `migrations` array." "Rollbacks cannot cross a lifecycle change." — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- Lifecycle operations are at class (namespace) level: rename "moves stored data from one class to another within the same Worker"; "Deleting a class removes its namespace and all of its stored data permanently — this is not a soft delete." The page does not describe renaming or re-keying an individual object. — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- "Storage type is immutable once a namespace exists." Free plan: only SQLite-backed classes. — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- Schema changes inside an object: "Use `blockConcurrencyWhile()` in the constructor to run migrations and initialize state before any requests are processed." "`PRAGMA user_version` is not supported by Durable Objects SQLite storage"; instead "track schema versions manually using a `_sql_schema_migrations` table." — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- `sql.exec()` accepts multiple statements but cannot run `BEGIN TRANSACTION`/`SAVEPOINT`; use `transactionSync()` (synchronous callback, rolled back on throw). — [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- Point-in-time recovery: an object's SQLite database can be restored to any point "in the past 30 days" via bookmarks (`getBookmarkForTime()`, `onNextSessionRestoreBookmark()`); not available in local development. — [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)

### Inferences
- Path A (recommended): keep the instance named `"family"` as tenant 1. The directory stores `tenantId → doName`, with the first row pointing at `"family"`; new families get random names. No data moves, no downtime, nothing in wrangler changes for the family class.
- Path B (only if a uniform naming scheme matters): add an RPC `exportAll()` on the old object and `importAll()` on a new one, copy table by table, verify counts, then `deleteAll()` on the old one. At a few documents per family this is small, but it is extra code with no functional benefit.
- Each family object runs the same versioned schema migration in its constructor. Because every object migrates itself on its next wake, a schema change rolls out lazily, family by family; migration steps must be idempotent and ordered by a version row in a migrations table.
- Things that live in the single object today and must move out or be re-scoped: the session table (sessions must now carry or imply a tenant id, or stay per-object with the tenant id in the cookie), the Telegram chat-id mapping (goes to the directory), and any global settings.
- Adding a directory class under the legacy flow means appending a new migration entry with its own tag listing the new class under `new_sqlite_classes`. Staying on legacy `migrations` is the low-risk choice for now, since the move to `exports` cannot be undone.
- Before deploying the refactor, note the time: the 30-day point-in-time recovery gives a per-object rollback for the existing family's data if a schema migration goes wrong.

### Gaps
- The fetched migrations page did not show the legacy syntax for adding a second class (new tag rule) or the `renamed_classes` / `deleted_classes` keys; the statement that a new tag is needed comes from prior knowledge of the legacy reference and was not re-verified in this session.
- Required wrangler version for `exports` is not stated on the page.

## 6. Abuse controls available for free

### Takeaway
Three free controls are documented and usable without a custom domain: the Workers rate limiting binding (approximate, per location), Turnstile (free, unlimited challenges), and quotas enforced inside the per-tenant object (exact). Whether zone WAF and rate limiting rules can be applied to a `workers.dev` hostname was not confirmed.

### Cited Findings
- Rate limiting binding: configured under `ratelimits` in wrangler with `name`, `namespace_id` (string holding a positive integer unique in the account) and `simple.limit` / `simple.period`; the period must be 10 or 60 seconds; requires Wrangler 4.36.0 or later. `limit({ key })` returns `{ success }`; an optional `delta` weights a request. — [Rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) (page date 2026-11-12)
- "Rate limits are approximate and apply separately in each Cloudflare location." Counts are eventually consistent and not combined worldwide. For a strict global limit the docs recommend implementing the limiter with Durable Objects. — [Rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- Key choice: use stable identifiers such as API keys, routes, or user and tenant IDs; the docs advise against IP addresses or locations because many users share them. — [Rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- Turnstile Free: no cost, up to 20 widgets per account, 10 hostnames per widget, "Unlimited challenges (traffic or verification requests)". — [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/) (page date 2026-12-01)
- Exceeding the Workers daily request quota returns Error 1027 for the whole account until midnight UTC, so request floods are an availability risk for every family. — [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- Requests to static assets are free and unlimited, so only API and webhook routes consume the quota. — [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

### Inferences
- Layering for a hobby deployment:
  1. In the Worker, before any DO or AI call: reject requests without a valid session or invite token; verify Telegram's webhook secret header (Telegram's `secret_token` feature; a Telegram API fact, not researched here) so that forged updates never reach an object.
  2. Rate limiting binding keyed on tenant id (and on invite token or client for the unauthenticated join endpoint) to absorb bursts cheaply. The 10/60-second window makes it a burst guard, not a daily quota.
  3. Exact per-tenant daily quotas inside the family object: counters for questions per day, neurons or tokens spent per day, documents and bytes stored, reminders. The object is single-threaded with transactional storage, so these counters are exact, which the binding is not.
  4. Turnstile on the web join/invite-redemption form only, to stop scripted guessing of invite codes. It does not apply to the Telegram path.
- The biggest abuse cost is the shared 10,000-neuron allocation, not Worker requests; the per-tenant neuron budget in (3) is the control that matters most.
- Invite tokens should be long random strings, single-use or capped in number of redemptions, and revocable from the directory.

### Gaps
- The rate limiting binding page does not state plan availability or price; I found no statement that it is excluded from Free, but also none confirming it.
- WAF custom rules and zone rate limiting rules on `*.workers.dev`: no official statement found either way. The rules are zone-level, and a `workers.dev` subdomain is not a zone in the account, which suggests a custom domain on a Cloudflare zone is required; unconfirmed. A legacy page cited in search results says the Free plan allows one rate limiting rule per zone ([old rate limiting](https://developers.cloudflare.com/waf/reference/legacy/old-rate-limiting)), not fetched or verified.
- Whether Turnstile's `siteverify` call must be made server-side is not stated on the plans page (it is the normal integration, and it would count as one external subrequest).

## 7. Data deletion for one tenant, and what remains in logs

### Takeaway
Deleting a family is one atomic call, `deleteAll()`, on that family's object, plus removing its rows from the directory. What survives outside the object is whatever was logged: Workers Logs keeps invocation metadata, including request URLs and headers, for up to 7 days on Free, so tenant content and tokens must never be put in URLs or `console.log`.

### Cited Findings
- `deleteAll()` on a SQLite-backed object "removes the entire contents of a Durable Object's private SQLite database, including both SQL data and key-value data", and is atomic ("all or nothing"). — [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- Alarms: with a compatibility date of 2026-02-24 or later, `deleteAll()` also deletes any active alarm; with earlier dates it does not, so call `deleteAlarm()` first or enable the `delete_all_deletes_alarm` compatibility flag. — [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/); same guidance in [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- "To fully clear a Durable Object's storage, call `deleteAll()`." "Simply deleting individual keys or dropping tables is not sufficient". — [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- Stored data is billed (counted) until removed; deletes count as rows written. — [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- Point-in-time recovery can restore an object's database to a point in the past 30 days. — [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- Deleting a class (not an instance) permanently removes all objects' data: "There is no Trash for Durable Object namespaces deleted through `exports`." — [Durable Objects migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- Workers Logs: for fetch invocations, logs include the request URL, method, headers, selected `cf` properties, path, query parameters and response status; not request/response bodies or response headers. Sensitive header values (cookie, auth-related), some ID-like URL segments and some query values are redacted heuristically; client IPs in headers such as `cf-connecting-ip` may remain. Maximum retention 7 days. — [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
- Controls: `invocation_logs = false` turns off per-invocation logs; `head_sampling_rate` (0 to 1) logs a fraction; `redact_query_string = true` redacts query string values; `logs.persist = false` stops storing logs in Cloudflare; logs are only written when `observability.enabled = true`. — [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)

### Inferences
- Deletion procedure for one family: (1) the family object calls `deleteAlarm()` (harmless if already covered by the compatibility date) and `deleteAll()`; (2) the directory removes the tenant row, its invite tokens and its Telegram chat-id mappings; (3) any KV cache entries for the tenant are deleted; (4) after `deleteAll()` the object must not write anything again (for example a constructor that recreates tables on the next wake would repopulate storage, so the code path that handled the deletion should not touch the object afterwards, and the directory entry must be gone so no request routes to it).
- Residual copies after deletion: Workers Logs entries for up to 7 days (URLs, redacted headers, anything passed to `console.log`); possibly the object's point-in-time-recovery history for up to 30 days; and data already sent to third parties (Google Gemini requests, Telegram chat history), which Cloudflare deletion does not touch.
- Practical hygiene: keep invite tokens and tenant ids out of URL paths and query strings (use headers or POST bodies), never log document text or questions, and consider `redact_query_string = true` or `invocation_logs = false`.

### Gaps
- Whether `deleteAll()` also removes the 30-day point-in-time-recovery history is not stated on the pages fetched.
- Whether a user can delete Workers Logs entries before the retention period ends is not addressed on the Workers Logs page.
- The docs fetched do not state that an object with empty storage "ceases to exist"; the lifecycle page only says inactive is the initial state of all objects. Workers AI's own request logging/retention was not researched.
