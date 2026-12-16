## 1. TL;DR

A cache is a copy of data that is faster to read than the original.
Every caching problem comes from that word "copy": the moment the original changes, the copy is wrong until something fixes it.

The patterns differ in who loads the copy and who updates it:

- Cache-aside: the application reads the cache, and on a miss reads the database and fills the cache. Writes go to the database and then delete the cache entry.
- Read-through: same as cache-aside, but the cache library loads from the database for you.
- Write-through: writes go to the cache and the database together, so the cache is always populated with fresh data.
- Write-back (write-behind): writes go to the cache and are flushed to the database later. Fastest writes, real risk of data loss.

Default picks:

- Most read-heavy services: cache-aside with a TTL, and delete the key after every successful database write.
- Data that is read right after it is written: write-through, or cache-aside with a re-fill after the write.
- Counters, metrics, and other writes you can afford to lose a little of: write-back.

The failure modes that actually hurt:

- Stale data from races between readers and writers.
- Stampedes when a hot key expires and thousands of requests hit the database at once.
- Avalanches when many keys expire at the same moment.
- Penetration when requests for keys that do not exist bypass the cache every time.

Checklist:

- Every cached value has a TTL, even if you also invalidate explicitly.
- Writers delete keys after committing, not before.
- Misses on hot keys are coalesced so only one request loads from the database.
- TTLs have random jitter.
- You have written down how stale each kind of data is allowed to be.

## 2. Why cache, and where

A cache trades freshness and complexity for speed and load reduction.
It is worth it when reads vastly outnumber writes, the same data is read repeatedly, and the source is slow or expensive.

Caches stack in layers between a user and the source of truth.
From the outside in: browser, CDN edge, in-process cache, distributed cache, and the database's own buffer cache.
The closer a layer is to the user, the faster it answers and the harder it is to invalidate.

- Browser and CDN caches are controlled with HTTP headers such as Cache-Control and ETag. You cannot delete from a user's browser, so TTLs are your only lever there.
- In-process caches live in each application instance. They are the fastest possible read, but every instance holds its own copy, so invalidation means telling every instance.
- Distributed caches such as Redis or Memcached are shared by all instances. One copy per key makes invalidation tractable, at the cost of a network hop.
- The database has its own buffer cache, which you mostly do not manage directly.

This post focuses on the application and distributed layers, where your code decides what gets cached and when it is invalidated.

### How much a cache buys you

The math is simple and worth doing before you add one.
Say your service serves 50,000 reads per second and the database comfortably handles 5,000.
These are illustrative round numbers.

- You need at least a 90 percent hit ratio just to survive.
- At 95 percent, the database sees 2,500 reads per second, half its comfortable capacity.
- At 99 percent, it sees 500.

The flip side: the database is now sized for the hit ratio, not for the traffic.
If the cache is flushed, restarted, or partitioned, the database gets ten times its comfortable load instantly.
A cache that the system cannot survive losing is no longer an optimization.
It is a critical dependency, and needs to be operated like one.

## 3. Read patterns

### Cache-aside

The application owns all the logic.
This sequence is the canonical read path and the canonical write path.

```mermaid
sequenceDiagram
    participant A as App
    participant C as Cache
    participant D as Database
    A->>C: GET user:42
    C-->>A: miss
    A->>D: SELECT user 42
    D-->>A: row
    A->>C: SET user:42 with TTL
    Note over A,D: later, on a write
    A->>D: UPDATE user 42
    A->>C: DEL user:42
```

Why it is the default:

- The cache only holds data that was actually requested.
- A cache outage degrades to slower reads, not errors, as long as the database can take the load.
- The cache does not need to know anything about the database.

Why it is not free:

- The first read of every key is a miss.
- There is a window between the database write and the cache delete where readers see old data.
- Races between concurrent readers and writers can put stale data back in the cache. More on that below.

### Read-through

Read-through moves the loading logic into the cache layer.
The application asks the cache, and on a miss the cache calls a loader function you registered.
The behavior is the same as cache-aside, but the logic lives in one place instead of at every call site, and the library can coalesce concurrent misses for you.

### Refresh-ahead

For hot keys with predictable access, refresh the value in the background before it expires.
Readers never see a miss for those keys.
The cost is loading data that may not be read again, so restrict this to a known hot set.

## 4. Write patterns

The write pattern decides when the cache and the database agree.

This diagram contrasts the two main write paths.
Look at which store the write is acknowledged from.

```mermaid
flowchart TD
    W["Write request"] --> Q{"Pattern?"}
    Q -->|"write-through"| T1["Write database"]
    T1 --> T2["Write cache"]
    T2 --> T3["Ack after both"]
    Q -->|"write-back"| B1["Write cache"]
    B1 --> B2["Ack immediately"]
    B2 --> B3["Flush to DB later"]
```

### Write-through

