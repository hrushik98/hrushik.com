import { readFileSync } from "node:fs"
import { join } from "node:path"

export type BlogMeta = {
  slug: string
  title: string
  summary: string
  date: string // ISO
  displayDate: string
  tags: string[]
  accent: "yellow" | "pink" | "green" | "blue" | "purple" | "orange"
}

export type Blog = BlogMeta & {
  content: string
  readingMinutes: number
}

const CONTENT_DIR = join(process.cwd(), "content", "blog")

// Newest first.
const posts: BlogMeta[] = [
  {
    slug: "prompt-caching-design",
    title: "Prompt caching: designing prompts for cache hits",
    summary:
      "Prompt caching reuses the work a model already did on a matching prefix, so prompt layout decides your cost and latency. This covers how prefix caching works on the KV cache, the common things that silently invalidate it, how to order static versus dynamic content, back-of-the-envelope cost math with write premiums and TTLs, and the patterns that keep multi-turn chats and agent loops warm.",
    date: "2026-12-31",
    displayDate: "Dec 31, 2026",
    tags: ["LLM", "AI Engineering", "Prompt Caching", "Performance", "Cost Optimization"],
    accent: "green",
  },
  {
    slug: "idempotency-keys-and-exactly-once",
    title: "Idempotency keys and the exactly-once myth",
    summary:
      "A sender can never tell a failed request from a successful one whose reply got lost, so every system picks between losing messages and duplicating them. This explains at-most-once vs at-least-once, why exactly-once is really effectively-once within a boundary, how to design idempotency keys with fingerprints and stored responses, where the dedupe store should live, and how to build consumers and APIs that are safe to retry.",
    date: "2026-12-30",
    displayDate: "Dec 30, 2026",
    tags: ["System Design", "APIs", "Distributed Systems", "Reliability"],
    accent: "pink",
  },
  {
    slug: "rerankers-cross-encoders-vs-bi-encoders",
    title: "Rerankers: cross-encoders vs bi-encoders",
    summary:
      "Good retrieval runs in two stages: a fast first stage finds candidates, and a reranker puts the best ones on top. This explains why bi-encoders are fast but lose fine distinctions, why cross-encoders are accurate but cannot precompute, where late interaction fits, how to size reranking to a latency budget, when LLM rerankers earn their cost, and how to measure the lift against first-stage recall.",
    date: "2026-12-29",
    displayDate: "Dec 29, 2026",
    tags: ["AI Engineering", "RAG", "Retrieval", "Reranking", "Evaluation"],
    accent: "yellow",
  },
  {
    slug: "distributed-transactions-2pc-vs-sagas",
    title: "Distributed transactions: 2PC vs sagas",
    summary:
      "When one operation changes data in several databases or services, the network will happily give you half of it. This walks two-phase commit and why a coordinator failure leaves participants blocked holding locks, then sagas with compensating transactions, pivot steps, and the isolation problem, orchestration vs choreography, and the rules that make sagas survive retries: idempotent steps, outboxes, and persisted state.",
    date: "2026-12-28",
    displayDate: "Dec 28, 2026",
    tags: ["System Design", "Distributed Systems", "Microservices", "Transactions"],
    accent: "blue",
  },
  {
    slug: "chunking-strategies-for-retrieval",
    title: "Chunking strategies for retrieval that actually work",
    summary:
      "Chunking decides what unit of text your retrieval system can find, and no embedding model or reranker fully rescues a bad split. This compares fixed-size, recursive, structure-aware, semantic, and parent-child chunking, covers overlap, contextual prefixes, and metadata, and shows how to measure chunking with span-labeled retrieval evals so you can compare strategies on recall and context cost.",
    date: "2026-12-27",
    displayDate: "Dec 27, 2026",
    tags: ["AI Engineering", "RAG", "Retrieval", "Chunking", "Evaluation"],
    accent: "orange",
  },
  {
    slug: "raft-consensus-explained",
    title: "Raft consensus explained",
    summary:
      "Raft lets a small group of servers agree on an ordered log even when some crash or get partitioned, which turns a deterministic state machine into a reliable replicated service. This walks terms and roles, leader election and randomized timeouts, log replication and the consistency check, the subtle commit rule, why committed entries survive, membership changes, snapshots, linearizable reads, and the systems built on it.",
    date: "2026-12-26",
    displayDate: "Dec 26, 2026",
    tags: ["System Design", "Distributed Systems", "Consensus", "Raft"],
    accent: "purple",
  },
  {
    slug: "vector-index-internals-hnsw-ivf-pq",
    title: "Inside vector indexes: HNSW, IVF, and product quantization",
    summary:
      "Exact nearest neighbor search compares every vector and stops scaling at millions of vectors, so ANN indexes trade a little recall for far less work. This walks how HNSW graphs are built and searched, how IVF clusters and probes, how product quantization compresses vectors into bytes, the recall vs latency vs memory knobs for each, why filtering quietly kills recall, and how to tune against a ground truth.",
    date: "2026-12-25",
    displayDate: "Dec 25, 2026",
    tags: ["AI Engineering", "Vector Search", "RAG", "Retrieval", "Scaling"],
    accent: "green",
  },
  {
    slug: "cap-and-pacelc-in-practice",
    title: "CAP and PACELC in practice",
    summary:
      "CAP says one narrow thing: during a network partition, a replica that keeps answering must choose between stale data and refusing. This walks the precise definitions, why partitions are not optional and CA is not a real choice, how PACELC adds the everyday latency vs consistency trade-off, how quorums act as the dial, how common database architectures map, and how to choose guarantees per operation.",
    date: "2026-12-24",
    displayDate: "Dec 24, 2026",
    tags: ["System Design", "Distributed Systems", "Databases", "Consistency"],
    accent: "pink",
  },
  {
    slug: "embeddings-and-vector-similarity",
    title: "Embeddings and vector similarity for builders",
    summary:
      "An embedding is a vector arranged so that similar meaning sits close together, and similarity search is geometry on those vectors. This explains how embedding models are trained, why cosine, dot product, and L2 rank identically on normalized vectors, why scores are not probabilities, what dimensions cost in memory, how to pick a model with your own eval set, and the mistakes that silently break retrieval.",
    date: "2026-12-23",
    displayDate: "Dec 23, 2026",
    tags: ["AI Engineering", "Embeddings", "RAG", "Retrieval", "Vector Search"],
    accent: "yellow",
  },
  {
    slug: "sharding-and-partitioning",
    title: "Sharding and partitioning strategies",
    summary:
      "Sharding splits one dataset across many machines, and it makes queries, transactions, and growth harder in exchange for headroom. This compares range, hash, and directory partitioning, shows why fixed logical partitions make resharding sane, and covers hot keys and salting, online data moves, scatter-gather queries, local vs global indexes, cross-shard transactions, and the cheaper options to try before you shard.",
    date: "2026-12-22",
    displayDate: "Dec 22, 2026",
    tags: ["System Design", "Scaling", "Databases", "Sharding"],
    accent: "blue",
  },
  {
    slug: "llm-quantization-explained",
    title: "Quantization explained: int8, int4, and what you lose",
    summary:
      "Quantization stores model weights in fewer bits, and the trade is precision for memory, bandwidth, and cost. This covers why decode is bandwidth-bound, how scales and group sizes work, weights vs activations vs KV cache, post-training quantization vs QAT, how GPTQ-style, AWQ-style, GGUF-style, and fp8 approaches differ, where quality quietly degrades, and a decision guide for picking a level.",
    date: "2026-12-21",
    displayDate: "Dec 21, 2026",
    tags: ["AI Engineering", "LLM", "Quantization", "Inference"],
    accent: "orange",
  },
  {
    slug: "database-replication-explained",
    title: "Database replication: leader, multi-leader, leaderless",
    summary:
      "A practical guide to the three replication models and the timing choices underneath them. Covers statement, physical, and logical replication, synchronous versus asynchronous and quorum commit, the stale-read anomalies replication lag causes and how to fix each one, failover with fencing and split brain, multi-leader conflict resolution, leaderless quorums with read repair and hinted handoff, and a comparison table for choosing a model.",
    date: "2026-12-20",
    displayDate: "Dec 20, 2026",
    tags: ["Databases", "System Design", "Replication", "Distributed Systems", "Scaling"],
    accent: "purple",
  },
  {
    slug: "speculative-decoding",
    title: "Speculative decoding: getting more tokens per forward pass",
    summary:
      "How speculative decoding turns idle GPU compute into fewer sequential steps: a cheap drafter guesses several tokens and the target model verifies them all in one pass. Covers the draft and verify loop, the acceptance rule and a short proof that the output distribution is unchanged, expected speedup math from acceptance rate, draft models versus self-speculation versus prompt lookup, tree verification, and when it stops helping.",
    date: "2026-12-19",
    displayDate: "Dec 19, 2026",
    tags: ["LLM", "AI Engineering", "Inference", "Performance"],
    accent: "green",
  },
  {
    slug: "b-trees-vs-lsm-trees",
    title: "B-trees vs LSM trees: how databases store data",
    summary:
      "The two storage engine designs under almost every database. Covers page-based B-trees with fan-out math, the buffer pool and write-ahead log, and page splits, then LSM trees with memtables, immutable SSTables, Bloom filters, tombstones, and leveled versus size-tiered compaction. Compares read, write, and space amplification, lists which well-known engines use which design, and ends with a workload-driven guide for choosing.",
    date: "2026-12-18",
    displayDate: "Dec 18, 2026",
    tags: ["Databases", "System Design", "Storage Engines", "Scaling"],
    accent: "pink",
  },
  {
    slug: "llm-serving-continuous-batching-pagedattention",
    title: "LLM serving: continuous batching and PagedAttention",
    summary:
      "How modern inference engines keep GPUs busy and memory dense. Covers TTFT, TPOT, throughput, and goodput, why static and dynamic batching waste slots, how continuous batching re-forms the batch every decode step, and how PagedAttention stores the KV cache in blocks with per-sequence tables, prefix sharing, and copy-on-write. Then the scheduler itself: token budgets, chunked prefill, disaggregated prefill and decode, preemption, and the knobs to tune.",
    date: "2026-12-17",
    displayDate: "Dec 17, 2026",
    tags: ["LLM", "AI Engineering", "Inference", "GPU", "Scaling"],
    accent: "yellow",
  },
  {
    slug: "caching-strategies-and-invalidation",
    title: "Caching strategies and the invalidation problem",
    summary:
      "A practical guide to application caching: cache-aside, read-through, refresh-ahead, write-through, write-back, and write-around, with when each fits. Then the hard part: TTLs as a safety net, why writers should delete instead of update, the reader-writer race and how leases and versions close it, change-stream invalidation, stampedes and request coalescing, avalanches, penetration, staleness budgets, and a decision guide.",
    date: "2026-12-16",
    displayDate: "Dec 16, 2026",
    tags: ["System Design", "Caching", "Redis", "Scaling", "Databases"],
    accent: "blue",
  },
  {
    slug: "kv-cache-llm-inference",
    title: "The KV cache: why LLM inference is memory-bound",
    summary:
      "Why LLM generation is limited by memory, not math. This explains prefill versus decode, what the KV cache actually stores per layer, head, and token, and the formula for its size, with worked numbers for 7B-class and 70B-class shapes. It shows how batch size and context length compete for the same GPU memory, how MQA and GQA shrink the cache at the source, and which serving levers help: paged allocation, prefix caching, 8-bit caches, and bounded windows.",
    date: "2026-12-15",
    displayDate: "Dec 15, 2026",
    tags: ["LLM", "AI Engineering", "Inference", "GPU", "Scaling"],
    accent: "orange",
  },
  {
    slug: "rate-limiting-algorithms",
    title: "Rate limiting algorithms: token bucket to sliding window",
    summary:
      "How the five classic rate limiting algorithms remember usage, and what that choice costs in accuracy, memory, and burstiness: fixed window, sliding log, sliding window counter, token bucket, and leaky bucket with GCRA. Then the distributed version with an atomic Redis Lua script, fail-open versus fail-closed, cheaper approximations, the 429 and RateLimit headers to return, and a decision guide for rolling limits out safely.",
    date: "2026-12-14",
    displayDate: "Dec 14, 2026",
    tags: ["System Design", "Rate Limiting", "APIs", "Redis", "Scaling"],
    accent: "purple",
  },
  {
    slug: "attention-and-transformers-for-engineers",
    title: "Attention and transformers, explained for engineers",
    summary:
      "An intuition-first walk through the transformer: queries, keys, and values as a soft dictionary lookup, the causal mask, multi-head and grouped-query attention, how position gets injected with absolute embeddings and RoPE, and the residual block that stacks into a decoder-only model. Includes back-of-the-envelope math for parameters, compute per token, and KV cache memory, plus why the architecture scaled and where it strains.",
    date: "2026-12-13",
    displayDate: "Dec 13, 2026",
    tags: ["LLM", "AI Engineering", "Transformers", "Deep Learning"],
    accent: "green",
  },
  {
    slug: "consistent-hashing",
    title: "Consistent hashing, explained with pictures",
    summary:
      "Why hash(key) mod N falls apart the moment you add or lose a server, and how consistent hashing limits the damage to about 1/N of keys. Covers the hash ring, virtual nodes for balance and weighting, replica placement, rendezvous hashing, fixed hash slots, jump hash and bounded loads, with diagrams, a worked rebalancing example, the failure modes it does not solve, and a guide for picking a scheme.",
    date: "2026-12-12",
    displayDate: "Dec 12, 2026",
    tags: ["System Design", "Distributed Systems", "Scaling", "Caching"],
    accent: "pink",
  },
  {
    slug: "how-llm-tokenization-works",
    title: "How LLM tokenization actually works",
    summary:
      "A language model never sees your text, only integers chosen by a tokenizer. This walks through why tokens are not words, how byte pair encoding learns its vocabulary and encodes new strings, how WordPiece, Unigram, and SentencePiece differ, and how token counts drive cost, context limits, and latency. It covers the multilingual token tax, failure modes like counting letters and digit arithmetic, and a practical checklist for budgeting tokens in production.",
    date: "2026-12-11",
    displayDate: "Dec 11, 2026",
    tags: ["LLM", "AI Engineering", "Tokenization", "NLP"],
    accent: "yellow",
  },
  {
    slug: "realtime-web-communication",
    title: "Real-time on the web: WebSockets, polling, and SSE",
    summary:
      "HTTP only speaks when spoken to, and every live feature on the web is a workaround for that. A field guide to the four real-time transports - short polling, long polling, Server-Sent Events, and WebSockets - with sequence diagrams for how each one works, the costs they push onto your servers, the fan-out and resume problems that bite at scale, and a decision guide for picking one.",
    date: "2026-08-31",
    displayDate: "Aug 31, 2026",
    tags: ["System Design", "WebSockets", "SSE", "Real-time", "Scaling"],
    accent: "blue",
  },
  {
    slug: "understanding-rpc-and-how-mcp-uses-rpc",
    title: "Understanding RPC and how MCP uses RPC",
    summary:
      "RPC makes a network call look like a local function call: stubs, IDLs, marshalling, and strong contracts. This walks the general RPC picture, then shows exactly where MCP sits inside it - JSON-RPC 2.0 on the wire, a small fixed method catalog, the initialize handshake, stdio and HTTP transports, and tool schemas discovered at runtime instead of code-generated.",
    date: "2026-08-31",
    displayDate: "Aug 31, 2026",
    tags: ["RPC", "MCP", "JSON-RPC", "Protocols", "AI Engineering"],
    accent: "green",
  },
  {
    slug: "production-grade-rag-system-dos-and-donts",
    title: "Production Grade RAG System: Dos and Don'ts",
    summary:
      "What separates a RAG demo from a RAG system that survives production: structure-aware ingestion, hybrid retrieval with reranking, enforced grounding and abstention, a golden evaluation set that gates every release, full-trace observability, and access control at retrieval time. A dos-and-don'ts field guide with the architecture and failure modes.",
    date: "2026-08-31",
    displayDate: "Aug 31, 2026",
    tags: ["RAG", "LLM", "Retrieval", "Evaluation", "Production", "AI Engineering"],
    accent: "purple",
  },
  {
    slug: "monitoring-outages-sre",
    title: "Monitoring outages: site reliability engineering in system design",
    summary:
      "Outage monitoring as a system-design problem: why microservices break visibility, the four golden signals, SLIs / SLOs / error budgets, layered detection (health checks, heartbeats, multi-region synthetics, RUM), symptom-based burn-rate alerting, incident response roles, blameless postmortems, meta-monitoring, and build versus buy.",
    date: "2026-08-31",
    displayDate: "Aug 31, 2026",
    tags: ["SRE", "Observability", "Monitoring", "System Design", "Incident Response"],
    accent: "orange",
  },
  {
    slug: "ai-system-design-interviews-2026",
    title: "How to approach AI system design interviews in 2026",
    summary:
      "AI system design interviews are not a test of how many tools you can name - they test whether your architecture falls out of the numbers. A five-move method distilled from a live-solve talk: scope with clarifying questions, do the back-of-the-envelope math (QPS, tokens, cost, latency), climb the escalation ladder only as far as requirements push, draw the reference architecture that covers 80% of answers, then defend it. Includes a full worked solve of \"design an AI support assistant for a bank\" and the 45-minute time budget.",
    date: "2026-08-31",
    displayDate: "Aug 31, 2026",
    tags: ["AI System Design", "LLM", "System Design Interview", "RAG", "AI Engineering"],
    accent: "pink",
  },
  {
    slug: "vibecode-like-a-pro",
    title: "No BS guide to code with AI in 2026",
    summary:
      "A field guide distilled from 100+ YouTube talks, long-form articles, and discussion forums on going from idea to prototype to production with AI in 2026: the stages, the skills that matter, when to write tests, how to work inside an unfamiliar codebase, and a full idea-to-ship runbook.",
    date: "2026-08-29",
    displayDate: "Aug 29, 2026",
    tags: ["AI Engineering", "Vibe Coding", "Claude Code", "Testing", "Playbook"],
    accent: "yellow",
  },
]

function readingMinutes(text: string): number {
  const words = text.trim().split(/\s+/).length
  return Math.max(1, Math.round(words / 220))
}

export function getAllBlogs(): BlogMeta[] {
  return posts
}

export function getBlogSlugs(): string[] {
  return posts.map((p) => p.slug)
}

export function getBlogBySlug(slug: string): Blog | null {
  const meta = posts.find((p) => p.slug === slug)
  if (!meta) return null
  const content = readFileSync(join(CONTENT_DIR, `${slug}.md`), "utf8")
  return { ...meta, content, readingMinutes: readingMinutes(content) }
}
