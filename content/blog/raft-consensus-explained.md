## 1. TL;DR

Raft is a consensus algorithm: it lets a small group of servers agree on an ordered log of commands, even when some of them crash or the network misbehaves.
Feed that log into a deterministic state machine on every server, and you get a replicated service that behaves like one reliable machine.

It was designed to be understandable, and it is.
The whole algorithm decomposes into three pieces:

- Leader election: one server is the leader for a numbered term. Followers that stop hearing from the leader start an election, and a candidate needs votes from a majority to win.
- Log replication: clients send commands to the leader, the leader appends them to its log and replicates them to followers, and an entry is committed once a majority has stored it.
- Safety: a small set of rules, mostly about who is allowed to win an election, guarantees that a committed entry is never lost or changed.

The numbers to remember:

- A cluster of 2f + 1 servers tolerates f failures. Three servers survive one failure, five survive two.
- Every write costs at least one round trip from the leader to a majority.
- Only one leader can exist per term, and terms only go up.

Checklist when you run a Raft-based system:

- Use an odd number of voters, usually three or five, and spread them across failure domains.
- Keep election timeouts comfortably above your network round trip and your worst GC pause.
- Make sure reads that need to be linearizable actually go through a linearizable path.
- Change membership one server at a time, or with a mechanism designed for it.
- Watch disk fsync latency, because it sits on every commit.

## 2. The problem Raft solves

Replicating data is easy when nothing fails.
The hard part is agreeing on order when servers crash, restart, get partitioned, or run slowly.

Raft frames this as replicated state machines.
Every server holds a log of commands and a state machine, for example a key-value store.
If every server applies the same commands in the same order, every state machine ends up in the same state.
Consensus is the job of making the logs identical.

```mermaid
flowchart TD
    C["Client command"] --> L["Leader appends to log"]
    L --> R["Replicate to followers"]
    R --> M{"Stored on a majority?"}
    M -->|"yes"| K["Entry committed"]
    K --> A["Every server applies it in order"]
    M -->|"not yet"| R
```

This is the happy path of the whole algorithm in six boxes.
Everything else in Raft exists to keep this loop correct when the leader dies, when followers fall behind, or when two servers both think they should lead.

## 3. Terms and roles

Every server is in one of three roles at any moment: follower, candidate, or leader.

Time is divided into terms, numbered with increasing integers.
Each term starts with an election.
If a candidate wins, it leads for the rest of the term.
If the vote splits, the term ends with no leader and a new term starts.

Terms act as a logical clock.
Every message carries the sender's current term.
If a server sees a higher term than its own, it updates its term and steps down to follower immediately.
If it receives a message with a lower term, it rejects it.
That one rule is what neutralizes a stale leader that was partitioned away and comes back still believing it is in charge.

```mermaid
flowchart TD
    F["Follower"] -->|"election timeout"| C["Candidate"]
    C -->|"wins majority of votes"| L["Leader"]
    C -->|"timeout, split vote"| C
    C -->|"sees leader or higher term"| F
    L -->|"sees higher term"| F
```

Read this as the full lifecycle of a server.
Everyone starts as a follower, the only way to become leader is through a majority vote, and the only way out of leadership is discovering a higher term.

## 4. Leader election

The leader sends periodic heartbeats to every follower.
Each follower has an election timeout.
If the timeout passes without hearing from a valid leader, the follower assumes the leader is gone.

It then:

1. Increments its current term.
2. Becomes a candidate and votes for itself.
3. Sends a vote request to every other server.

A server grants its vote if all of these hold:

- The candidate's term is at least as high as its own.
- It has not already voted for someone else in this term. One vote per server per term.
- The candidate's log is at least as up to date as its own.

"Up to date" is compared by the last entry: the log whose last entry has the higher term wins, and if the terms are equal, the longer log wins.
This rule is the heart of Raft's safety, and section 7 explains why.

```mermaid
sequenceDiagram
    participant A as Server A
    participant B as Server B
    participant C as Server C
    Note over A: timeout, term 5, votes for self
    A->>B: RequestVote term 5, last log 4/17
    A->>C: RequestVote term 5, last log 4/17
    B-->>A: vote granted
    C-->>A: vote granted
    Note over A: majority, becomes leader of term 5
    A->>B: heartbeat term 5
    A->>C: heartbeat term 5
```