Every write updates both the database and the cache before acknowledging.
Reads right after a write hit a warm, fresh cache.
Writes pay both latencies, and the cache fills with data that may never be read.
If the cache update fails after the database commit, you are back to needing a TTL or a retry to fix the inconsistency.

### Write-back

Writes land in the cache and are acknowledged immediately.
A background process flushes them to the database, often batching many updates to the same key into one.
This absorbs write bursts and is very fast.
The cost is durability: if the cache node dies before flushing, those writes are gone.
Use it for data where a small loss is acceptable, such as view counters, rate limiter state, or analytics aggregates, or back the cache with its own durable log.

### Write-around

Writes go only to the database, and the cache is filled lazily on the next read.
This is cache-aside's write half by another name.
It avoids filling the cache with write-once data that nobody reads.

| Pattern | Write latency | Read after write | Durability risk | Cache pollution |
|---|---|---|---|---|
| Cache-aside with delete | DB only | miss, then fresh | none | low |
| Write-through | DB plus cache | hit, fresh | none | can be high |
| Write-back | cache only | hit, fresh | data loss on crash | can be high |
| Write-around | DB only | miss, then fresh | none | lowest |

## 5. Invalidation, and why it is hard

There are two ways a cached value stops being wrong: it expires, or someone removes it.
Real systems use both.

### TTLs are the safety net

A TTL bounds how long a wrong value can live.
Even if every other mechanism fails, the cache heals itself within one TTL.
Always set one.
Choose it from the business tolerance for staleness, not from a number that felt reasonable: a product price might tolerate seconds, a user's display name minutes, a country list days.

### Delete, do not update

When data changes, delete the cache key rather than writing the new value into it.
Two writers updating the database in order A then B can update the cache in order B then A, leaving A's older value in the cache indefinitely.
A delete has no ordering problem: whichever runs last, the key is gone, and the next reader loads the current value.

Also order the steps correctly: commit to the database first, then delete the key.
If you delete first, a reader can miss, load the old value from the database before your commit, and put it back.

### The race that delete-after-write still has

Even with the right order, there is a classic race between a slow reader and a writer.
Follow the numbered steps.

```mermaid
sequenceDiagram
    participant R as Reader
    participant C as Cache
    participant D as DB
    participant W as Writer
    R->>C: 1. GET key, miss
    R->>D: 2. read old value
    W->>D: 3. write new value
    W->>C: 4. DEL key
    R->>C: 5. SET key to old value
    Note over R,C: stale until TTL expires
```

The reader loaded the old value before the write, but stored it after the delete.
The window is small, but at high traffic small windows get hit.

Ways to close it:

- Short TTLs, which bound the damage. This is often enough.
- Leases: on a miss, the cache hands out a token. A delete invalidates outstanding tokens, and a SET with an invalidated token is rejected. The stale write in step 5 simply fails.
- Versioned values: store a version or update timestamp with each value, and only overwrite if the new version is higher. Many caches support conditional sets, or you can use a short script.
- Delayed second delete: delete again a short time after the write, longer than a typical read takes. Crude but effective.

### Invalidation from the change stream

Deleting keys in application code works until a second service, a migration script, or an admin tool writes to the same table and forgets.
A more robust approach is to drive invalidation from the database's change log.
A consumer reads committed changes from the replication log and deletes the matching cache keys.
Every write path is covered, including ones you did not write, and invalidation is ordered by commit.
The cost is another moving part and some delay between commit and invalidation.

### Versioned keys

Instead of deleting, change the key.
Store a version number per entity or per namespace, and include it in the cache key: `user:42:v17`.
A write bumps the version, so readers immediately look up a new key and the old one simply ages out.
This is especially useful for invalidating whole groups at once, such as every cached page of a product listing.

## 6. Stampedes, avalanches, and penetration

These are the load problems that make caches cause outages instead of preventing them.

### Stampede

A hot key expires.
Thousands of requests miss at the same moment, all query the database for the same row, and all write the same value back.
If the query is expensive, the database falls over, and the cache never gets refilled because every request times out.

Look at how coalescing turns many concurrent misses into one load.

```mermaid
flowchart TD
    R["Many requests miss"] --> L{"Load already in flight?"}
    L -->|"no"| O["Become the loader"]
    L -->|"yes"| WT["Wait for that result"]
    O --> DB[("Query database once")]
    DB --> F["Fill cache"]
    F --> ALL["Answer all waiters"]
    WT --> ALL
```

The fixes, usually combined:

- Request coalescing: within a process, only one request per key loads from the database and the others wait for its result. Many languages have a ready-made primitive for this, often called singleflight.
- Distributed lock: across processes, the first miss takes a short lock in the cache, and others either wait briefly or serve stale data.
- Stale-while-revalidate: keep the expired value around and serve it while one request refreshes it in the background. Users get a slightly stale answer instead of an error.
- Early probabilistic refresh: as a key approaches expiry, each reader has a small and growing chance to refresh it early. The refresh spreads out instead of everyone hitting the deadline together.

