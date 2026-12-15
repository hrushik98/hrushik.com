## 1. TL;DR

An LLM generates text one token at a time, and every new token needs to attend to every token before it.
The KV cache stores the attention keys and values of all previous tokens so the model does not recompute them on every step.

That cache is the single biggest reason LLM serving is a memory problem:

- Its size grows linearly with context length and linearly with the number of concurrent sequences.
- Every decode step reads all the model weights plus the whole cache for each sequence in the batch.
- Decode does very little arithmetic per byte read, so it is limited by memory bandwidth, not compute.

Two phases behave completely differently:

- Prefill processes the whole prompt in one parallel pass. It is compute-bound and builds the cache.
- Decode produces one token per step per sequence. It is memory-bandwidth-bound and appends to the cache.

The core formula, per token:

```
KV bytes per token = 2 x layers x kv_heads x head_dim x bytes_per_value
```

The core tension: GPU memory left after the weights is shared between "more sequences at once" (higher throughput) and "longer contexts per sequence".
Every token of context one user holds is memory another user cannot use.

Levers, roughly in order of impact:

- Fewer KV heads through grouped-query or multi-query attention, chosen at model design time.
- Paged allocation so the cache does not waste memory on fragmentation and over-reservation.
- Prefix caching so shared system prompts are stored once.
- Lower-precision cache values, such as 8-bit instead of 16-bit.
- Bounded attention windows or eviction for very long contexts.

## 2. Why a cache exists at all

A decoder-only transformer predicts the next token from all the tokens so far.
In each layer, each token's vector is projected into a query, a key, and a value.
The new token's query is compared with the keys of every earlier token, and the resulting weights mix their values.

Here is the observation that makes caching possible.
Because of the causal mask, a token's key and value in a given layer depend only on that token and the tokens before it.
Adding token 101 never changes the keys and values computed for tokens 1 through 100.

So without a cache, step n would recompute keys and values for all n previous tokens, in every layer, only to get the same numbers as last time.
Generating 1,000 tokens would redo the work for roughly half a million token positions.
With a cache, each step computes keys and values for exactly one new token and reads the rest from memory.

The queries are not cached.
Only the newest token's query is ever needed, because earlier tokens' outputs were already produced.

This is the trade: recomputation is replaced with storage.
The rest of this post is about the bill for that storage.

## 3. Prefill and decode

A request goes through two phases that stress the hardware in opposite ways.

Watch where the cache is written and where it is read.

```mermaid
sequenceDiagram
    participant U as User
    participant E as Engine
    participant K as KV cache
    U->>E: prompt of 2,000 tokens
    E->>E: prefill, all tokens in parallel
    E->>K: write K and V for 2,000 tokens
    E-->>U: first token
    loop each output token
        E->>K: read all cached K and V
        E->>E: one forward pass, one token
        E->>K: append K and V for it
        E-->>U: next token
    end
```

### Prefill

Prefill processes the entire prompt at once.
Each weight matrix is multiplied against thousands of token vectors in one go, which is a large matrix-matrix multiply.
The GPU does a lot of arithmetic for every byte of weights it loads, so prefill is compute-bound.
Its duration grows with prompt length and determines time to first token.

### Decode

Decode generates one token per step for each sequence.
For a single sequence, each weight matrix multiplies one vector.
The GPU must still stream every weight from memory to do a tiny amount of math with it.
It also has to read the full KV cache of that sequence, in every layer, to compute attention.

A rough per-step lower bound for one sequence is:

```
step time >= (weight bytes + this sequence's KV bytes) / memory bandwidth
```

Say a 7B-parameter model in 16-bit weights, about 14 GB, on a GPU with a few TB/s of memory bandwidth.
Just reading the weights takes several milliseconds per step, which caps a single stream at a few hundred tokens per second at best, no matter how many FLOPs the chip has.
These are illustrative round numbers, not a benchmark.

Batching is how you escape that bound.
If 32 sequences decode together, the weights are read once per step and used 32 times.
But each sequence's KV cache is its own, so cache reads scale with the batch.
At long contexts the cache can outweigh the weights, and batching stops helping as much.

## 4. What exactly is stored

For every token, in every layer, for every key-value head, the cache holds one key vector and one value vector, each of length head_dim.

The tree below shows the shape for one sequence.
Multiply down the branches and you get the size.

```mermaid
flowchart TD
    S["One sequence"] --> L1["Layer 1"]
    S --> L2["Layer ..."]
    S --> L3["Layer L"]
    L1 --> H1["KV head 1"]
    L1 --> H2["KV head ..."]
    H1 --> T["One K and one V per token"]
    T --> D["Each of length head_dim"]
```

