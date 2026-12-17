## 1. TL;DR

Serving an LLM well is a scheduling problem wrapped around a memory problem.

Decode, the phase that produces output tokens, is limited by memory bandwidth.
Each step reads all the model weights to produce one token per sequence.
Batching many sequences into one step reuses those weight reads, so batching is where almost all serving throughput comes from.

The way you batch matters:

- Static batching waits for a group of requests, runs them together, and returns when the longest one finishes. Short requests sit idle and new ones wait.
- Dynamic batching forms batches on a timer or size threshold. Better arrival handling, same idle-slot problem.
- Continuous batching re-forms the batch at every decode step. Finished sequences leave immediately and waiting ones join, so the GPU stays full.

Continuous batching needs flexible memory, because sequences of different lengths come and go every step.
PagedAttention provides it: the KV cache is split into fixed-size blocks, each sequence has a table mapping its tokens to blocks, and memory is allocated a block at a time.
Waste drops to under one block per sequence, and identical prefixes can share blocks.

The metrics to track:

- TTFT, time to first token: queueing plus prefill. What users feel as "it started responding".
- TPOT, time per output token: the decode step time. What users feel as streaming speed.
- Throughput: output tokens per second per GPU. What you pay for.
- Goodput: requests per second that meet both TTFT and TPOT targets. What actually matters.

Checklist:

- Use an engine with continuous batching and paged KV memory. Do not build your own.
- Set latency targets for TTFT and TPOT first, then push batch size as high as those targets allow.
- Enable chunked prefill so long prompts do not freeze everyone's streaming.
- Enable prefix caching and keep system prompts stable.
- Cap max context and max output per route.

## 2. The metrics that define good serving

Before batching, get the vocabulary straight.
A single request goes through queueing, prefill, and a series of decode steps.

This sequence shows where each metric comes from.

```mermaid
sequenceDiagram
    participant U as User
    participant S as Scheduler
    participant G as GPU
    U->>S: request arrives
    Note over S: queue wait
    S->>G: prefill prompt
    G-->>U: first token, TTFT ends here
    loop each decode step
        S->>G: decode step with batch
        G-->>U: next token, one TPOT
    end
    G-->>U: done, end-to-end latency
```

End-to-end latency is roughly TTFT plus TPOT times the number of output tokens minus one.

The trade-off in one sentence: bigger batches raise throughput and also raise TPOT, because each step does more work.
Long prompts arriving raise TTFT for themselves and, unless handled carefully, raise TPOT for everyone else.

Goodput ties it together.
If your target is TTFT under 1 second and TPOT under 50 ms, a configuration that serves 100 requests per second with half of them missing the targets has a goodput of 50.
Optimizing raw throughput without latency targets usually produces a system that is cheap and unusable.

### A back-of-the-envelope example

Say decoding one step for one sequence takes 20 ms on your setup, and decoding one step for 32 sequences takes 30 ms, because the weight reads are shared and the extra cost is mostly KV cache reads and a bit more compute.
These are illustrative numbers, not a benchmark.

- Batch of 1: 1 token per 20 ms, so 50 tokens per second, TPOT 20 ms.
- Batch of 32: 32 tokens per 30 ms, so about 1,070 tokens per second, TPOT 30 ms.

Throughput went up more than 20 times and each user's streaming slowed by half.
That shape, big throughput gains for modest latency cost, is why every serving engine batches as aggressively as memory and latency targets allow.

## 3. Static and dynamic batching

The obvious approach is borrowed from classic model serving: collect N requests, run them as a batch, return the results.

For LLMs this wastes a lot.

- Requests produce different numbers of output tokens. A batch runs until its longest member finishes, and sequences that finish early sit in the batch doing nothing.
- New requests that arrive mid-batch wait for the whole batch to finish before they even start.
- Sequences are padded to a common length, so compute is spent on padding.

Dynamic batching improves the arrival side.
Instead of waiting for exactly N requests, it launches a batch after a short timeout or when a size cap is hit.
That helps under light load, but the batch is still fixed once it starts, so early finishers still waste their slots.

The underlying mistake is scheduling at the request level when the work happens at the token level.

## 4. Continuous batching

Continuous batching, also called iteration-level scheduling or in-flight batching, makes the scheduling decision at every decode step.

At each step:

- Sequences that emitted an end token or hit their length limit are removed and their memory is freed.
- Waiting requests are admitted if there is memory and token budget for them.
- The step runs on whatever set of sequences is currently active.

