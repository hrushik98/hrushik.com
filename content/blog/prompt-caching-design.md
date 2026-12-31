## 1. TL;DR

Prompt caching lets a model provider skip recomputing the part of your prompt it has already seen.
It works on prefixes only.
The cache hits on the longest run of tokens, from the very first token, that exactly matches a prompt it processed recently.

That one rule drives every design decision:

- Put the stable content first and the changing content last.
- Anything that changes near the top of the prompt invalidates everything below it.
- Treat the prompt like an append-only log, not a template you re-render from scratch each call.

Default layout, top to bottom:

- Tool definitions, sorted and serialized deterministically.
- System prompt with no timestamps, no user names, no request IDs.
- Large shared context: documents, examples, codebase summaries.
- Conversation history, appended and never rewritten.
- The new user turn, plus anything volatile like the current time.

Rules of thumb:

- If a busy path with a long shared prefix shows a low cache hit rate, assume a bug in your prompt layout before blaming the provider.
- Cache reads are much cheaper and faster than fresh input, so a well-ordered prompt can cut input cost and time-to-first-token sharply on long prompts.
- Caches expire after minutes of inactivity, so low-traffic paths may never get warm.

Checklist:

- No dynamic values in the system prompt or tool list.
- Tool and JSON key order is deterministic.
- History is appended, not edited, summarized, or reordered on every turn.
- You log cached-token counts per request and alert when the hit rate drops.

## 2. What is actually being cached

A transformer processes a prompt in two phases.
Prefill runs the whole input through the model and produces a key and value vector for every token at every layer.
Decode then generates output tokens one at a time, attending over those stored keys and values.

The stored vectors are the KV cache.
For a long prompt, prefill is the expensive part.
It is where most of your time-to-first-token goes, and it is what you pay for as input tokens.

The key property is that the KV entries for token N depend only on tokens 1 through N.
They do not depend on anything that comes after.
So if two requests share the first 20,000 tokens exactly, the KV entries for those 20,000 tokens are identical, and the server can reuse them instead of recomputing.

That is prefix caching.
It is not a semantic cache.
It does not care that two prompts mean the same thing.
It only cares that the leading tokens are byte-for-byte, token-for-token identical.

Look at how two requests share work when their prefixes match and then diverge.

```mermaid
flowchart TD
    R1["Request 1 tokens"] --> P["Shared prefix: tools, system, docs"]
    R2["Request 2 tokens"] --> P
    P --> K[("Stored KV blocks")]
    K --> D1["Request 1 suffix: question A"]
    K --> D2["Request 2 suffix: question B"]
    D1 --> C1["Compute only the suffix"]
    D2 --> C2["Compute only the suffix"]
```

Both requests reuse the stored KV blocks for the shared prefix.
Only the tokens after the point of divergence get computed fresh.
The longer the shared prefix and the shorter the unique suffix, the bigger the win.

### How servers store it

Self-hosted inference engines like vLLM and SGLang implement this by chopping the KV cache into fixed-size blocks of tokens and hashing each block together with everything before it.
A new request walks its blocks from the start, looks up each hash, and stops at the first miss.
Everything up to that miss is reused.

Hosted APIs do something similar behind the scenes, with two practical differences:

- Caching only kicks in above a minimum prompt length, usually around a thousand tokens.
- Cached prefixes live for a short time, typically minutes, and the timer resets on each hit.

Some providers cache automatically.
Others make you mark the cache boundary explicitly with a breakpoint in the request.
Either way, the prefix rule is the same.

## 3. What invalidates a cache

Since the match is exact and prefix-based, the failure mode is always the same: something early in the prompt changed.
Here is a non-exhaustive list of the usual suspects.

- A timestamp in the system prompt. "Current time: 14:03:22" changes every second and kills the cache for every request.
- Per-user data at the top. Putting the user's name or plan tier in the first paragraph means each user has their own prefix, so nothing is shared across users.
- Non-deterministic serialization. A JSON object built from a hash map can emit keys in a different order on each call. Same meaning, different tokens.
- Tool list changes. Adding, removing, or reordering a tool changes the very top of the prompt on most APIs, because tools are rendered first.
- Rewriting history. Summarizing old turns, trimming the middle of the conversation, or editing an earlier message changes tokens that everything after depends on.
- Switching models or model versions. Caches are per model.
- Changing request settings that the provider renders into the prompt. On some APIs, toggling features like extended reasoning or forced tool choice changes the hidden prefix and drops part of the cache.
- Whitespace. A trailing space or a changed newline in a template is a different token sequence.

The diagram shows why position matters so much.
Follow what happens when a single token changes at different depths.

