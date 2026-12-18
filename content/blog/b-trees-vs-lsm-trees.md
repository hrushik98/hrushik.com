## 1. TL;DR

Almost every database storage engine is one of two designs.

A B-tree keeps data in fixed-size pages arranged as a shallow, wide tree, and updates pages in place.
A lookup walks a handful of pages from root to leaf.
A write finds the right leaf page and modifies it, with a write-ahead log for crash safety.

An LSM tree (log-structured merge tree) never updates data in place.
Writes go to an in-memory buffer and a log, the buffer is flushed to disk as an immutable sorted file, and background compaction merges those files over time.
Writes are cheap and sequential, and reads may have to check several files.

The trade-off is usually framed as three kinds of amplification:

- Write amplification: bytes physically written per byte the application wrote.
- Read amplification: disk reads per logical lookup.
- Space amplification: disk space used per byte of live data.

Rules of thumb:

- B-trees: predictable reads, strong range scans, mature transactional engines. Pay with random writes and whole-page rewrites for small changes.
- LSM trees: high sustained write throughput, good compression, smaller footprint on disk. Pay with read work across levels, compaction I/O in the background, and tuning.
- Read-heavy or mixed OLTP with secondary indexes: B-tree engines are the safe default.
- Write-heavy ingestion, time series, event logs, large key-value stores: LSM engines shine.

Checklist when choosing:

- What is your read-to-write ratio, and are writes random or append-like?
- Are reads point lookups, range scans, or both?
- Is disk space or write endurance a real cost?
- Can your operations team tolerate compaction tuning and background I/O spikes?

## 2. The constraint both designs work around

Disks, including SSDs, read and write in blocks, not bytes.
Changing one byte means reading and writing at least a whole block.
Random I/O is much more expensive than sequential I/O on spinning disks, and still noticeably more expensive on SSDs, which also wear out with writes and prefer large sequential writes internally.

Memory is fast but small and volatile.
So every storage engine answers the same questions:

- How do I find a key with few block reads?
- How do I apply a write without rewriting much more than I changed?
- How do I survive a crash without losing acknowledged writes?

B-trees answer by keeping data sorted in place and making the tree so wide it is only a few levels deep.
LSM trees answer by turning every write into an append and paying for sorting later, in bulk.

## 3. How B-trees work

A B-tree is a tree of fixed-size pages, commonly 4 to 16 KB.
Internal pages hold sorted separator keys and pointers to child pages.
Leaf pages hold the actual keys and values, or pointers to them.
In the B+ tree variant that databases use, all data lives in the leaves and the leaves are linked in order, which makes range scans a matter of walking sideways.

Follow a lookup for key 4,200 from the root down to one leaf.

```mermaid
flowchart TD
    R["Root: under 3000, 3000 to 6000, over 6000"] --> I1["Internal: under 3000"]
    R --> I2["Internal: 3000 to 6000"]
    R --> I3["Internal: over 6000"]
    I2 --> L1["Leaf: 3000 to 4100"]
    I2 --> L2["Leaf: 4100 to 5000"]
    L2 --> K["Key 4200 found"]
```

The power is in the fan-out.
A page holds hundreds of separator keys, so each level multiplies the reachable keys by hundreds.

### A back-of-the-envelope example

Say each internal page holds around 500 child pointers.
That is a round illustrative number that depends on key size and page size.

- 1 level: 500 leaves.
- 2 levels: 250,000 leaves.
- 3 levels: 125 million leaves.
- 4 levels: about 62 billion leaves.

Even a very large table is only 3 or 4 levels deep.
The top levels are tiny and stay in memory, so a point lookup usually costs one or two disk reads.

### The write path

