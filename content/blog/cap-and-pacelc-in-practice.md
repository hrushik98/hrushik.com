## 1. TL;DR

CAP says one narrow thing: when the network splits your replicas apart, each replica that keeps answering has to choose between answering with possibly stale data and refusing to answer.
You cannot have both perfectly consistent reads and every node answering during a partition.

That is the whole theorem.
It is not a menu where you pick two letters out of three.

PACELC adds the part CAP leaves out.
If there is a Partition, choose Availability or Consistency.
Else, when the network is healthy, choose Latency or Consistency.
The "else" half is the one you live with every day, because partitions are rare and latency is constant.

How I use these ideas in practice:

- Partitions are not optional. Networks drop packets, switches fail, GC pauses look like dead nodes. Every distributed database has a behavior during partitions, whether it documents it or not.
- "CA" is not a real category for a replicated system. It just means you have not decided what happens during a partition.
- The daily trade-off is latency vs consistency, which is set by how many replicas must acknowledge a write or a read before you answer.
- Most real databases let you tune this per query or per table, so the right question is "which operations need which guarantee", not "is this database CP or AP".

Checklist:

- For each important operation, write down whether a stale read or a refused request is worse.
- Know what your database does on failover: can acknowledged writes be lost?
- Know what your read path returns by default: leader, any replica, or a quorum.
- Price the cross-region round trip before you ask for strong consistency across regions.

## 2. What CAP actually says

The theorem uses three precise definitions, and the precision is where most confusion comes from.

Consistency in CAP means linearizability.
Every read returns the most recent completed write, as if there were a single copy of the data and every operation happened at one instant.
This is much stronger than the C in ACID, which is about preserving application invariants.

Availability means every request received by a non-failing node gets a non-error response.
Not "the service is up most of the time", but every node that is alive answers every request, eventually.

Partition tolerance means the system keeps operating even if the network drops arbitrary messages between nodes.

The proof is short.
Put two replicas on opposite sides of a network split.
A client writes a new value to replica A.
Another client reads from replica B.
B cannot hear about the write because the network is down.
It can answer with the old value, which breaks consistency, or refuse to answer, which breaks availability.

```mermaid
sequenceDiagram
    participant C1 as Client 1
    participant A as Replica A
    participant B as Replica B
    participant C2 as Client 2
    C1->>A: write x = 2
    A-->>C1: ok
    A--xB: replicate x = 2 (dropped)
    C2->>B: read x
    B-->>C2: x = 1 (stale) or error
```

Read the last line as the whole theorem.
Replica B has exactly two options, and both give something up.
No algorithm gets around this, because B simply does not have the information.

## 3. Why partitions are not optional

The "pick two" framing suggests you could choose consistency and availability and give up partition tolerance.
For a system with more than one node, that choice is not available.

A partition is not just a cut cable.
From inside a node, these all look the same:

- A network link drops packets or a switch reboots.
- A peer node is in a long garbage collection pause.
- A peer is overloaded and replies after your timeout.
- A cloud zone has a networking incident.
- A misconfigured firewall rule blocks one port.

A node cannot tell "the other side is dead" from "the other side is slow" from "the path to the other side is broken".
It only knows that a message did not arrive in time.
So every replicated system must decide what to do when that happens, and that decision is the C vs A choice.

A system described as "CA" usually means one of two things.
Either it is a single node, which is not partitioned because there is nothing to partition from.
Or it is a replicated system that has not stated what happens during a partition, which in practice means it will do something surprising.

Brewer himself later wrote that the "two out of three" framing is misleading, for exactly this reason.

## 4. What C vs A looks like in a real system

During a partition, a consistent-first (CP) system keeps the side with a majority working and makes the minority side stop.

- Writes and linearizable reads on the minority side fail or hang until the partition heals.
- The majority side elects a leader if it lost one and continues.
- No acknowledged write is lost, and no client sees stale data.

An availability-first (AP) system lets every side keep going.

- Both sides accept writes and serve reads.
- Clients on different sides can see different values.
- When the partition heals, the system has to merge divergent histories, with last-writer-wins timestamps, version vectors, or data types designed to merge.