```mermaid
flowchart TD
    A["Tools"] --> B["System prompt"]
    B --> C["Shared documents"]
    C --> D["History"]
    D --> E["New user turn"]
    X["Change in system prompt"] -->|"invalidates"| B
    B -->|"and everything after"| C
    Y["Change in new turn"] -->|"invalidates only"| E
```

A change in the system prompt throws away the cached system prompt, the documents, and the history.
A change in the new user turn throws away nothing you could have reused anyway.
This is the whole design principle in one picture.

## 4. Ordering static versus dynamic content

Sort everything you put in a prompt by how often it changes, then lay it out from least volatile to most volatile.

| Layer | Changes | Where it goes |
|---|---|---|
| Tool definitions | per deploy | top |
| System instructions | per deploy | right after tools |
| Few-shot examples | per deploy | after instructions |
| Org or tenant context | per tenant, rarely | middle |
| Retrieved documents | per query or session | after shared context |
| Conversation history | appended each turn | near the end |
| Current time, request metadata | every call | last |
| New user message | every call | last |

A few specific moves pay off over and over.

### Move volatile facts to the end

The model does not need the current date in the first line to use it.
Put a short block at the end of the user turn: "Context for this request: today is 2026-12-10, user locale is en-IN."
The answer quality is the same and the prefix stays stable.

### Make serialization deterministic

Sort tool definitions by name.
Serialize JSON with sorted keys.
Render templates with fixed whitespace.
Write a unit test that renders the same prompt twice and asserts the bytes are identical.

```python
import json

def render_tools(tools):
    tools = sorted(tools, key=lambda t: t["name"])
    return json.dumps(tools, sort_keys=True, separators=(",", ":"))
```

### Split per-tenant context from per-user context

If tenants share a large knowledge block, put it before anything user-specific.
Then every user in that tenant shares one warm prefix.
If you interleave user details into that block, each user gets a cold one.

### Retrieved documents are a trade-off

RAG chunks usually change per query, so they sit after the stable layers and rarely get cached across users.
That is fine.
What you want is the system prompt and examples cached so you only pay full price for the retrieved part and the question.
If a set of documents is reused across many turns in the same session, keep them in a fixed position in the history so later turns hit them.

## 5. The cost and latency math

Providers price cache reads at a steep discount compared to regular input tokens.
Some also charge a premium to write a prefix into the cache the first time.
The exact multipliers vary by provider and change over time, so plug in your own.
For the example below, assume illustrative numbers: regular input costs 1 unit per token, a cache write costs 1.25 units, and a cache read costs 0.1 units.

Take a support bot with a 20,000-token prefix (tools, instructions, product docs) and a 500-token user question.
Say it gets 1,000 requests in a busy hour, spread evenly enough that the cache never expires.

Without caching:

- 1,000 requests times 20,500 tokens is 20.5 million input-token units.

With caching:

- The first request writes 20,000 tokens at 1.25, which is 25,000 units, plus 500 fresh units.
- The other 999 requests read 20,000 tokens at 0.1, which is 2,000 units each, plus 500 fresh units each.
- That is about 25,500 plus 999 times 2,500, or roughly 2.5 million units.

That is roughly an 8x reduction in input cost on this path, using these assumed multipliers.
Output tokens are unaffected.

Latency follows the same shape.
Prefill time scales with the number of tokens computed fresh.
If 97 percent of the prompt is cached, the server prefills about 3 percent of it, and time-to-first-token drops accordingly.
On long prompts the difference is very noticeable to users.

### When caching costs you money

The write premium is only worth it if the prefix gets read again before it expires.
Back-of-the-envelope break-even, with the assumed numbers above: a write costs 0.25 extra per token, and each read saves 0.9 per token.
One hit inside the TTL more than pays for the write.
Zero hits means you paid 25 percent extra for nothing.

So the cases where caching loses are:

- Prompts that are unique per request and long, where you mark a breakpoint anyway.
- Low-traffic endpoints where requests arrive further apart than the TTL.
- Prompts that churn constantly because of a dynamic value near the top.

Some providers offer a longer TTL at a higher write price.
That makes sense for a large prefix hit a few times an hour, and is wasted on one that is hit every second, because the short TTL keeps refreshing anyway.

## 6. Multi-turn conversations

A chat is the best case for prefix caching, if you treat it as append-only.
Turn N's prompt is turn N-1's prompt plus the assistant's reply plus the new user message.
So turn N's prefix is everything turn N-1 sent, and it should hit.

Watch how the cache boundary walks forward each turn.