The "4/17" means the candidate's last log entry is from term 4 at index 17, which is what the voters compare against their own logs.
With two of three votes the candidate has a majority, and its first heartbeats announce it to everyone.

### Avoiding split votes

If two followers time out at the same moment, they both become candidates, split the votes, and nobody wins.
Raft avoids this with randomized election timeouts.
Each server picks its timeout from a range, for example 150 to 300 milliseconds, and picks a fresh random value each time.
One server almost always times out first and wins before the others start.

The timing requirement is simple: the time to broadcast a message must be much less than the election timeout, which must be much less than the typical time between server failures.
If the election timeout is close to the network round trip or to your longest GC pause, you get elections when nothing is wrong.

## 5. Log replication

Once elected, the leader handles all client writes.
For each command, it appends an entry to its own log, tagged with the current term and the next index.
Then it sends AppendEntries messages to every follower, in parallel.

Each AppendEntries message carries:

- The new entries.
- The index and term of the entry just before them, called prevLogIndex and prevLogTerm.
- The leader's commit index, so followers learn what is committed.

The consistency check is what keeps logs identical.
A follower accepts the new entries only if its own log has an entry at prevLogIndex with term prevLogTerm.
If not, it rejects the message.
The leader then steps back one entry, or skips back faster using hints from the follower, and retries until it finds the point where the two logs agree.
The follower deletes everything after that point and takes the leader's entries.

```mermaid
sequenceDiagram
    participant L as Leader
    participant F as Follower
    L->>F: Append idx 9, prev 8/term 3
    F-->>L: reject, no entry 8 in term 3
    L->>F: Append idx 8-9, prev 7/term 3
    F-->>L: ok, logs now match
    Note over F: drops conflicting tail, takes leader entries
```

This is how a follower that missed entries, or that has stale entries from an old leader, gets repaired.
The leader never changes its own log to match a follower: the leader's log is the source of truth, and followers converge to it.

The result is the Log Matching property: if two logs have an entry with the same index and term, the logs are identical up to that index.

## 6. When an entry is committed

An entry is committed when the leader knows it is stored on a majority of servers, and the leader then applies it to its state machine and answers the client.
Followers learn the commit index from later AppendEntries messages and apply entries up to it.

There is one subtle rule.
A leader only counts replicas to commit entries from its own current term.
Entries from earlier terms become committed indirectly, when an entry from the current term after them is committed.

Why the rule exists: an entry from an old term can be on a majority of servers and still be overwritten.
Picture a leader in term 2 that replicates an entry to a minority and crashes.
A new leader in term 3 is elected without that entry and writes different entries at the same index, then crashes too.
The term 2 leader comes back, wins term 4, and replicates its old entry to a majority.
If it treated that entry as committed by counting replicas, a later leader with the term 3 entries could still win an election and overwrite it, because its last log term is higher.
Requiring a current-term entry to be on the majority closes that gap, because once it is, no server without it can win.

In practice, a new leader appends a no-op entry at the start of its term.
That commits quickly and drags all earlier entries into the committed state with it.

## 7. Safety: why committed entries survive

Raft's correctness rests on a handful of properties:

| Property | What it guarantees |
|---|---|
| Election safety | at most one leader per term |
| Leader append-only | a leader never overwrites or deletes its own entries |
| Log matching | same index and term means identical prefixes |
| Leader completeness | a committed entry is in the log of every future leader |
| State machine safety | no two servers apply different commands at the same index |

Election safety comes from one vote per server per term plus the majority requirement: two candidates cannot both get a majority from the same set of voters.

Leader completeness is the clever one, and it comes from the voting rule.
A committed entry is on a majority of servers.
A new leader needs votes from a majority.
Any two majorities overlap in at least one server.
That overlapping server has the committed entry, and it refuses to vote for a candidate whose log is less up to date than its own.
So a candidate missing a committed entry cannot collect a majority.

Raft never needs to copy committed entries to a new leader after the election, because the election itself only picks servers that already have them.