```mermaid
flowchart TD
    P["Network partition"] --> Q{"Node in the majority?"}
    Q -->|"yes"| M["Keep serving"]
    Q -->|"no"| Z{"System favors?"}
    Z -->|"consistency"| E["Refuse or hang"]
    Z -->|"availability"| S["Serve, maybe stale"]
    S --> R["Reconcile after heal"]
```

The top question is the one consensus systems ask.
The lower branch is where the CP and AP philosophies actually differ: what a node in the minority does while it cannot reach the others.

Neither choice is free.
CP systems turn network trouble into errors and timeouts for some users.
AP systems turn network trouble into conflicting data that someone, usually your application, has to reconcile.

## 5. PACELC: the trade-off you pay every day

Partitions are rare.
Your database spends almost all of its life with a healthy network.
CAP says nothing about that time.

PACELC, proposed by Daniel Abadi, fills the gap:

- If Partitioned, choose between Availability and Consistency.
- Else, choose between Latency and Consistency.

The "else" half exists because replication takes time even when nothing is broken.
To make a write durable on several replicas before acknowledging it, you have to wait for the round trip to those replicas.
To guarantee a read sees the latest write, you have to read from the leader or from a quorum, and that costs round trips too.
Skip those waits and you answer faster, with weaker guarantees.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant F as Follower
    C->>L: write x = 2
    L->>F: replicate x = 2
    F-->>L: ack
    L-->>C: ok (consistent, slower)
    Note over C,F: async mode replies before the follower ack
```

The diagram shows the synchronous path.
In asynchronous mode, the leader replies right after its own write, and the follower ack happens in the background.
That cuts latency by a round trip and opens a window where a failover can lose the write or a follower read can return the old value.

Back-of-the-envelope, to make it concrete.
Say a round trip between replicas in the same zone takes under a millisecond, and a round trip between two distant regions takes 70 milliseconds.
Synchronous replication inside a zone is nearly free.
Synchronous replication across those two regions adds at least 70 milliseconds to every write, and a strongly consistent read that must check with a remote quorum adds a similar amount.
That is the EL vs EC choice in one number.

## 6. Quorums: the dial in the middle

Many systems expose the trade-off as a dial: how many replicas must respond.

With N replicas, a write waits for W acknowledgments and a read waits for R responses.
If `R + W > N`, every read quorum overlaps every write quorum in at least one replica, so a read can find the latest acknowledged write.

```mermaid
flowchart TD
    N["N = 3 replicas"] --> W["Write waits for W = 2"]
    N --> R["Read waits for R = 2"]
    W --> O{"R + W greater than N?"}
    R --> O
    O -->|"yes"| Y["Quorums overlap, fresh reads"]
    O -->|"no"| X["Fast, may read stale"]