### Avalanche

Many keys expire at once, typically because they were all loaded at the same time with the same TTL, such as after a deploy or a cache restart.
The fix is jitter: add a random amount, say up to 10 or 20 percent of the TTL, so expirations spread out.
After a cache restart, warm the hottest keys before routing full traffic, or ramp traffic up gradually.

### Penetration

Requests for keys that do not exist always miss, because there is nothing to cache.
An attacker or a buggy client requesting random IDs sends every request straight to the database.
Fixes:

- Negative caching: cache "not found" with a short TTL.
- A Bloom filter of existing IDs in front of the cache, so lookups for IDs that cannot exist are rejected without touching the database.
- Input validation and rate limits on lookups by arbitrary ID.

### A worked example

Say a product page key is read 2,000 times per second, and the underlying query takes 200 ms of database time.
These are illustrative numbers.

- Without coalescing, the key expires and roughly 2,000 x 0.2 = 400 requests arrive before the first load finishes, each running the same 200 ms query.
- With in-process coalescing across 20 app instances, at most 20 loads run, one per instance.
- With a distributed lock or stale-while-revalidate, one load runs and everyone else is served immediately.

## 7. Keeping caches consistent enough

A cache is a replica of your database with no replication protocol.
It will be inconsistent sometimes.
The design question is how inconsistent, for how long, and who notices.

Write the staleness budget down per data type:

- Must be fresh: balances, inventory at checkout, permissions. Do not cache, or cache with invalidation plus a short TTL plus a check against the source at the point of decision.
- Seconds are fine: product details, profiles, feed items. Cache-aside with delete-on-write and a TTL of minutes.
- Minutes or hours are fine: reference data, configuration, rendered pages. Long TTLs, versioned keys for deploys.

Read-your-own-writes is the anomaly users notice most.
A user edits their profile, the page reloads, and the old name shows.
Fixes include writing through on the user's own updates, bypassing the cache for that user for a few seconds after a write, or returning the new value from the write response and rendering that.

Multi-region caches multiply the problem.
Each region has its own cache, so a write in one region must invalidate keys in every region.
Broadcast invalidations through a reliable channel driven by the database change stream, and keep TTLs as the backstop for any message that is lost.

In-process caches multiply it again.
Every instance holds its own copy, so a delete must reach all of them.
Use short TTLs, a pub/sub invalidation channel, or only cache data in-process that is effectively immutable.

## 8. Eviction and sizing

When the cache is full, something has to go.

- LRU (least recently used) is the common default and works well for most access patterns.
- LFU (least frequently used) protects a stable hot set from being flushed by one-off scans.
- TTL-based eviction removes expired keys first.

Size the cache from the working set, not the dataset.
If 5 percent of your products get 90 percent of the views, cache that 5 percent with headroom, and measure the hit ratio as you grow or shrink it.
Watch eviction rate: a cache that evicts constantly is too small, and its hit ratio will drop exactly when traffic spikes.

Also watch for large values.
One 5 MB cached object is slow to serialize, slow to transfer, and can block a single-threaded cache server for every other client.

## 9. Decision guide

Pick the write pattern from how much loss and staleness you can tolerate, then layer the same protections on top of whichever you choose.

```mermaid
flowchart TD
    Q1{"Can you lose recent writes?"}
    Q1 -->|"yes"| WB["Write-back"]
    Q1 -->|"no"| Q2{"Read right after write?"}
    Q2 -->|"yes"| WT["Write-through"]
    Q2 -->|"no"| CA["Cache-aside plus delete"]
    CA --> T["Add TTL with jitter"]
    WT --> T
    T --> H["Coalesce hot misses"]
```

What I would do for a typical read-heavy service:

- Cache-aside with a distributed cache, TTLs set from a written staleness budget, and jitter.
- Delete keys after the database commit, never before, and never write new values into the cache from the write path unless you need read-after-write.
- Coalesce misses per key in every instance, and use stale-while-revalidate for the hottest keys.
- Negative-cache not-found results with a short TTL.
- Move invalidation to the database change stream once more than one service writes to the same data.
- Load test with the cache empty, so you know what happens on a cold start.

Do and do not:

| Do | Do not |
|---|---|
| Always set a TTL | Rely only on explicit invalidation |
| Delete after commit | Update cache values from writers |
| Coalesce concurrent misses | Let every miss query the database |
| Jitter expirations | Give a whole batch the same TTL |
| Cache not-found briefly | Let missing keys bypass the cache forever |
| Know your staleness budget | Cache balances or permissions casually |

Caching is easy to add and hard to get right, and almost every bug comes from forgetting that the cache is a copy that will eventually be wrong.