Compare the two shapes.
In the static chain, slots go idle until the slowest request finishes.
In the continuous loop, a freed slot is refilled on the very next step.

```mermaid
flowchart TD
    S1["Static: 4 start together"] --> S2["2 finish, slots idle"]
    S2 --> S3["New work waits for slowest"]
    C1["Continuous: 4 running"] --> C2["1 finishes, slot freed"]
    C2 --> C3["Next step, new one joins"]
    C3 --> C1
```

The result is higher GPU utilization and much lower queueing delay, especially when output lengths vary widely, which for chat and agent workloads they always do.

Making it work requires two things that classic batching did not need.

First, the attention kernel must handle a batch where every sequence has a different length and a different amount of cached context.
Modern engines flatten the batch into one long list of tokens with per-sequence boundaries, instead of padding everyone to the same length.

Second, memory must be allocated and freed at a fine grain, because sequences join, grow, and leave every step.
That is the problem PagedAttention solves.

## 5. PagedAttention: virtual memory for the KV cache

Every active sequence needs its KV cache: the keys and values for each previous token, in every layer.
That cache is large, often hundreds of kilobytes per token, and it grows by one token per decode step.

The naive approach reserves a contiguous region per sequence sized for its maximum possible length.
This wastes memory three ways:

- Reservation: a request allowed 4,000 output tokens that stops at 200 held space for 3,800 tokens it never used.
- Internal fragmentation: space inside a reservation that is unused right now.
- External fragmentation: gaps between reservations too small for a new sequence.

PagedAttention, introduced by the vLLM project, borrows the operating system's answer.
Split the cache into fixed-size blocks of a small number of tokens, say 16.
Give each sequence a block table that maps its logical blocks (tokens 0 to 15, 16 to 31, and so on) to physical blocks anywhere in GPU memory.
Allocate a new physical block only when a sequence fills its last one.

Follow one sequence's logical blocks to wherever they physically live.

```mermaid
flowchart TD
    subgraph seq ["Sequence A block table"]
        L0["Tokens 0 to 15"]
        L1["Tokens 16 to 31"]
        L2["Tokens 32 to 40"]
    end
    L0 --> P7["Physical block 7"]
    L1 --> P2["Physical block 2"]
    L2 --> P9["Physical block 9, partly full"]
```

The attention kernel reads keys and values through the block table instead of from one contiguous array.
That costs a little indirection and requires custom kernels, and in return:

- Waste is at most one partially filled block per sequence.
- No reservation for maximum length is needed.
- Any free block can serve any sequence, so fragmentation disappears.
- More sequences fit in the same memory, so batches are bigger and throughput rises.

### Sharing blocks

Blocks also make sharing cheap.
If two sequences have the same prefix, their block tables can point at the same physical blocks, with a reference count on each block.

Look at two requests with the same system prompt: the prefix blocks are stored once.

```mermaid
flowchart TD
    A["Request A"] --> P1["Shared prefix block 1"]
    B["Request B"] --> P1
    P1 --> P2["Shared prefix block 2"]
    P2 --> A3["A's own block"]
    P2 --> B3["B's own block"]
```

This is used in three places:

- Prefix caching: blocks for a common system prompt or document are kept after a request finishes and reused by later requests, keyed by a hash of their token contents. Later requests skip prefill for that part entirely.
- Parallel sampling: generating several completions for one prompt shares the prompt blocks across all of them.
- Beam search: beams share their common history, and a block is copied only when a beam needs to write to a shared one, which is copy-on-write.

Some engines organize cached prefixes as a tree so that any request can find the longest cached prefix of its prompt, which helps workloads with many partially overlapping prompts such as multi-turn chat and agents.

## 6. Inside the scheduler

A serving engine's scheduler runs once per step.
Its job is to pick which sequences run, how many tokens each contributes, and what to do when memory runs out.

This is a simplified version of the loop.

```mermaid
flowchart TD
    A["Start of step"] --> B["Drop finished sequences"]
    B --> C{"Free blocks for waiting?"}
    C -->|"yes"| D["Admit, within token budget"]
    C -->|"no"| E{"Running ones need blocks?"}
    D --> E
    E -->|"yes, none free"| F["Preempt lowest priority"]
    E -->|"no"| G["Run one forward pass"]
    F --> G
    G --> A
```

### Admission and token budgets

