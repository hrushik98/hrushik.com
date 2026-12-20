## 1. TL;DR

Replication keeps copies of the same data on several machines.
You do it for availability (survive a node dying), read scaling (spread queries over copies), latency (put data near users), and durability (more than one disk holds every write).

There are three basic models, distinguished by who accepts writes:

- Single-leader: one node takes all writes and streams changes to followers. Simple, no write conflicts, and the default for most relational databases.
- Multi-leader: several nodes accept writes and replicate to each other. Useful across data centers and for offline clients, at the cost of write conflicts you must resolve.
- Leaderless: clients write to several replicas directly and read from several, using quorums. Highly available and tolerant of node failures, with weaker guarantees unless you work for them.

The other big axis is timing:

- Synchronous: the write is acknowledged only after replicas have it. No acknowledged data loss on failover, but slower writes and exposure to slow replicas.
- Asynchronous: the leader acknowledges immediately and replicas catch up. Fast, but followers lag, and a failover can lose recent writes.

Default picks:

- One region, normal OLTP: single-leader, with at least one synchronous or quorum-acknowledged replica, and async read replicas.
- Multi-region with strong consistency: a consensus-replicated database that commits on a majority.
- Multi-region with local writes and tolerance for conflicts: multi-leader, with conflicts avoided by giving each record a home region.
- Very high write availability, key-value access, eventual consistency acceptable: leaderless with tuned quorums.

Checklist:

- Know whether each replica is sync or async, and what you lose on failover.
- Decide which reads may hit a lagging replica, and route the rest to the leader.
- Automate failover, but fence the old leader so two leaders never accept writes.
- Monitor replication lag as a first-class metric with alerts.

## 2. What actually gets replicated

A leader has to describe its changes to followers somehow.
There are a few common ways, and they decide what can go wrong.

- Statement-based: send the SQL statements themselves. Compact, but anything non-deterministic, such as now(), random(), or auto-increment under concurrency, can produce different results on each replica. Mostly avoided today.
- Physical log shipping: send the write-ahead log, the low-level record of which bytes changed in which pages. Exact and efficient, but ties replicas to the same database version and storage format, which complicates upgrades.
- Logical (row-based) replication: send row-level changes, such as "row with key 42 now has these values". Decoupled from storage format, so replicas can run different versions, and the same stream can feed other systems such as search indexes or caches.

Most modern systems use physical or logical replication, and logical change streams have become a common integration point for change data capture.

## 3. Single-leader replication

One node is the leader.
All writes go to it.
It applies each write locally, then sends the change to every follower, which applies changes in the same order.
Reads can go to the leader or to any follower.

The appeal is simplicity: one node decides the order of writes, so there are no write conflicts.
The limits are that write throughput is capped by one node, and the leader is a single point of failure until failover kicks in.

### Synchronous and asynchronous

The key question is when the leader tells the client "done".
Compare the two acknowledgment points in this sequence.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant S as Sync follower
    participant A as Async follower
    C->>L: write x = 5
    L->>S: replicate x = 5
    S-->>L: ack
    L-->>C: committed
    L->>A: replicate x = 5, later
    Note over A: may lag by ms to minutes
```

- Fully synchronous to all followers: no follower is ever behind, but every write waits for the slowest replica, and one dead follower blocks all writes. Rarely used as is.
- Fully asynchronous: writes are as fast as the leader alone. If the leader dies, anything not yet shipped is lost, even though the client was told it committed.
- Semi-synchronous: wait for one (or some number of) followers, replicate to the rest asynchronously. Every committed write is on at least two nodes, and a slow async follower cannot block writes. This is a common production setup.
- Quorum commit: wait for a majority of replicas. This is how consensus-based systems built on Raft or Paxos work. The leader is still single, but a write is committed only when a majority has it, and a new leader is always elected from that majority.

### A back-of-the-envelope example

Say the leader and a sync follower are in the same region with about 1 ms round trip, and an async follower is in another region 80 ms away.
These are illustrative round numbers.

- Each commit pays about 1 ms extra for the sync follower. That is usually fine.
- Making the cross-region follower synchronous would add about 80 ms to every write, which is why cross-region replicas are usually async or part of a carefully placed quorum.
- If the async follower is 2 seconds behind and the region with the leader is lost, up to 2 seconds of acknowledged writes are gone.

That last number is the real trade-off: your recovery point objective is roughly your async replication lag at the moment of failure.

## 4. Replication lag and the anomalies it causes

Asynchronous followers lag behind the leader.
Usually by milliseconds, sometimes by seconds or minutes under heavy load, long transactions, or network trouble.
Reads from a lagging follower return old data, and users notice in specific, predictable ways.

### Read-your-writes

A user updates their profile, the page reloads, and the old value appears.
The write went to the leader, and the read went to a follower that had not caught up.

```mermaid
sequenceDiagram
    participant U as User
    participant L as Leader
    participant F as Follower
    U->>L: set name to Ana
    L-->>U: ok
    U->>F: get profile
    F-->>U: name is Anna, stale
    L->>F: replicate name Ana, late
