## 1. TL;DR

A vector index answers one question: given a query vector, which stored vectors are closest to it.
Doing that exactly means comparing against every vector, which is fine for thousands of vectors and too slow for tens of millions.
Approximate nearest neighbor (ANN) indexes trade a little recall for orders of magnitude less work.

The three ideas behind almost every vector index:

- HNSW: a layered graph where each vector links to its near neighbors. Search walks the graph greedily toward the query. Fast and high-recall, memory-hungry, awkward with deletes.
- IVF: cluster the vectors with k-means, and at query time only scan the few clusters nearest the query. Simple, cheap to build, recall depends on how many clusters you probe.
- PQ: compress each vector into a few bytes by quantizing chunks of it against small codebooks. Shrinks memory by an order of magnitude or more, costs recall, usually paired with IVF and a rescoring step.

Default picks:

- Under a few hundred thousand vectors: brute force, or HNSW if latency matters. Exact search may be all you need.
- Millions of vectors that fit in RAM: HNSW.
- Hundreds of millions, or memory-constrained: IVF with PQ, plus rescoring against full vectors.
- Heavy metadata filtering: an engine that filters during the graph traversal and falls back to brute force for very selective filters.

Checklist:

- Measure recall against exact search on a sample of real queries. Never trust defaults blind.
- Tune the query-time knob (efSearch or nprobe) for your latency target, not the build-time knobs.
- Budget memory for vectors plus index structure, not vectors alone.
- Test with your real filters, because filtering is where ANN indexes quietly lose recall.

## 2. Exact vs approximate search

Exact k-nearest-neighbor search computes the distance from the query to every stored vector and keeps the best k.
The work per query is the number of vectors times the dimensions.

Back-of-the-envelope with round numbers: 10 million vectors of 768 dimensions is about 7.7 billion multiply-adds per query.
A CPU with good SIMD can do that, but not in a few milliseconds, and not for many queries per second.
A GPU makes brute force viable at larger scales, and it is still linear in the data.

Approximate search gives up the guarantee of finding the true top k.
Instead it finds most of them, measured as recall at k: the fraction of the true top k that the index returned.
Recall of 0.95 at 10 means that on average 9.5 of the true 10 nearest neighbors came back.

```mermaid
flowchart TD
    Q["Query vector"] --> E["Exact: scan all N vectors"]
    Q --> A["ANN: visit a small subset"]
    E --> T["True top k, slow"]
    A --> R["Most of top k, fast"]
    R --> M["Measure recall against exact"]
    T --> M
```

The two paths meet at the bottom for a reason.
You always keep an exact baseline on a sample of queries, because recall is the only honest measure of whether the approximate index is good enough.

There are three resources in tension for every index type: recall, query latency, and memory.
Build time and update cost are the fourth and fifth, and they matter more than people expect.

## 3. HNSW: navigable small-world graphs

HNSW, hierarchical navigable small world, stores the vectors as nodes in a graph, with edges to nearby vectors.
Searching means starting somewhere and repeatedly moving to whichever neighbor is closer to the query, until no neighbor is closer.

A flat graph would need many hops to cross the space.
HNSW fixes that with layers, like an express lane system.

- Layer 0 contains every vector, each linked to its close neighbors.
- Each higher layer contains a random subset of the layer below, exponentially smaller, with longer-range links.
- The top layer has only a handful of nodes.

### How search works

Trace the path from the top layer down, and notice that only the last layer widens the search.

```mermaid
flowchart TD
    S["Entry point on top layer"] --> L2["Greedy hops on layer 2"]
    L2 -->|"closest found, drop down"| L1["Greedy hops on layer 1"]
    L1 -->|"closest found, drop down"| L0["Beam search on layer 0"]
    L0 --> K["Return best k of ef candidates"]
```

On each upper layer the search is greedy: move to the closest neighbor until you cannot improve, then drop down a layer and start from where you ended.
The upper layers get you to the right neighborhood in a few long hops.
On layer 0 the search widens into a beam: it keeps a candidate list of size `efSearch` and explores neighbors of the best candidates until the list stops improving.
Then it returns the top k from that list.

### How insertion works

When a new vector arrives:

1. Pick its top layer at random, with the probability of each higher layer dropping off exponentially. Most vectors live only on layer 0.
2. Search down from the entry point to find the closest nodes on each layer the new vector belongs to, using a candidate list of size `efConstruction`.
3. On each of those layers, connect the new vector to up to M neighbors, chosen with a heuristic that prefers neighbors in different directions over a tight cluster of near-duplicates.
4. Add the reverse links, and prune any neighbor that now has too many links.

The diversity heuristic in step 3 is what keeps the graph navigable.
Without it, nodes in dense clusters link only to each other and the search gets trapped.