Each step has a budget, typically a maximum number of tokens processed and a maximum number of sequences.
Decode sequences each cost one token.
A newly admitted prompt costs its full prompt length in prefill.
Admitting one 8,000-token prompt can consume the budget of hundreds of decode steps.

### Prefill interference and chunked prefill

If a long prompt is prefilled in a single step, that step takes much longer than a normal decode step.
Every user who is currently streaming sees a pause.
TPOT spikes for everyone because one new user arrived.

Chunked prefill fixes this by splitting a long prompt into chunks and processing one chunk per step alongside the ongoing decodes.
Steps stay roughly uniform in length, so streaming stays smooth, at the cost of a somewhat longer TTFT for the long prompt.
The chunk size is the knob between TTFT for new requests and TPOT for existing ones.

### Disaggregated prefill and decode

A further step is to run prefill and decode on separate pools of GPUs.
Prefill is compute-bound and decode is memory-bandwidth-bound, so they benefit from different batch shapes and sometimes different hardware.
After prefill, the KV cache is transferred to a decode worker.
This removes interference entirely but adds the cost and complexity of moving large caches between machines, and it pays off mostly at larger scale.

### Preemption

Continuous batching admits work optimistically, because it does not know how long each output will be.
When running sequences need new blocks and none are free, the scheduler must evict someone.

- Swap: copy the victim's blocks to CPU memory and bring them back later.
- Recompute: drop the victim's blocks and re-run prefill over its prompt plus the tokens generated so far when it resumes.

Recompute is often cheaper for short sequences, because prefill is fast and parallel.
Swapping wins for long ones.
Either way, preemption is a sign that you are admitting more than memory can hold, and a high preemption rate wastes work.

## 7. Throughput versus latency, in practice

The knobs you will actually turn on a serving engine map directly to the ideas above.

| Knob | Raises | Lowers | Watch |
|---|---|---|---|
| Max sequences per step | throughput | TPOT gets worse | TPOT p95 |
| Max tokens per step | prefill speed | step time grows | TTFT and TPOT together |
| Prefill chunk size | TTFT for long prompts | smoothness for others | TPOT spikes |
| GPU memory for KV cache | batch size | headroom for spikes | out-of-memory errors |
| Prefix caching | TTFT and memory reuse | nothing much | hit ratio |
| Max context and output | flexibility | admissible batch size | preemptions |

A few patterns hold for most workloads:

- Chat with streaming: users care about TTFT and TPOT. Keep batch sizes moderate, enable chunked prefill, and protect TPOT.
- Offline batch jobs: nobody is watching tokens stream. Push batch size to the memory limit and maximize throughput.
- Long-document question answering: prefill dominates. Prefix caching of the document across questions is the biggest single win.
- Agents and tool loops: many short turns with long shared histories. Prefix caching and fast TTFT matter more than raw throughput.

Mixing interactive and batch traffic on the same GPUs is tempting and usually goes badly.
Either separate them, or use priorities so interactive requests can preempt batch work.

## 8. What I would do

For a team standing up LLM serving:

- Pick an established engine that implements continuous batching, paged KV memory, chunked prefill, and prefix caching. vLLM, SGLang, TensorRT-LLM, and Hugging Face TGI are the commonly used open options, and their feature sets keep moving, so check current docs.
- Write down TTFT and TPOT targets per route before load testing.
- Load test with realistic prompt and output length distributions, not a fixed length. The variance is what breaks naive setups.
- Increase max concurrent sequences until TPOT p95 hits its target, then back off a little for headroom.
- Turn on chunked prefill and tune chunk size until long prompts no longer cause visible streaming stalls.
- Keep system prompts and tool definitions byte-for-byte stable so prefix caching hits.
- Cap max output tokens per route so a runaway generation cannot hold memory for minutes.
- Monitor queue depth, batch size, KV cache utilization, prefix cache hit ratio, preemptions, TTFT, and TPOT on one dashboard.

Do and do not:

| Do | Do not |
|---|---|
| Measure goodput against latency targets | Optimize raw tokens per second alone |
| Test with realistic length variance | Benchmark with one fixed prompt length |
| Keep prefixes stable for caching | Put timestamps at the top of prompts |
| Separate interactive and batch traffic | Let batch jobs starve chat users |
| Watch preemption rate | Over-admit and recompute constantly |

Continuous batching keeps the GPU busy and PagedAttention keeps its memory dense, and between the two of them most of the gap between a demo server and a production one is closed.