## 8. Membership changes

Adding or removing servers is dangerous because, during the switch, different servers may believe in different configurations.
If the old configuration and the new one can each form a majority independently, two leaders can be elected in the same term.

Raft offers two approaches.

- Joint consensus. The cluster first moves to a combined configuration where every decision needs a majority of the old set and a majority of the new set. Once that combined configuration is committed, it moves to the new set alone. No moment exists where two independent majorities can form.
- Single-server changes. Add or remove one server at a time. Any majority of the old set and any majority of the new set must overlap when they differ by one server, so it is safe without the joint phase. Most implementations use this.

Practical details that matter:

- New servers join as non-voting learners first and catch up on the log before they get a vote. Otherwise a new empty server can slow down or stall commits.
- Removing the current leader is allowed, and it steps down once the configuration without it is committed.
- Going from three to five servers takes two separate changes.

## 9. Snapshots, reads, and other production concerns

### Log compaction

The log cannot grow forever.
Each server periodically snapshots its state machine and discards log entries up to the snapshot.
A follower that falls so far behind that the leader has already discarded the entries it needs gets the snapshot instead, through an InstallSnapshot message.

### Linearizable reads

A read served by the leader from its local state can be stale, if a newer leader exists on the other side of a partition and this one has not noticed yet.
Three common fixes:

- Write the read through the log. Correct and slow.
- Read index. The leader records its commit index, confirms it is still leader with a round of heartbeats to a majority, waits until it has applied up to that index, then answers.
- Leader leases. The leader assumes no other leader can exist until its lease expires, and serves reads locally. Fast, and correct only if clocks drift within the bounds you assumed.

Follower reads are possible too, with the follower asking the leader for the current commit index and waiting until it has applied that far.

### Disruptive servers

A server that is partitioned away keeps timing out and incrementing its term.
When it reconnects, its high term forces the healthy leader to step down, causing a needless election.
The pre-vote extension fixes this: a server first asks whether it could win before it increments its term, and others refuse if they have heard from a leader recently.

### Performance

Every write waits for a majority to fsync the entry.
So commit latency is roughly one network round trip to the nearest majority plus a disk flush.
Leaders batch and pipeline entries to keep throughput high.

Back-of-the-envelope, with round numbers: three servers in one region with a sub-millisecond round trip and a fast disk can commit in about a millisecond or two.
Spread those servers across distant regions with a 50 millisecond round trip, and every write takes at least 50 milliseconds.
Placement is a latency decision.

## 10. What is built on Raft

Raft is the consensus core of a lot of infrastructure you probably already depend on:

- etcd, the store behind Kubernetes cluster state.
- Consul, for service discovery and configuration.
- CockroachDB and TiKV, which split data into many ranges, each its own Raft group, often called multi-Raft.
- Kafka's KRaft mode, which replaces the external ZooKeeper dependency with a Raft-based controller quorum for cluster metadata.
- RabbitMQ quorum queues, which replicate each queue with Raft.

The multi-Raft pattern is worth understanding.
A single Raft group's throughput is limited by its one leader.
Splitting the data into thousands of small groups, with leaders spread across machines, scales writes horizontally while each range keeps strong consistency.
Transactions across ranges then need an extra protocol on top, usually some form of two-phase commit.

## 11. What I would do

When you depend on a Raft-based system:

- Run three voters for most clusters and five when you need to survive two failures. More voters slow every write.
- Put voters in separate failure domains, but close enough that the majority round trip meets your write latency target.
- Give the Raft log a fast disk with predictable fsync latency, separate from noisy workloads.
- Set election timeouts well above your worst observed GC pause and network hiccup.
- Use the system's linearizable read path for anything that must not be stale, and know what the default read mode actually is.
- Add servers as learners, let them catch up, then promote them, one at a time.
- Alert on leader changes. Frequent elections mean timeouts, disks, or the network need attention.

If you implement Raft yourself, use an existing, well-tested library and spend your time on testing with injected partitions and crashes, because the bugs live in the corner cases.

Raft's guarantee comes down to one move: majorities always overlap, so whatever a majority accepted, the next majority will remember.