```

Fixes:

- Read anything the user might have just modified from the leader, for example their own profile for a short window after an edit.
- Track the log position of the user's last write, and only read from a follower that has applied at least that position. Many databases expose a log sequence number for this.
- Return the new value from the write response and render it directly.

### Monotonic reads

A user refreshes twice and sees a comment appear, then disappear.
The first read hit an up-to-date follower and the second hit a lagging one.
Time appears to move backwards.
The fix is to pin each user's reads to one replica, for example by hashing the user ID, so they never jump to a more stale copy.

### Consistent prefix reads

A reader sees an answer before the question it responds to, because the two writes were on different partitions that replicated at different speeds.
The fix is to make causally related writes go through the same partition or ordering, or to track causal dependencies explicitly.

None of these anomalies exist if every read goes to the leader.
The engineering is in deciding which reads can safely be stale and routing accordingly.

## 5. Failover

When a leader dies, something has to promote a follower.
That is the most dangerous moment in single-leader replication.

The steps look simple.
Look at where each one can go wrong.

```mermaid
flowchart TD
    D["Detect leader failure"] --> E["Elect new leader"]
    E --> F["Fence the old leader"]
    F --> R["Repoint clients"]
    D -.-> D1["Timeout too short: flapping"]
    E -.-> E1["Async lag: lost writes"]
    F -.-> F1["No fencing: split brain"]
```

- Detection: there is no perfect failure detector. A timeout that is too long means minutes of downtime. A timeout that is too short means failovers during a brief network blip or a long garbage collection pause, which can be worse than waiting.
- Election: choose the most up-to-date replica to minimize lost writes. With quorum commit, the rules of the consensus protocol guarantee the new leader has every committed write. With async replication, there is no such guarantee, and any writes only the old leader had are discarded.
- Fencing: the old leader may not be dead, just unreachable. If it comes back and keeps accepting writes, you have two leaders and diverging data, which is split brain. Prevent it with leases that expire, epoch or term numbers that storage rejects if stale, or forcibly cutting off the old node.
- Repointing: clients, proxies, and connection pools must discover the new leader, through DNS, a proxy layer, or a service discovery system, and drop connections to the old one.

Lost writes are not just lost.
If the old leader assigned IDs that the new leader reuses, other systems such as caches or downstream services may now hold references that point to the wrong rows.
Async failover needs a plan for that, or a design that avoids it, such as IDs that do not depend on the leader's counter.

Practical rules:

- Use a battle-tested failover manager backed by a consensus store, rather than hand-written scripts.
- Prefer quorum commit or at least one synchronous replica so the elected leader is guaranteed to have committed data.
- Rehearse failover regularly in production-like conditions. An untested failover path is a theory.

## 6. Multi-leader replication

In multi-leader replication, more than one node accepts writes, and each leader replicates its changes to the others asynchronously.

Where it makes sense:

- Multiple data centers, each with a local leader, so writes are fast for local users and each region survives the loss of others.
- Offline-capable clients, where each device is effectively a leader that syncs later.
- Collaborative editing, where every participant edits a local copy.

The price is write conflicts.
Two leaders can accept conflicting writes to the same record at the same time, and neither knows until replication delivers the other's change.

```mermaid
sequenceDiagram
    participant A as User in US
    participant L1 as US leader
    participant L2 as EU leader
    participant B as User in EU
    A->>L1: title = Draft A
    B->>L2: title = Draft B
    L1->>L2: replicate Draft A
    L2->>L1: replicate Draft B
    Note over L1,L2: conflict, which title wins?
