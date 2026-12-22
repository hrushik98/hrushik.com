## 1. TL;DR

Sharding splits one logical dataset across many machines so that no single machine has to hold all the data or serve all the traffic.
It is the scaling move you make when one database node, even a big one with read replicas, cannot keep up with writes or cannot hold the data.

It is also the move that makes almost everything else harder.
Queries that cross shards get slow, transactions that cross shards get complicated, and changing the shard layout later is a project.

The three ways to decide which shard owns a row:

- Range partitioning: contiguous key ranges per shard. Great for range scans, prone to hot spots on sequential keys.
- Hash partitioning: hash the key, map the hash to a shard. Even spread, no efficient range scans.
- Directory partitioning: a lookup table maps each key or tenant to a shard. Maximum flexibility, one more critical service to run.

Rules of thumb:

- Pick the shard key from your most important access pattern, so the common query touches one shard.
- Use many logical partitions mapped onto fewer physical nodes, so resharding means moving partitions, not rehashing rows.
- Co-locate data that is read or written together under the same shard key.
- Plan for hot keys from day one, because skew is what actually breaks sharded systems.
- Do not shard until vertical scaling, read replicas, caching, and archiving have run out.

Checklist:

- The shard key appears in the WHERE clause of your hottest queries.
- You can name your largest tenant or key and estimate its share of traffic.
- You have a written plan for adding capacity without downtime.
- You know which queries become scatter-gather and how slow they are allowed to be.

## 2. Partitioning vs sharding

People use the words loosely, so here is the split I use.

Partitioning means dividing a table into pieces by some rule.
Those pieces can live on the same server.
Postgres declarative partitioning, for example, splits one table into child tables by range, list, or hash, all inside one database.
That helps with index size, vacuum, and dropping old data, but it does not add hardware.

Sharding means the partitions live on different servers.
Each shard is a separate database with its own CPU, memory, disk, and failure domain.
Something in front of them, a routing layer in your application, a proxy, or the database itself, has to know which shard holds which key.

```mermaid
flowchart TD
    APP["Application"] --> R{"Router: which shard?"}
    R -->|"keys A to H"| S1[("Shard 1")]
    R -->|"keys I to P"| S2[("Shard 2")]
    R -->|"keys Q to Z"| S3[("Shard 3")]
```

Everything in this post is about the box in the middle.
How the router decides, how it changes its mind when you add shards, and what happens when a request needs more than one shard.

## 3. Range partitioning

Each shard owns a contiguous range of the key space.
User IDs 1 to 1,000,000 on shard 1, 1,000,001 to 2,000,000 on shard 2, and so on.
Or timestamps by month, or names alphabetically.

What it is good at:

- Range scans are cheap. "All orders for this customer between these dates" touches one shard or a few adjacent ones.
- Splitting is natural. When a range gets too big, cut it in half and move one half.
- It is easy to reason about. You can look at a key and know where it lives.

What goes wrong:

- Sequential keys create a moving hot spot. If the key is a timestamp or an auto-increment ID, every new write lands in the last range, and one shard takes all the insert traffic while the others idle.
- Uneven data. Real key distributions are lumpy. Names starting with S are far more common than names starting with X.

Systems that do range partitioning well split ranges automatically when they grow or get hot, and they rebalance by moving ranges between nodes.
If you do range partitioning by hand, you are signing up to do that splitting yourself.

The fix for the sequential-key hot spot is to not use a sequential key as the leading part of the shard key.
Prefix it with something that spreads, like a tenant ID, or use a random or hashed ID instead of an increasing one.

## 4. Hash partitioning

Hash the key and use the hash to pick a shard.
A good hash spreads keys evenly regardless of how lumpy the original keys are.

The naive version is `shard = hash(key) % N`.
It distributes well and it has one fatal flaw: change N and almost every key moves.
Going from 4 shards to 5 relocates roughly 80 percent of the data, because a key stays put only if its hash gives the same remainder mod 4 and mod 5.

Two standard fixes:

- Consistent hashing. Place shards on a ring of hash values, place each key on the same ring, and assign each key to the next shard clockwise. Adding a shard only steals keys from its neighbor. Each physical node usually takes many points on the ring, often called virtual nodes, so load spreads evenly and a new node takes a little from everyone.
- Fixed logical partitions. Hash into a large, fixed number of partitions, say 1,024, and keep a small map from partition to physical node. The hash function never changes. Adding a node means reassigning some partitions in the map and copying their data.

```mermaid
flowchart TD
    K["Row key"] --> H["hash of key"]
    H --> P["mod 1024 gives partition"]
    P --> M[("Partition map")]
    M --> N1["Node A: partitions 0 to 511"]
    M --> N2["Node B: partitions 512 to 1023"]
```