### The knobs

| Knob | When set | Raises | Costs |
|---|---|---|---|
| M | build | recall, robustness | memory, build time |
| efConstruction | build | graph quality, recall | build time |
| efSearch | query | recall | query latency |

Tune `efSearch` first, because it is free to change at query time.
Raise it until recall at your k reaches the target, and watch latency.
If you cannot reach the target recall at an acceptable latency, rebuild with a higher M or efConstruction.

### Where HNSW hurts

- Memory. Vectors usually sit in RAM, plus the links. With M of 16, layer 0 typically allows up to 32 links per node, at 4 bytes each, so about 128 bytes of links per vector plus a little for the upper layers. For 10 million vectors that is over a gigabyte on top of about 30 GB of float32 vectors at 768 dimensions.
- Deletes. Removing a node from a graph leaves holes in the paths that went through it. Most implementations mark nodes deleted and skip them, which degrades the graph over time until you rebuild.
- Build time. Inserting each vector runs a search, so building is much slower than building an IVF index.
- Random memory access. Graph traversal jumps around memory, which makes it hard to serve from disk without careful layout.

## 4. IVF: cluster, then probe

IVF, inverted file index, is the simpler idea.
Partition the space into clusters and only search the clusters near the query.

Build:

1. Run k-means on a sample of the vectors to get `nlist` centroids.
2. Assign every vector to its nearest centroid, and store it in that centroid's list.

Search:

1. Compare the query to all `nlist` centroids.
2. Pick the `nprobe` closest centroids.
3. Scan every vector in those lists exactly and keep the top k.

```mermaid
flowchart TD
    Q["Query vector"] --> C["Compare to all centroids"]
    C --> P["Pick nprobe nearest lists"]
    P --> S1["Scan list 7"]
    P --> S2["Scan list 42"]
    S1 --> K["Merge, keep top k"]
    S2 --> K
```

The work per query is the centroid comparison plus the vectors in the probed lists.
With 10 million vectors and 4,096 lists, each list holds about 2,400 vectors on average, so probing 16 lists scans roughly 40,000 vectors instead of 10 million.

The failure mode is visible in the diagram: a true neighbor that sits just across a cluster boundary lives in a list you did not probe, and it is simply missed.
Raising `nprobe` fixes that at the cost of scanning more.

The knobs:

- `nlist`: more lists means smaller lists and faster scans per probe, and more boundaries for neighbors to fall across. A common rule of thumb puts it on the order of the square root of the number of vectors, scaled up somewhat for large collections.
- `nprobe`: the query-time recall knob, the equivalent of `efSearch`.

IVF's strengths are the opposite of HNSW's weaknesses.
It builds fast, adds and deletes vectors by editing lists, and scans lists sequentially, which is friendly to disk and to GPUs.
Its weakness is recall at low `nprobe`, and drift: if new data has a different distribution from the data k-means saw, lists become unbalanced and you need to retrain.

## 5. Product quantization: compress the vectors

Both HNSW and IVF still store full vectors.
At hundreds of millions of vectors, the raw float32 data alone is the problem.
Product quantization (PQ) compresses each vector into a short code.

How it works:

1. Split each d-dimensional vector into m sub-vectors. A 768-dimensional vector with m of 96 becomes 96 sub-vectors of 8 dimensions each.
2. For each sub-vector position, run k-means on the training data with 256 centroids. That gives m small codebooks.
3. Encode each vector by replacing every sub-vector with the ID of its nearest centroid. Each ID fits in one byte.

```mermaid
flowchart TD
    V["768-dim float vector"] --> S["Split into 96 chunks of 8"]
    S --> N["Nearest of 256 centroids per chunk"]
    N --> C[("96-byte code")]
```

The compression is the headline: 768 floats at 4 bytes is 3,072 bytes, and the code is 96 bytes, a factor of 32.
For 10 million vectors that is roughly 1 GB of codes instead of 30 GB.

Distance computation stays fast with a trick called asymmetric distance computation.
At query time, for each of the m positions, compute the distance from the query's sub-vector to all 256 centroids, which gives a table of m by 256 numbers.
The approximate distance to any stored vector is then the sum of m table lookups, one per byte of its code.
No decompression needed.

The cost is recall.
Each sub-vector has been snapped to one of 256 points, and the errors add up.
Two standard fixes:

- Encode residuals. In IVF with PQ, each vector is encoded as its difference from its cluster centroid, which is smaller and quantizes more accurately.
- Rescore. Use PQ distances to get the top few hundred candidates, then compute exact distances against the full vectors, kept on disk or in cheaper memory, for just those.

