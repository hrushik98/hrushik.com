## 1. TL;DR

Consistent hashing answers one question: when you add or remove a server, how do you avoid moving almost every key?

The naive scheme, `server = hash(key) % N`, works until N changes.
Go from 10 servers to 11 and roughly 10 out of every 11 keys land on a different server.
For a cache that means a near-total miss storm, and for a datastore it means moving almost all your data.

Consistent hashing fixes this by hashing servers and keys onto the same circular space.
A key belongs to the first server clockwise from it.
Adding a server only steals keys from its immediate neighbor, so only about 1/N of keys move.

The rules that matter in practice:

- Use virtual nodes. One point per server gives lopsided load. Many points per server smooth it out and let you weight bigger machines.
- Consider rendezvous hashing when the server count is small to moderate. It is simpler, needs no ring, and gives the same minimal movement.
- Consider fixed slots (hash to one of many partitions, then assign partitions to servers) when you want explicit, operator-controlled rebalancing.
- Consistent hashing does not fix hot keys. One celebrity key still lands on one server.

Checklist:

- Every client uses the same hash function, the same node list, and the same vnode count.
- Membership changes propagate to all clients before or alongside data moves.
- Replicas are placed on distinct physical nodes, not just distinct vnodes.
- You have measured load spread with your real key distribution.

## 2. The problem with modulo

Start with the simplest sharding scheme.
Hash the key to a big integer, take it modulo the number of servers, and that index is the server.

```python
def pick(key, servers):
    return servers[hash(key) % len(servers)]
```

It spreads keys evenly and costs one hash and one division.
The trouble starts when the server list changes.

Look at what happens to a few keys when a fifth server joins a four-server cluster.

| hash(key) | mod 4 | mod 5 | Moved? |
|---|---|---|---|
| 42 | 2 | 2 | no |
| 43 | 3 | 3 | no |
| 45 | 1 | 0 | yes |
| 46 | 2 | 1 | yes |
| 47 | 3 | 2 | yes |
| 48 | 0 | 3 | yes |

Some keys stay put by coincidence, but most do not.
A key keeps its server only when `h mod N` equals `h mod (N+1)`, which happens for about 1 in N+1 keys.
So adding one server moves about N/(N+1) of all keys.

### A back-of-the-envelope example

Say you run a cache tier with 10 nodes holding 100 million keys, and you add an 11th node to handle growth.
These are illustrative round numbers.

- Modulo: about 10/11 of keys change owner. That is roughly 91 million keys that now miss.
- Consistent hashing: about 1/11 of keys change owner. That is roughly 9 million keys, all taken from neighbors of the new node.

With modulo, your database suddenly sees almost the full read load the cache was absorbing.
That is exactly the moment you were adding capacity because load was already high.
With consistent hashing, the miss burst is about a tenth the size and spread over time as keys refill.

The same math applies to removal.
A node crashes, N drops by one, and modulo reshuffles nearly everything.
Failure, the one event you did not schedule, becomes the most expensive event.

## 3. The hash ring

Consistent hashing maps both servers and keys into the same hash space, usually treated as a circle from 0 to the largest hash value.

- Each server gets a position by hashing its identifier, such as its name or address.
- Each key gets a position by hashing the key.
- A key belongs to the first server you hit walking clockwise from the key's position, wrapping around past the top.

Here the ring is drawn as a cycle of servers at positions on a 0 to 100 circle.
Follow each dotted arrow from a key to the next server clockwise.

```mermaid
flowchart TD
    A["Node A at 10"] --> B["Node B at 40"]
    B --> C["Node C at 75"]
    C -->|"wraps past 100"| A
    K1["Key at 25"] -.-> B
    K2["Key at 60"] -.-> C
    K3["Key at 90"] -.-> A
    K4["Key at 5"] -.-> A
```

Node B owns the arc from 10 to 40, node C owns 40 to 75, and node A owns everything from 75 around through 100 and back to 10.
Each node is responsible for the arc that ends at its position.

### Adding and removing nodes

Now add node D at position 55.
It lands inside C's arc, so it takes the keys between 40 and 55.
Nothing else changes.
A and B keep every key they had, and C keeps the keys from 55 to 75.

This sequence shows the handoff when D joins, and how small it is.

```mermaid
sequenceDiagram
    participant D as New node D
    participant C as Node C
    participant R as Router
    D->>C: request keys in arc 40 to 55
    C-->>D: stream those keys
    D->>R: ready for arc 40 to 55
    R->>R: update ring for all clients
    Note over C,D: A and B are untouched
```

Removal is the mirror image.
If D leaves, its arc falls to the next node clockwise, which is C again.
Only D's keys move.

On average, with N nodes, a join or leave touches about 1/N of the keys.
That is the property the name refers to: assignments stay consistent across membership changes, apart from the slice that has to move.

### Lookup in code

The ring is usually stored as a sorted array of node positions.
Lookup is a binary search for the first position at or after the key's hash.