```

Ways to handle conflicts, from most to least recommended:

- Avoid them: route all writes for a given record to one home leader, for example by assigning each user or tenant a home region. Conflicts then only occur during a region failover.
- Merge deterministically with data types designed for it. Counters, sets, and collaborative text can use CRDTs, conflict-free replicated data types that merge concurrent updates without losing either.
- Keep both versions and let the application or the user resolve them later.
- Last write wins: keep the value with the highest timestamp. Simple, and it silently discards data. Clock skew between leaders makes "last" unreliable too.

Multi-leader also complicates constraints.
A uniqueness check, such as two users claiming the same username, can pass on both leaders and then conflict.
Anything that needs a global invariant usually needs a single leader or consensus for that piece of data.

## 7. Leaderless replication

Leaderless systems, in the style of the Dynamo design, drop the leader entirely.
A client, or a coordinator node acting for it, sends each write to all N replicas of a key and treats it as successful once W of them acknowledge.
Reads go to R replicas, and the client takes the newest version among the responses.

The rule that makes it work: if W + R > N, every read quorum overlaps every write quorum in at least one node, so at least one replica in any read has the latest acknowledged write.

Look at a write and a later read with N = 3, W = 2, R = 2.
The overlap node is what guarantees the read sees the write.

```mermaid
flowchart TD
    W["Write v2, needs 2 acks"] --> N1["Replica 1: v2"]
    W --> N2["Replica 2: v2"]
    W -.->|"missed"| N3["Replica 3: still v1"]
    R["Read, needs 2 replies"] --> N2
    R --> N3
    N2 --> V["Newest wins: v2"]
    N3 --> V
```

Quorum configurations, as simple arithmetic:

| N | W | R | Tolerates for writes | Tolerates for reads | Notes |
|---|---|---|---|---|---|
| 3 | 2 | 2 | 1 node down | 1 node down | balanced default |
| 3 | 3 | 1 | 0 down | 2 down | fast reads, fragile writes |
| 3 | 1 | 3 | 2 down | 0 down | fast writes, fragile reads |
| 5 | 3 | 3 | 2 down | 2 down | more nodes, more tolerance |

### Keeping replicas in sync

Replicas that missed writes have to catch up somehow.

- Read repair: when a read sees a stale replica, the client or coordinator writes the newer value back to it.
- Anti-entropy: a background process compares replicas, often using Merkle trees so only differing ranges are exchanged, and copies missing data.
- Hinted handoff: when a replica is down, another node accepts the write on its behalf and hands it over when the replica returns.

### The caveats

Quorums give you less than they appear to.

- Sloppy quorums, where any reachable nodes accept writes during a partition, keep writes available but break the W + R > N overlap guarantee until hints are handed off.
- Concurrent writes to the same key need a way to detect concurrency, such as version vectors, and a way to resolve it, which is the same problem multi-leader systems have.
- Last write wins based on timestamps is common and can silently drop concurrent writes.
- Even with strict quorums, a read concurrent with a write can return either value, and two sequential reads can disagree unless extra steps are taken. Quorums alone do not make a system linearizable.

Leaderless replication shines for high write availability and simple key-value access patterns where the application can tolerate or reconcile conflicts.

## 8. Choosing a model

The models trade consistency, availability, latency, and operational complexity in different ways.

| | Single-leader async | Single-leader quorum | Multi-leader | Leaderless |
|---|---|---|---|---|
| Write conflicts | none | none | yes, must resolve | yes, must resolve |
| Write latency | leader only | leader plus majority | local leader | W replicas |
| Data loss on failover | recent async writes | none committed | depends on resolution | none for W acked |
| Stale reads | from followers | from followers | across regions | if R overlaps badly |
| Failover | promote a follower | automatic election | other leaders keep going | no failover needed |
| Complexity | low | medium | high | medium to high |
| Typical fit | most apps, one region | strongly consistent systems | multi-region local writes | high-availability key-value |

A decision path I find useful:

- Writes only need to happen in one region: single-leader, with quorum or semi-synchronous commit.
- Writes in several regions and strong consistency required: a consensus-based database that commits on a majority.
- Writes in several regions, eventual consistency acceptable, and each record has a natural home region: multi-leader with home routing.
- Writes in several regions with no natural home: leaderless replication or CRDT-based merging, with conflict handling designed in from the start.

What I would do:

- For almost every application in one region: a single-leader relational database with one synchronous or semi-synchronous replica in another zone, async read replicas for read scaling, and a managed or well-tested failover tool.
- Route reads explicitly: the user's own recent data from the leader or a caught-up replica, everything else from followers.
- Alert on replication lag before it reaches the staleness your product can tolerate.
- Go multi-region only when latency or regional resilience requires it, and then prefer a consensus-based database or a home-region design over free-for-all multi-leader writes.
- Use leaderless stores for data that is naturally key-value, high-volume, and tolerant of reconciliation, such as session data, activity events, or carts with merge logic.

Do and do not:

| Do | Do not |
|---|---|
| Know what each failover loses | Assume async replicas are backups of every commit |
| Fence the old leader | Let a recovered leader accept writes |
| Route read-your-writes reads carefully | Send all reads to replicas blindly |
| Give records a home leader | Let any region write any record freely |
| Rehearse failover | Discover the runbook during an outage |

Replication is easy to turn on and hard to reason about, so pick the simplest model that meets your availability and latency needs, and be explicit about the staleness and data loss it allows.