Scalar quantization is the simpler sibling: store each dimension as an int8 instead of a float32.
It compresses by 4, keeps recall close to full precision, and needs no codebook training.
Binary quantization keeps one bit per dimension, compresses by 32, and depends heavily on rescoring.

## 6. Comparing the families

| | Brute force | HNSW | IVF | IVF with PQ |
|---|---|---|---|---|
| Recall | exact | high | tunable with nprobe | lower, recovered by rescoring |
| Query latency | linear in N | very low | low | low |
| Memory | full vectors | full vectors plus links | full vectors plus centroids | compact codes |
| Build time | none | slow | fast after k-means | moderate |
| Updates and deletes | trivial | inserts fine, deletes degrade | easy | easy |
| Disk friendliness | sequential | poor without special layout | good | good |
| Best at | small N, strict recall | in-RAM low latency | large, simple, GPU | very large, memory-bound |

There are also disk-oriented graph indexes, designed so that a graph search touches a small number of disk pages, with compressed vectors in RAM to guide the search and full vectors on SSD for the final scoring.
They are the usual answer when the data no longer fits in memory and you still want graph-level recall.

## 7. Filtering: where recall quietly dies

Real queries rarely ask only for "the nearest vectors".
They ask for the nearest vectors where `tenant_id = 42` and `status = published` and the date is in the last 90 days.
How the index combines filters with similarity matters as much as the index itself.

Three strategies:

- Post-filtering. Search the index for the top K, then drop results that fail the filter. Simple and fast, and if the filter removes most candidates, you return too few results or none. Over-fetching helps only up to a point.
- Pre-filtering. Find the set of vectors that pass the filter, then search only those. Exact if you brute-force the filtered set, which is ideal when the set is small. Hard to combine with a graph index, because the graph was built over all vectors.
- Filtering during traversal. Walk the graph normally, but only add passing nodes to the result list. Works well for loose filters. With a very selective filter, the passing nodes are sparse in the graph and the search can stall in regions with no matches, losing recall.

```mermaid
flowchart TD
    F{"Filter selectivity?"}
    F -->|"most rows"| A["Traverse with filter"]
    F -->|"a few percent"| B["Raise efSearch"]
    F -->|"tiny set"| C["Brute force subset"]
    A --> M["Measure recall per filter"]
    B --> M
    C --> M
```

Good engines estimate how selective a filter is and switch strategy automatically, using brute force over the filtered set when it is small enough.
If yours does not, you have to make that switch in application code.

Two structural answers for the most common filter, the tenant:

- Separate indexes per tenant, or per partition key, so the filter is applied by choosing the index. Clean isolation, and many small indexes to manage.
- Payload-aware graph building, where the engine adds extra links within groups that are commonly filtered on, so filtered traversal stays connected.

## 8. Tuning: a worked example

Say you have 20 million vectors of 768 dimensions and a target of recall at 10 above 0.95 with p95 latency under 20 milliseconds.
These are illustrative numbers.

1. Memory first. Float32 vectors are about 61 GB. If you have a machine with that much RAM to spare, HNSW is on the table. If not, go to IVF with PQ or a disk-oriented index.
2. Build a ground truth. Take 1,000 real queries and compute their exact top 10 with brute force, once, offline.
3. For HNSW, start with M of 16 and efConstruction of 200, build, and sweep efSearch over 32, 64, 128, 256. Record recall and p95 latency for each.
4. For IVF with PQ, sweep nprobe and the rescoring depth, for example the top 100 or 200 candidates re-scored against full vectors.
5. Repeat the sweep with your three most common filters applied, because filtered recall can be much lower than unfiltered recall at the same setting.
6. Pick the cheapest configuration that hits the target on the filtered runs, not the unfiltered ones.

```
efSearch   recall@10   p95 ms     (fill these in from your own runs)
32         ...         ...
64         ...         ...
128        ...         ...
256        ...         ...
```

The shape you will usually see is recall climbing quickly and then flattening while latency keeps climbing.
Pick the knee of that curve.

## 9. What I would do

- Below a few hundred thousand vectors, start with brute force and only add an index when latency asks for it.
- For millions of vectors in RAM, use HNSW, tune efSearch against a ground truth, and rebuild periodically if you delete a lot.
- For hundreds of millions, use IVF with PQ or a disk-oriented graph index, always with rescoring against full vectors.
- Try int8 scalar quantization before PQ, because it often halves or quarters memory with very little recall loss.
- Treat filtering as part of the index design, test recall with real filters, and make sure tiny filtered sets go to brute force.
- Keep a recall dashboard fed by a sample of production queries compared against exact search, so drift shows up before users notice.

An ANN index is a recall budget you spend on purpose, so measure it on your own data with your own filters.