```

With N = 3, the common settings are W = 2 and R = 2 for overlap, or W = 1 and R = 1 for speed.

Quorum overlap is necessary for strong reads, but on its own it is not quite linearizability.
Sloppy quorums, concurrent writes, and partial write failures can still produce anomalies unless the system adds read repair, versioning, and careful handling of in-flight writes.
Treat quorum math as the mechanism, and check the database's documentation for what it actually guarantees.

## 7. Mapping real databases

Classifying a database as one PACELC category is a simplification, because most of them are configurable.
This table maps common architectures by their typical default behavior, which is what you get if you do not change anything.

| Architecture | Examples | Partition | Normal operation | Notes |
|---|---|---|---|---|
| Single leader, async replicas | Postgres or MySQL with async streaming replicas | writes need the leader | EL for replica reads | failover can lose recent acknowledged writes |
| Single leader, sync replicas | Postgres with synchronous replication | writes stall without a sync replica | EC | every commit pays a replica round trip |
| Consensus groups | etcd, ZooKeeper, Consul, CockroachDB, Spanner | PC: minority stops | EC for writes and linearizable reads | follower or snapshot reads trade freshness for latency |
| Leaderless, tunable | Cassandra, Riak, Dynamo-style stores | PA at low consistency levels | EL at low levels, EC-ish at quorum | consistency set per query |
| Managed key-value with read modes | DynamoDB | depends on mode | EL by default, EC for strongly consistent reads | strong reads cost more and are not available on every index |
| Replica-set document stores | MongoDB | minority primary steps down | depends on read and write concern | reading from secondaries is EL |

A few readings of this table that matter in practice.

Single-leader relational databases are often called "consistent", and they are, as long as you read from the leader and the leader does not fail.
With asynchronous replicas, reading from a replica is an EL choice, and a failover is a PA-style event that can drop the last few acknowledged writes.

Consensus-based systems are the clearest PC/EC examples.
They exist to give you linearizable operations, and they pay with a majority round trip per write and with unavailability on the minority side of a partition.
Many of them offer faster, possibly stale reads as an explicit opt-in.

Leaderless stores are the clearest PA/EL examples at their fast settings.
Turn the consistency level up to quorum on both reads and writes and they move toward EC, with more latency and less availability during partitions.

## 8. Choosing per operation, not per database

The most useful shift is to stop asking "is our database CP or AP" and start asking it per operation.

Some operations cannot tolerate staleness or divergence:

- Uniqueness constraints, like claiming a username.
- Money movement and inventory decrements.
- Leader election, locks, and configuration that many nodes act on.
- Anything where two conflicting writes would both be acted on before reconciliation.

Some operations tolerate staleness well:

- Timelines, feeds, view counts, and like counts.
- Product catalog reads, search results, and recommendations.
- Session data that can be rebuilt.
- Analytics and dashboards.

A common pattern is to use one strongly consistent store, often small, for the first list, and faster, weaker reads for the second.
Even within one database, you can often read the critical path from the leader and the rest from replicas.

### Read-your-writes and other middle grounds

Between linearizable and "anything goes" there are useful guarantees that cost less:

- Read-your-writes: a client always sees its own writes. Route a user's reads to the leader for a few seconds after they write, or track a write version and wait until a replica has caught up to it.
- Monotonic reads: a client never sees time go backwards. Pin a session to one replica.
- Bounded staleness: reads may be stale by at most some time or number of versions.

These fix most user-visible weirdness, like posting a comment and not seeing it on refresh, without paying for global linearizability.

## 9. Failure modes worth testing

The CAP behavior of your system shows up during incidents, so test it before an incident does.

- Kill the leader during a write burst and count lost acknowledged writes. With async replication the number is often not zero.
- Partition one replica from the others and check what clients connected to it see.
- Pause a node for longer than the election timeout, then resume it, and watch for a stale leader that still thinks it is in charge.
- Skew a node's clock and see whether last-writer-wins conflict resolution picks the wrong winner.
- Cut the link between two regions and check whether each region keeps serving, refuses, or diverges.

If the observed behavior does not match what you assumed, the assumption was wrong, not the test.

## 10. Decision guide

Follow this chain per operation, and notice that the first question is about conflicts, not about databases.

```mermaid
flowchart TD
    Q1{"Can two sides act on conflicting data?"}
    Q1 -->|"no, never"| A["Consensus store, PC and EC"]
    Q1 -->|"yes, can reconcile"| Q2{"Users across distant regions?"}
    Q2 -->|"no"| Q3{"Need read-your-writes?"}
    Q2 -->|"yes"| B["Local writes, PA and EL"]
    Q3 -->|"yes"| C["Leader reads after writes"]
    Q3 -->|"no"| D["Replica reads, EL"]
```

Start with the question of whether conflicting actions are acceptable.
If they are not, latency is the price, and you pay it.
If they are, you get to choose speed, and then the job becomes making staleness invisible to users.

What I would do:

- List the operations that need linearizability, and keep that list short.
- Put those on a consensus-backed store or on the leader of a synchronously replicated database.
- Serve everything else with the fastest reads you can, plus read-your-writes for the user who just wrote.
- Never claim "CA". Write down what each component does when the network splits.
- Measure the real cross-zone and cross-region round trip, and decide where to pay it.
- Run a partition test and a leader-kill test before trusting any of the above.

CAP tells you that a partition forces a choice, and PACELC tells you that the healthy network forces one too, every single request.