A write finds the target leaf, modifies it in the buffer pool (the engine's page cache), and records the change in the write-ahead log (WAL).
The modified page is written back to disk later, during a checkpoint or when it is evicted.

This sequence shows why a committed write survives a crash even though the page itself has not hit disk yet.

```mermaid
sequenceDiagram
    participant C as Client
    participant B as Buffer pool
    participant W as WAL
    participant D as Data files
    C->>B: update key 4200
    B->>B: modify leaf page in memory
    B->>W: append change record
    W-->>C: fsync done, commit acked
    Note over B,D: later, at checkpoint
    B->>D: write dirty page
```

On restart after a crash, the engine replays the WAL from the last checkpoint and reapplies any changes that had not reached the data files.

When a leaf fills up, it splits into two pages and a new separator key goes into the parent.
If the parent fills up, it splits too.
Splits are what keep the tree balanced, and they are also why B-tree pages are typically only partly full, which costs some space.

### Where B-trees pay

The cost of in-place updates is write amplification on small, random writes.
Changing a 100-byte row dirties an entire page, perhaps 8 KB or 16 KB.
That page is eventually rewritten in full, plus the WAL record.
Some engines also log a full copy of a page the first time it is modified after a checkpoint, to protect against torn writes.
For workloads that touch rows scattered across a big table, the engine writes far more bytes than the application changed, and those writes are random.

Variants exist.
Copy-on-write B-trees, used by some embedded stores, never modify a page in place: they write a new copy of the changed leaf and every page on the path up to the root.
That gives cheap snapshots and simple crash recovery at the cost of more writes.

## 4. How LSM trees work

An LSM tree optimizes the write path first and fixes up the read path later.

### The write path

Every write does two cheap things: append to a log on disk, and insert into the memtable, a sorted in-memory structure such as a skip list.
That is it.
No page lookup, no random disk write.

When the memtable reaches a size threshold, it becomes immutable and a new memtable takes over.
The immutable one is flushed to disk as an SSTable (sorted string table): a file of sorted key-value pairs, broken into blocks, with an index and usually a Bloom filter.
SSTables are never modified after they are written.

Follow a write from the client into the levels.
The solid path is what the client waits for, and the dotted path happens later in the background.

```mermaid
flowchart TD
    W["Write key, value"] --> L["Append to WAL"]
    L --> M["Insert into memtable"]
    M --> A["Ack the write"]
    M -.->|"when full, in background"| S["Flush as L0 SSTable"]
    S --> C["Compaction merges down"]
    C --> LN[("L1 to Ln SSTables")]
```

Updates are just newer writes of the same key.
Deletes are writes of a special marker called a tombstone.
The old values and the tombstones are cleaned up later by compaction.

### The read path

A read has to find the newest version of a key, which might be anywhere: the active memtable, an immutable memtable waiting to flush, or any SSTable.

Look at the order of checks and where Bloom filters let the read skip files.

```mermaid
flowchart TD
    R["Read key"] --> M{"In memtable?"}
    M -->|"yes"| HIT["Return newest value"]
    M -->|"no"| L0["Check L0 files, newest first"]
    L0 --> BF{"Bloom filter says maybe?"}
    BF -->|"no"| NEXT["Skip to next level"]
    BF -->|"yes"| IDX["Read index and one block"]
    IDX --> HIT
    NEXT --> LN["Repeat for L1 to Ln"]
```

Bloom filters are what make LSM reads practical.
A filter answers "definitely not here" or "maybe here" using a few bits per key, so most files that do not contain the key are skipped without a disk read.
A lookup for a key that exists typically costs about one data block read plus filter and index checks, which are usually cached.

Range scans are harder.
Bloom filters do not help with ranges, so a scan must merge sorted iterators from the memtable and from every level that overlaps the range.
That is more work than walking a B-tree's linked leaves.

## 5. Compaction is the whole game

Without compaction, an LSM tree would accumulate files forever, reads would check more and more of them, and deleted or overwritten data would never be reclaimed.

Compaction reads several SSTables, merges them in sorted order, keeps only the newest version of each key, drops tombstones when it is safe, and writes new SSTables.
It is a background merge sort that never stops.

There are two main strategies.

### Leveled compaction

Data is organized into levels L1, L2, and so on, each a fixed multiple larger than the one above, often around 10 times.
Within each level from L1 down, SSTables cover non-overlapping key ranges, so a point read checks at most one file per level.
When a level exceeds its target size, a file is picked and merged into the overlapping files of the next level.

- Good read amplification and low space amplification, because each key mostly exists once per level and obsolete versions are cleaned up quickly.
- High write amplification, because a byte is rewritten as it moves through each level, and each merge into the next level rewrites overlapping data there too.

### Size-tiered compaction

SSTables of similar size are grouped into tiers, and when enough accumulate they are merged into one larger file.
Files within a tier may overlap.

- Lower write amplification, since data is rewritten fewer times.
- Higher read amplification, because a key may exist in several overlapping files.
- Higher space amplification, since old versions survive longer and a big merge temporarily needs room for both inputs and outputs.

Many engines offer both, plus hybrids, and the right choice depends on whether you are bound by write bandwidth, read latency, or disk space.

### Compaction debt

Compaction is work that the writes deferred.
If the write rate exceeds what compaction can keep up with, L0 accumulates files, reads slow down, and eventually the engine throttles or stalls writes to let compaction catch up.
This shows up as periodic latency spikes under sustained heavy load, and it is the most common operational surprise with LSM engines.

## 6. Read, write, and space amplification side by side

The three amplifications pull against each other.
Improving one usually costs another.

| Property | B-tree | LSM, leveled | LSM, size-tiered |
|---|---|---|---|
| Point read | 1 to 2 disk reads, very predictable | about 1 block plus filter checks | more files to check |
| Range scan | walk linked leaves, excellent | merge across levels, good | merge across more files |
| Write cost | random page rewrite plus WAL | sequential, but rewritten per level | sequential, fewer rewrites |
| Write amplification | high for small random updates | high | moderate |
| Space amplification | pages partly full, fragmentation | low | high, especially during merges |
| Compression | per page, limited | per block on immutable files, strong | same as leveled |
| Latency spikes | checkpoints, page splits | compaction and write stalls | large merges |

Two points that people often miss:

- Both designs have high write amplification, for different reasons. B-trees rewrite whole pages for small changes. LSM trees rewrite data during compaction. The difference is that LSM writes are large and sequential, which disks and SSDs handle far better than small random writes.
- LSM trees often use noticeably less disk space, because immutable sorted files compress well and are packed full, while B-tree pages are left partly empty to absorb inserts.

## 7. Which engines use which

The split is stable and worth knowing.

B-tree engines:

- PostgreSQL uses B-tree indexes over heap tables.
- MySQL's InnoDB stores each table as a clustered B+ tree on the primary key, with secondary indexes as separate B+ trees.
- SQLite, SQL Server, and Oracle are B-tree based.
- Embedded stores like LMDB and BoltDB use copy-on-write B+ trees.
- WiredTiger, MongoDB's default storage engine, uses B-trees by default.

LSM engines:

- LevelDB and RocksDB are embedded LSM libraries, and RocksDB in particular sits under many other systems.
- Cassandra, ScyllaDB, HBase, and Bigtable store data in LSM-style structures.
- CockroachDB, TiKV, and YugabyteDB use LSM storage engines underneath their distributed SQL or key-value layers.
- MyRocks puts RocksDB under MySQL as an alternative to InnoDB for write-heavy, space-sensitive workloads.

The pattern: classic relational databases with heavy read and transactional workloads standardized on B-trees, while systems built for massive write ingestion and horizontal scale tend to choose LSM engines.

## 8. Choosing for a workload

Start from the access pattern, then check the operational cost.

```mermaid
flowchart TD
    Q1{"Write-heavy, mostly appends or upserts?"}
    Q1 -->|"yes"| Q2{"Reads mostly point lookups?"}
    Q1 -->|"no"| BT["B-tree engine"]
    Q2 -->|"yes"| LSM["LSM, leveled"]
    Q2 -->|"no, big scans"| Q3{"Disk space tight?"}
    Q3 -->|"yes"| LSM
    Q3 -->|"no"| BT2["B-tree or tiered LSM"]
```

Workload examples:

- Transactional app database, mixed reads and writes, many secondary indexes and range queries: B-tree. Mature tooling and predictable latency matter more than peak write rate.
- Event ingestion, logs, metrics, IoT telemetry: LSM. Writes are high-volume and mostly appends, and compression saves real money.
- Large key-value store with high write rates and point reads: LSM with leveled compaction and well-sized Bloom filters.
- Read-mostly lookup tables, configuration, embedded app storage: B-tree, often an embedded one.
- Write-heavy and latency-sensitive at the tail: either can work, but plan for it. With LSM, budget I/O for compaction and monitor stalls. With B-trees, watch checkpoint spikes and random write capacity.

Tuning knobs worth knowing on each side:

- B-tree: page size, fill factor for indexes that receive inserts, buffer pool size, checkpoint frequency, and keeping indexes to the ones you actually query.
- LSM: memtable size, number of L0 files before slowdown, level size multiplier, compaction strategy and concurrency, Bloom filter bits per key, block cache size, and compression per level.

## 9. What I would do

- Default to the B-tree engine of a mainstream relational database for application data. Most applications are not write-bound, and the predictability is worth more than peak ingestion rate.
- Reach for an LSM-based store when measured write volume or storage cost is the bottleneck, not before.
- If you choose LSM, monitor compaction from day one: pending compaction bytes, L0 file count, write stall time, and space amplification.
- If you choose a B-tree engine, monitor buffer pool hit ratio, checkpoint I/O, index bloat, and random write IOPS.
- Benchmark with your real key distribution and value sizes. Sequential keys, random keys, and skewed keys behave very differently on both designs.
- Remember that the database on top matters as much as the storage engine: replication, indexing options, and query planning often decide more than the tree underneath.

Do and do not:

| Do | Do not |
|---|---|
| Pick from measured read and write patterns | Pick LSM because writes are "fast" |
| Budget I/O for compaction | Run LSM disks near saturation |
| Size Bloom filters for point-read workloads | Expect filters to help range scans |
| Drop unused B-tree indexes | Index every column just in case |
| Test sustained load for hours | Trust a five-minute benchmark |

B-trees pay for writes up front to keep reads simple, LSM trees defer that cost into background merges, and knowing which bill your workload can afford is most of the decision.