```python
import bisect, hashlib

def h(s):
    return int(hashlib.md5(s.encode()).hexdigest()[:16], 16)

class Ring:
    def __init__(self, nodes, vnodes=100):
        self.points = sorted((h(f"{n}#{i}"), n) for n in nodes for i in range(vnodes))
        self.keys = [p for p, _ in self.points]

    def lookup(self, key):
        i = bisect.bisect(self.keys, h(key)) % len(self.keys)
        return self.points[i][1]
```

MD5 here is just a fast, well-distributed hash, not a security choice.
Any stable hash works as long as every client uses the same one.
Do not use a language's built-in string hash if it is randomized per process, because two clients would disagree about where keys live.

## 4. Virtual nodes

The basic ring has two problems.

First, load is uneven.
With one point per server, arc lengths are random.
With a handful of servers, one node can easily own several times the key space of another.

Second, failure is lumpy.
When a node dies, its whole arc falls to a single neighbor, which suddenly takes double load.
That neighbor is now the most likely next node to fall over.

Virtual nodes fix both.
Each physical server is placed at many points on the ring, for example by hashing "A#0", "A#1", and so on.
Each point is a vnode, and every vnode maps back to its physical server.

Look at how one physical node fans out into several vnodes, and how each vnode owns a small arc in a different part of the ring.
Assume node B has vnodes at 19, 52, and 94 on the same 0 to 100 ring.

```mermaid
flowchart TD
    PA["Physical node A"] --> A1["A-0 at 7"]
    PA --> A2["A-1 at 38"]
    PA --> A3["A-2 at 81"]
    A1 --> R1["Owns 94 to 7"]
    A2 --> R2["Owns 19 to 38"]
    A3 --> R3["Owns 52 to 81"]
```

Each physical node now owns many small arcs scattered around the circle instead of one big one.
Two things improve:

- Balance: a node's total share is the sum of many random arcs, so it averages out. The relative spread shrinks roughly with the square root of the vnode count, so more vnodes means smoother load at the cost of a bigger lookup table.
- Graceful failure: when A dies, each of its small arcs falls to whichever node follows it, and those followers are spread across the cluster. The extra load is shared instead of dumped on one neighbor.

Virtual nodes also give you weighting for free.
A machine with twice the memory gets twice as many vnodes and owns roughly twice the key space.

The trade-off is memory and lookup cost.
With 1,000 servers and 200 vnodes each, the ring has 200,000 points.
That is still small enough for a sorted array and a binary search of about 18 steps, but it is not nothing when every client holds a copy.

### Replication on a ring

Datastores that use a ring usually place replicas by walking clockwise from the key and taking the next R distinct physical nodes.
The word "distinct" matters.
With vnodes, the next three points clockwise might belong to only two physical machines, and two replicas on one machine are one failure away from being zero.
Production systems also skip nodes in the same rack or availability zone when they can, so a single zone outage does not take every replica.

## 5. Rendezvous hashing

Rendezvous hashing, also called highest random weight hashing, gets the same minimal-movement property with no ring at all.

For each key, score every server with a hash of the key and the server together, and pick the server with the highest score.

```python
def pick(key, servers):
    return max(servers, key=lambda s: h(f"{key}:{s}"))
```

Why it works:

- Each key has an independent random ranking of all servers.
- Removing a server only affects keys whose top choice was that server. Those keys fall to their second choice, and every other key stays put.
- Adding a server only steals keys for which the new server scores highest, which is about 1/(N+1) of them.

It also gives you replica placement naturally: take the top R servers by score instead of the top one.
Weighted variants exist for servers of different sizes.

The cost is lookup time.
Every lookup computes N hashes, so it is O(N) per key instead of O(log N).
With tens of servers that is trivial.
With thousands of servers on a hot path, it starts to matter, and people either go back to a ring or use a hierarchical scheme that first picks a group and then a server within it.

| | Modulo | Hash ring with vnodes | Rendezvous | Fixed slots |
|---|---|---|---|---|
| Keys moved on join | almost all | about 1/N | about 1/N | only reassigned slots |
| Lookup cost | O(1) | O(log of points) | O(N) | O(1) |
| State per client | node count | sorted point list | node list | slot table |
| Balance | even | good with enough vnodes | good | as good as slot assignment |
| Weighting | awkward | more vnodes | weighted scores | more slots |
| Who decides movement | the formula | the formula | the formula | an operator or controller |

## 6. Fixed slots and other cousins

Two more designs show up often enough that you should recognize them.

### Fixed hash slots

Hash every key into one of a fixed, large number of slots, say a few thousand or more, and keep a table that maps each slot to a server.
The number of slots never changes, so `hash(key) % slots` is stable forever.
Rebalancing means moving a slot from one server to another and updating the table.

Redis Cluster works this way with a fixed set of hash slots, and partitioned logs and many sharded databases use the same idea with partitions.
It is not consistent hashing in the ring sense, but it achieves the same goal with more explicit control:

- An operator or controller decides exactly which slots move and when.
- Movement can be throttled and done one slot at a time.
- The slot table is small and easy to distribute.

The cost is a coordination layer that owns the table.
Rings and rendezvous let every client compute placement independently from just the member list.

### Jump hash and table-based schemes

Jump consistent hash computes a bucket number from a key and a bucket count with a short loop and no stored state.
It is fast and balances very evenly, but buckets are numbered 0 to N-1 and you can only add or remove at the end.
That fits storage shards that you grow but rarely shrink, and it does not fit a cache where any node can die.

Load balancers sometimes use a precomputed lookup table built from consistent hashing ideas, trading a bit of extra movement on changes for very fast and very even lookup.
Maglev-style hashing in some proxies is an example.

### Bounded loads

Even a perfect hash spreads keys, not traffic.
A variant called consistent hashing with bounded loads caps each server at some factor above the average load.
When a key's natural server is full, the key overflows to the next server clockwise.
This trades a little cache affinity for protection against overload, and some proxies support it as a balancing option.

## 7. Where you will see it

Consistent hashing and its cousins show up anywhere many clients must agree on placement without asking a central service on every request.

- Distributed caches: client libraries for memcached-style caches commonly use a ring so adding a cache node does not flush the whole tier.
- Dynamo-style datastores: the Dynamo design and systems inspired by it, such as Cassandra and Riak, place data on a token ring with virtual nodes and replicate to the next nodes clockwise.
- Load balancers and proxies: hash-based policies route a user or session to the same backend to keep its local cache warm, and many proxies offer ring hash or Maglev-style options.
- CDNs: the idea itself came out of research on distributing web caches, where many clients needed to agree on which cache held which object.
- Sharded queues and stream processing: partition by key so all events for one entity go to the same worker.

This diagram shows the common pattern: every client computes placement locally from the same membership list, and the membership list is the only thing that needs coordination.

```mermaid
flowchart TD
    M[("Membership service")] --> C1["Client 1 ring copy"]
    M --> C2["Client 2 ring copy"]
    C1 --> S1["Cache node A"]
    C1 --> S2["Cache node B"]
    C2 --> S2
    C2 --> S3["Cache node C"]
```

The weak point is that shared membership view.
If two clients briefly disagree about who is in the cluster, they will route the same key to different servers.
For a cache that is a few extra misses or a stale read.
For a datastore it can mean writes landing on a node that is not supposed to own them, which is why datastores pair the ring with replication, quorums, and repair rather than trusting placement alone.

## 8. Failure modes and things it does not solve

Consistent hashing is a placement function.
It is not a load balancer, a replication protocol, or a hot-key cure.

- Hot keys: one very popular key always maps to one server, no matter how good the ring is. Fix it with a local cache in front, replication of that key to several nodes, or key splitting with a suffix.
- Skewed key sizes: balancing key counts does not balance bytes when some values are huge. Monitor bytes and request rates per node, not just key counts.
- Membership flapping: a node that bounces in and out of the member list causes repeated movement. Add hysteresis before declaring a node dead, and before re-adding it.
- Inconsistent hashing: clients that use different hash functions, different vnode counts, or different node identifiers will disagree silently. Pin these in a shared library and version them.
- Cold rebalancing: in a cache, moved keys are misses until refilled. Add nodes during low traffic or warm the new node first.
- Data movement cost: in a datastore, the 1/N that moves is still real bytes over the network. Throttle streaming so rebalancing does not starve live traffic.

## 9. How to choose

Use this as a starting point, then check it against your real constraints.

```mermaid
flowchart TD
    Q1{"Need operator control of moves?"}
    Q1 -->|"yes"| SL["Fixed slots plus table"]
    Q1 -->|"no"| Q2{"Node count small?"}
    Q2 -->|"yes, tens"| RH["Rendezvous hashing"]
    Q2 -->|"no, hundreds plus"| Q3{"Only grow at the end?"}
    Q3 -->|"yes"| JH["Jump hash"]
    Q3 -->|"no"| RV["Ring with vnodes"]
```

What I would do:

- Cache tier behind client libraries: a ring with vnodes, using whatever the client library already implements, and consistent configuration across every service that talks to the cache.
- Small fleet of backends where requests should stick to a node: rendezvous hashing. It is a few lines of code and easy to reason about.
- A datastore or queue you operate: fixed partitions or slots with a controller. Explicit, observable movement beats clever math when real data is moving.
- Very large fleets with hot paths: a ring or a table-based scheme, plus bounded loads if overload is a bigger risk than lost affinity.

And whatever you pick, measure.
Plot keys, bytes, and requests per node with production data, then change the vnode count or weights based on what you see.

Consistent hashing is a small idea with a big payoff: make membership changes cost about 1/N instead of nearly everything, and the rest of your system gets to treat scaling as a routine event.