So the size per token is:

```
2 (K and V) x layers x kv_heads x head_dim x bytes_per_value
```

And the size per sequence is that times the number of tokens in the sequence, prompt plus output so far.

### Worked examples

Take a 7B-class shape with full multi-head attention: 32 layers, 32 KV heads, head_dim 128, 16-bit values (2 bytes).

- Per token: 2 x 32 x 32 x 128 x 2 = 524,288 bytes, about 0.5 MB.
- A 4,000-token conversation: about 2 GB.
- A 32,000-token document: about 16 GB, more than the 16-bit weights of the model itself.

Now a 70B-class shape with grouped-query attention: 80 layers, 8 KV heads, head_dim 128, 16-bit values.

- Per token: 2 x 80 x 8 x 128 x 2 = 327,680 bytes, about 0.31 MB.
- A 4,000-token conversation: about 1.3 GB.

The bigger model has a smaller cache per token, because it shares keys and values across groups of query heads.
That is a design choice made when the model was trained, and it matters as much for serving cost as parameter count does.

| Shape | Layers | KV heads | Per token | 4k tokens | 32k tokens |
|---|---|---|---|---|---|
| 7B-class, full MHA | 32 | 32 | ~0.5 MB | ~2 GB | ~16 GB |
| 70B-class, GQA | 80 | 8 | ~0.31 MB | ~1.3 GB | ~10 GB |
| Same 70B, 8-bit cache | 80 | 8 | ~0.16 MB | ~0.65 GB | ~5 GB |

## 5. Batch size and context length fight over memory

GPU memory during serving holds three things: the weights, the KV cache, and working memory for activations and kernels.
Weights are fixed.
Working memory is modest.
Everything else is the cache, and it is shared by all concurrent sequences.

Follow the budget down: what is left after the weights gets split between how many sequences you run and how long each one is.

```mermaid
flowchart TD
    G["GPU memory"] --> W["Weights"]
    G --> A["Overhead"]
    G --> C["KV cache pool"]
    C --> B["Batch size"]
    C --> X["Context length"]
    B --> T["Throughput"]
    X --> Q["Context per user"]
```

The constraint is roughly:

```
concurrent sequences x tokens per sequence x KV bytes per token <= cache pool
```

### A back-of-the-envelope budget

Say an 80 GB GPU serving the 7B-class model above with 16-bit weights.
Round numbers for illustration:

- Weights: about 14 GB.
- Activations and runtime overhead: call it 6 GB.
- Cache pool: about 60 GB.
- At 0.5 MB per token, the pool holds about 120,000 tokens in total.

Now spend those tokens:

- 30 sequences of 4,000 tokens each.
- Or about 4 sequences of 32,000 tokens.
- Or 1 sequence of 120,000 tokens, if the model even supports it.

Throughput in decode comes mainly from batching, because each step reads the weights once for the whole batch.
Cut the batch from 30 to 4 to support long contexts and your tokens per second per GPU drops sharply, while the cost of the GPU stays the same.
That is why long-context requests are priced higher and why serving teams obsess over cache efficiency.

Two more effects make it worse in practice:

- Sequences grow as they decode. A request that starts at 2,000 tokens might end at 6,000. The scheduler must either reserve space for the maximum up front or risk running out mid-generation.
- Lengths vary wildly. Reserving the maximum for every request wastes most of the pool on space that is never used.

Both are scheduling and allocation problems, which is where paged allocation comes in later.

## 6. MQA and GQA: shrinking the cache at the source

The most effective way to reduce the cache is to store fewer key-value heads.

In standard multi-head attention, each query head has its own key and value head.
Multi-query attention (MQA) keeps many query heads but shares one key and one value head across all of them.
Grouped-query attention (GQA) sits between the two: query heads are split into groups, and each group shares one key-value head.

This diagram shows 8 query heads under GQA with 2 KV heads.
Each KV head serves a group of 4 query heads.

```mermaid
flowchart TD
    Q1["Query heads 1 to 4"] --> K1["KV head A"]
    Q2["Query heads 5 to 8"] --> K2["KV head B"]
    K1 --> C1["Cached K and V, A"]
    K2 --> C2["Cached K and V, B"]
```

With full multi-head attention, that layer would cache 8 KV heads.
With GQA it caches 2, a 4x reduction.
With MQA it would cache 1, an 8x reduction.