```mermaid
sequenceDiagram
    participant App
    participant API as Model API
    App->>API: system + U1 (mark breakpoint)
    API-->>App: A1, wrote prefix to cache
    App->>API: system + U1 + A1 + U2
    API-->>App: A2, read system + U1 from cache
    App->>API: system + U1..A2 + U3
    API-->>App: A3, read through A2 from cache
```

Each request reads everything up to the previous turn from cache and computes only the newest exchange.
On APIs with explicit breakpoints, you move the breakpoint to the end of the latest message on each call.
The previous breakpoint position still matches, so the lookup finds it.

Things that break this:

- Sliding-window trimming. Dropping the oldest turn to stay under a token limit changes the start of the history, so the whole history misses. Trim in large, infrequent chunks instead of one turn at a time.
- Summarizing every turn. Re-summarizing changes tokens on every call. Summarize rarely, and accept one cold request when you do.
- Injecting a fresh "memory" block at the top. Put it after the history or in the latest turn.
- Changing the system prompt mid-conversation, for example to switch persona or mode. Put mode switches in the user turn.

## 7. Agents: where caching matters most

An agent loop is a conversation where most turns are tool calls and tool results.
A single task can run dozens of model calls, and each one resends the entire growing context.
Without caching, input cost grows roughly with the square of the number of steps.
With good caching, each step pays full price only for the new tool result.

Here is the shape of an agent prompt over time.

```mermaid
flowchart TD
    S["Tools and system prompt"] --> T["Task description"]
    T --> S1["Step 1: call and result"]
    S1 --> S2["Step 2: call and result"]
    S2 --> S3["Step 3: call and result"]
    S3 --> N["Next model call"]
    S2 -.->|"cached on step 3"| N
    S3 -.->|"fresh on step 3"| N
```

Everything above the newest tool result was in the previous request, so it should be a cache read.
Only the newest result and the model's newest call are fresh.

Agent-specific rules:

- Never mutate earlier tool results. If you want to shrink a big result, do it when you first append it, not five steps later.
- Keep the tool set stable for the whole run. Dynamically adding and removing tools per step resets the top of the prompt. If you need to restrict tools, keep them all defined and restrict with instructions or validation in your host code.
- Compaction is a deliberate cache reset. When the context gets too large and you summarize it, the next call is cold. Do it rarely and at natural boundaries.
- Sub-agents should share a prefix. If you spawn several workers from the same orchestrator, give them identical tools and system prompts, and put the per-worker instructions at the end. They then share one warm prefix.
- Long-running tools can outlast the TTL. If a tool takes ten minutes, the next model call may be cold. That is fine, just do not be surprised by it in the metrics.

### Routing and locality

A cache lives on specific hardware.
Providers try to route requests with the same prefix to the same machines, but under load, requests can land somewhere cold.
Some APIs accept a hint, like a cache key or user identifier, to improve routing.
If you self-host, use prefix-aware routing in front of your inference replicas, otherwise round-robin spreads one conversation across every replica and each replica builds its own copy.

## 8. Measuring it

You cannot design for cache hits you do not measure.
Every major API returns cached-token counts in the usage block of the response.
Log them per request, tagged with the endpoint and prompt version.

The metrics that matter:

- Cache hit ratio by tokens: cached input tokens divided by total input tokens.
- Cold request rate: fraction of requests with zero cached tokens on a path that should be warm.
- Cache write tokens per hour, if your provider bills them separately.
- Time-to-first-token split by cached and uncached requests.

A sudden drop in hit ratio right after a deploy almost always means someone added a dynamic value to the prefix.
Make it an alert.

A useful debugging trick: render the prompt for two consecutive requests on the same path and diff them.
The first differing byte is where your cache dies.

## 9. What I would do

For a new LLM feature, in order:

1. Write the prompt template with an explicit stable section and an explicit volatile section, and keep them physically separate in code.
2. Make tool and JSON serialization deterministic and add a test that renders twice and compares bytes.
3. Move every timestamp, ID, and user detail into the final user turn.
4. For chat and agents, append only. Trim and compact in rare big steps, never per turn.
5. Add cache breakpoints where the API needs them: after the stable section and at the end of the latest message.
6. Log cached tokens per request from day one and put the hit ratio on a dashboard next to cost.
7. Check traffic against the TTL. If a path is hit less often than the cache lives, do not pay a write premium for it.

Do and don't:

- Do order content by volatility, least volatile first.
- Do treat history as an append-only log.
- Do keep identical prefixes across sub-agents and tenants.
- Don't put the current time, a request ID, or a username in the system prompt.
- Don't reorder or toggle tools per request.
- Don't summarize or trim on every turn.

Prompt caching is free performance that you only get if you design the prompt like a log, with the stable parts first and the changes at the end.