The point of this diagram is the two-step lookup.
The key-to-partition step is fixed forever, and only the partition-to-node map changes when you add hardware.
That is the single most useful decision in shard design, and it is how many distributed databases work under the hood.

What hash partitioning gives up:

- Range scans. Consecutive keys are scattered across every shard, so "all orders in March" becomes a query against all shards.
- Locality you did not plan for. Two rows that are always read together only end up on the same shard if they share the part of the key that gets hashed.

The usual answer is a compound key.
Hash on the part that defines locality, like `tenant_id` or `user_id`, and sort within the shard by the rest, like `created_at`.
Now "this user's orders in March" is a single-shard range scan, while load still spreads across users.

## 5. Directory partitioning

Keep an explicit lookup table: this tenant lives on shard 7, that tenant lives on shard 3.
The router consults the directory for every request, usually through a cache.

Why you would want it:

- Any placement you like. Move one big customer to dedicated hardware. Put EU tenants on EU shards. Pack small tenants densely.
- Moving data is a directory update after the copy, not a change to a hash function.
- It handles skew directly. You place the heavy keys by hand instead of hoping a hash spreads them.

What it costs:

- The directory is now on the critical path of every request. It must be highly available, consistent, and fast, which usually means caching it in every router and handling stale cache entries.
- It is one more system to build and operate.

Multi-tenant SaaS products often end up here.
Tenants vary in size by orders of magnitude, and a directory is the only scheme that lets you treat the biggest ones differently.

| | Range | Hash | Directory |
|---|---|---|---|
| Even load by default | no | yes | depends on placement |
| Range scans on the key | efficient | scatter-gather | efficient within a tenant |
| Hot spot risk | sequential keys | single hot keys | single hot keys |
| Resharding | split and move ranges | move logical partitions | copy and update directory |
| Extra infrastructure | range metadata | partition map | directory service |
| Typical fit | time series, ordered scans | user or entity data | multi-tenant SaaS |

## 6. Hot keys: the real failure mode

Even distribution of keys is not even distribution of load.
Hashing spreads keys, but one key can still carry more traffic than a whole shard can handle.

The classic example is a celebrity account.
Every follower reads that account's posts, so the shard that holds it runs hot while the rest of the cluster is quiet.
The same happens with a viral product, a global counter, or a single huge tenant.

The fixes depend on whether the heat is reads or writes.

For hot reads:

- Cache the hot key in front of the database, close to the reader.
- Replicate the hot shard and spread reads across replicas.
- Detect hot keys automatically and promote them to a dedicated cache tier.

For hot writes:

- Salt the key. Write to `counter:42:0` through `counter:42:15`, picking a suffix at random, and sum all 16 on read. Writes spread across 16 locations, reads pay the fan-in.
- Buffer and batch. Aggregate increments in memory or in a queue and flush periodically.
- Give the heavy tenant its own shard, which is where a directory scheme pays off.

```mermaid
flowchart TD
    W["Writes for hot key 42"] --> S{"Pick random salt 0 to 15"}
    S --> A["counter:42:3"]
    S --> B["counter:42:9"]
    A --> R["Read: sum all 16 subkeys"]
    B --> R
```

Salting turns one hot row into many warm rows spread across shards.
The price is on the read side: every read now gathers 16 pieces, so use it only for keys where writes dominate.

Measure skew before it hurts.
Track the top keys by request rate per shard, and alert when one shard's load diverges from the median.

## 7. Resharding without downtime

Sooner or later you need more shards.
The data has to move while the application keeps reading and writing it.

The standard sequence, for moving one partition from an old node to a new one:

1. Start copying a snapshot of the partition to the new node.
2. Capture every change made after the snapshot started, from the write-ahead log, change data capture, or double writes.
3. Apply the captured changes to the new node until it is nearly caught up.
4. Briefly pause writes to that partition, apply the last changes, and flip the routing entry.
5. Keep the old copy around until you trust the new one, then delete it.

```mermaid
sequenceDiagram
    participant R as Router
    participant O as Old node
    participant N as New node
    O->>N: bulk copy snapshot
    O->>N: stream changes since snapshot
    R->>O: pause writes for partition
    O->>N: apply final changes
    R->>N: route partition to new node
    R->>O: resume, old copy is read-only
```

The pause in the middle is the only moment the partition is unavailable for writes, and with logical partitions it covers a small slice of data, so it can be short.
The hard engineering is in step two: capturing every change without gaps or duplicates.

Things that make resharding painful:

- Hash mod N. Every key moves. Avoid it from the start.
- Too few logical partitions. If you start with 8 partitions on 8 nodes, you can never use more than 8 nodes without re-partitioning. Start with far more partitions than nodes.
- Partitions that are too big to copy in reasonable time. Keep partition size bounded.
- Application code that knows the shard layout. Keep the routing logic in one place.

## 8. Cross-shard queries

Any query that does not include the shard key has to ask every shard.
This is called scatter-gather.

The router sends the query to all shards in parallel, waits for all of them, and merges the results.
Latency is set by the slowest shard, not the average one.
With 100 shards, a 1-in-100 slow response on any single shard means roughly two in three scatter-gather queries hit at least one slow shard.

Common cases and what to do about them:

- Lookups by a non-key attribute, like finding a user by email when the shard key is user ID. Maintain a global secondary index: a separate table, itself sharded by email, that maps email to user ID.
- Aggregations across all data, like total revenue. Do them asynchronously in an analytics store fed by change data capture, not in the serving database.
- Sorted lists across shards, like a global leaderboard. Each shard returns its top K, and the router merges. That works for top K, and gets expensive for deep pagination.
- Joins across shards. Avoid them in the request path. Denormalize, or co-locate the joined tables under the same shard key.

Local vs global secondary indexes is a real trade-off.
A local index lives on each shard and covers only that shard's rows, so writes are cheap and index lookups scatter.
A global index is partitioned by the indexed value, so lookups hit one place and every write now updates two shards, usually asynchronously, which means the index can lag.

## 9. Cross-shard transactions

Within one shard, you have the database's normal transactions.
Across shards, you need coordination.

Your options, from best to worst:

- Design it away. Choose the shard key so that things updated together live together. An order and its line items share a shard because they share the customer ID.
- Use a database that does distributed transactions for you. Some distributed SQL databases run two-phase commit internally on top of consensus-replicated shards. You pay in latency, but correctness is the database's problem.
- Use a saga. Break the operation into local transactions with compensating actions, and accept that intermediate states are visible.
- Hand-roll two-phase commit across independent databases. Possible, and a source of stuck in-doubt transactions when the coordinator dies at the wrong moment.

Moving money between two users on different shards is the textbook example.
If you can, model it as an append-only ledger of transfer records that each shard applies idempotently, rather than as a transaction that locks both balances at once.

## 10. When not to shard

Sharding is a one-way door for your application's complexity.
Every engineer who touches the data model will have to think about shard keys forever.
Exhaust the cheaper options first.

- Scale up. A single modern server holds a lot of memory and fast disk. Many companies with large products run on one primary database.
- Add read replicas. If the load is mostly reads, replicas solve it without changing the data model.
- Cache. A cache in front of the database often removes the majority of read load.
- Partition within one node. Table partitioning helps with index size and lets you drop old data cheaply.
- Archive cold data. If most of the table is old rows nobody reads, move them out.
- Split by service. Moving an unrelated domain into its own database is easier than sharding one domain.
- Use a managed distributed database. If you need horizontal scale, letting a database handle partitioning, rebalancing, and distributed transactions can be cheaper than building it.

A rough sanity check: if your write rate and data size both fit on one big node with headroom for a year or two of growth, you are not ready to shard.

## 11. Decision guide

Each question in this chain rules out one cheaper option before it lets you pick a partitioning scheme.

```mermaid
flowchart TD
    Q1{"Single node out of headroom?"}
    Q1 -->|"no"| A["Do not shard yet"]
    Q1 -->|"yes"| Q2{"Mostly reads?"}
    Q2 -->|"no"| Q3{"Multi-tenant, uneven sizes?"}
    Q2 -->|"yes"| B["Replicas and caching"]
    Q3 -->|"yes"| C["Directory by tenant"]
    Q3 -->|"no"| Q4{"Need ordered range scans?"}
    Q4 -->|"no"| E["Hash into logical partitions"]
    Q4 -->|"yes"| D["Range, non-sequential prefix"]
```

Walk it top to bottom and stop at the first leaf that matches.
Most teams should stop at one of the first two leaves for longer than they expect.

If you do shard, this is what I would do:

- Choose the shard key from the top three queries by volume, and make sure each one includes it.
- Hash into a fixed, large number of logical partitions, and keep a partition-to-node map.
- Put a directory layer on top for tenants that are too big to share.
- Keep routing in one library or proxy, never scattered through application code.
- Build resharding tooling before you need it, and rehearse it on staging.
- Track per-shard and per-key load, and alert on skew.
- Accept scatter-gather only for queries that can be slow, and move analytics out of the serving path.

Shard on the access pattern you will still have in three years, and keep the layer that maps data to machines small enough to change.