| Variant | KV heads | Cache size | Quality |
|---|---|---|---|
| Multi-head (MHA) | same as query heads | largest | baseline |
| Grouped-query (GQA) | a few groups | divided by group size | close to MHA |
| Multi-query (MQA) | 1 | smallest | can drop more |

GQA became the common choice for large open models because it recovers most of the memory savings of MQA with quality close to full multi-head attention.
Some recent models go further and compress keys and values into a smaller latent vector per token, then expand them when needed, trading a bit of extra compute for a much smaller cache.

The important point for engineers: this is decided at training time.
You cannot switch a deployed model from MHA to GQA with a config flag.
When choosing between models for a long-context, high-concurrency product, read the KV head count on the model card, not just the parameter count.

## 7. Other levers you control at serving time

### Paged allocation

Naive servers allocate one contiguous block per sequence sized for its maximum length.
Most of that block is never used, and the gaps between blocks fragment memory.
Paged allocation splits the cache into fixed-size blocks of a few tokens each, hands them out as a sequence grows, and keeps a per-sequence table mapping logical positions to physical blocks, much like virtual memory in an operating system.
Waste drops to at most one partial block per sequence, which means more sequences fit in the same pool.

### Prefix caching

Many requests share a prefix: the same system prompt, the same tool definitions, the same few-shot examples, or the same long document being asked about repeatedly.
The cached keys and values for an identical prefix are identical, so the engine can compute them once and share the blocks across requests.
This saves prefill compute and cache memory at the same time.
Hosted APIs expose this as prompt caching, which is why keeping your prompt prefix byte-for-byte stable pays off.

### Lower-precision cache

Storing keys and values in 8-bit formats instead of 16-bit halves the cache, which doubles the tokens that fit.
Quality impact is usually small but model-dependent, so evaluate on your own tasks before rolling it out.
Weight quantization and cache quantization are separate choices and can be combined.

### Bounded windows and eviction

Some models use sliding-window attention in some or all layers, where each token only attends to the last few thousand tokens.
The cache for those layers stops growing beyond the window.
Other techniques evict tokens judged unimportant, or keep a few initial tokens plus a recent window.
These save memory but change what the model can see, so treat them as model behavior changes that need evaluation, not free optimizations.

### Offloading

Cold caches, such as a paused conversation, can be moved to CPU memory or fast storage and brought back when the user returns.
This trades transfer time for GPU capacity, and it works best for prefixes that are reused often enough to justify keeping them somewhere.

## 8. What this means when you build on LLMs

Even if you never run a GPU, the KV cache shapes your bill and your latency.

- Long prompts are not just more input tokens. They occupy cache memory for the entire generation, which limits how many requests a provider can batch.
- Prompt caching discounts exist because shared prefixes save the provider real memory and compute. Put stable content first and variable content last.
- Time to first token tracks prompt length, because prefill must finish before output begins.
- Time per output token tracks model size, context length, and how busy the server is, because decode reads weights and cache on every step.
- Long-context models that "support" a huge window are expensive to actually fill. Retrieve and trim instead of stuffing everything in.

If you do run your own inference:

- Compute KV bytes per token for every candidate model before choosing hardware.
- Size the cache pool as GPU memory minus weights minus a safety margin, then divide by your expected tokens per sequence to estimate batch size.
- Use an engine with paged cache allocation and prefix caching.
- Cap max context and max output length per route so one request cannot eat the pool.
- Track cache utilization, preemptions or evictions, and batch size alongside latency.

## 9. Quick reference

The checklist I would use when planning capacity:

- Model shape: layers, KV heads, head_dim, and value precision.
- KV bytes per token from the formula, written down.
- Typical and p95 prompt plus output length per request.
- Target concurrency per GPU.
- Cache needed: concurrency x p95 tokens x bytes per token, plus margin.
- Fits in memory left after weights? If not: fewer sequences per GPU, a model with fewer KV heads, an 8-bit cache, or more GPUs.

| Lever | Saves | Cost |
|---|---|---|
| GQA or MQA model | KV memory by group factor | chosen at training time |
| Paged allocation | fragmentation waste | engine support |
| Prefix caching | prefill compute and memory | needs stable prefixes |
| 8-bit cache | half the KV memory | small, model-dependent quality risk |
| Sliding window or eviction | unbounded growth | changes what the model sees |
| Shorter prompts | everything | product and retrieval work |

Inference speed is mostly a question of how many bytes you move per token, and the KV cache is the part of that number that grows with every token your users send.
