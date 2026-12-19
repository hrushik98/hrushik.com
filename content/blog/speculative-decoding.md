## 1. TL;DR

LLM decoding produces one token per forward pass, and at small batch sizes each pass is limited by how fast the GPU can read the weights, not by arithmetic.
That leaves compute idle.
Speculative decoding spends that idle compute to get several tokens out of one pass of the big model.

The idea:

- A cheap drafter guesses the next k tokens.
- The big target model checks all k guesses in a single forward pass, which costs about the same as generating one token.
- The longest prefix of guesses the target agrees with is accepted, plus one token from the target itself.
- If the drafter guesses well, you get several tokens for roughly the price of one.

The important property: with the right acceptance rule, the output has exactly the same distribution as sampling from the target model alone.
This is not an approximation or a quality trade-off.
It is a latency optimization that leaves outputs statistically unchanged.

Where drafts come from:

- A small draft model from the same family with the same tokenizer.
- Self-speculation: extra lightweight heads or a few layers of the target model itself predict ahead.
- N-gram or prompt lookup: copy likely continuations from the prompt or the text generated so far. Free, and very effective when output repeats input.

When it helps and when it does not:

- Helps most at low batch sizes, for predictable text, and when latency per user matters.
- Helps less or hurts at high batch sizes, where the GPU is already compute-bound, and for high-temperature creative text where guesses are often wrong.

Checklist:

- Measure acceptance rate on your real traffic, not on a demo prompt.
- Measure latency and throughput at your real batch sizes.
- Try prompt lookup first for editing, extraction, and code tasks. It costs almost nothing.
- Make sure the drafter shares the target's tokenizer.

## 2. Why one pass can check many tokens

Generating with a transformer is sequential: token n+1 depends on token n.
But a forward pass is not limited to one position.
During prefill, the model processes thousands of prompt tokens in one pass and produces a next-token distribution at every position.

Speculative decoding exploits that.
If you already have a guess for the next k tokens, the target can process all k at once, as a tiny prefill, and produce its own distribution at each of those positions.
Those distributions tell you whether the target would have produced each guessed token.

Why is this nearly free?
In decode at small batch sizes, the expensive part of a forward pass is streaming the model weights from GPU memory.
Processing 5 positions instead of 1 reads the same weights once and does 5 times the arithmetic on them, and the arithmetic units were mostly idle anyway.
So verifying a handful of tokens takes about the same wall-clock time as generating one.

That only holds while the GPU has spare compute.
Keep that in mind for section 7.

## 3. Draft and verify

One round of speculative decoding looks like this.
Watch how many target passes it takes to produce several tokens.

```mermaid
sequenceDiagram
    participant D as Drafter
    participant T as Target
    participant O as Output
    D->>D: guess 4 tokens, cheap steps
    D->>T: prefix plus 4 guesses
    T->>T: one forward pass, 5 distributions
    T->>T: accept or reject each guess
    T->>O: accepted guesses plus 1 target token
    O->>D: new prefix for next round
```

In detail:

1. The drafter generates k tokens autoregressively, recording its probability for each one. Because the drafter is small, k steps of it cost a fraction of one target step.
2. The target runs one forward pass over the prefix plus the k drafted tokens. It now has k+1 next-token distributions: one for each drafted position, plus one after the last.
3. Walk the drafted tokens in order and decide whether to accept each one. Stop at the first rejection.
4. At the first rejection, sample a replacement token from a corrected distribution. If all k are accepted, sample a bonus token from the target's last distribution.
5. Discard the KV cache entries for rejected tokens, in both models, and start the next round from the new prefix.

Every round produces at least one token, the one the target samples itself, so it is never slower in token count than plain decoding.
At best it produces k+1.

Here is a concrete greedy example.
The prefix is "The capital of France".

- Drafter guesses: " is", " Paris", ".", " It".
- Target's own top choices at those positions: " is", " Paris", ".", " The".
- The first three match and are accepted. The fourth does not, so the target's choice " The" is used instead.
- Result: four tokens from one target pass.

## 4. The acceptance rule and why outputs do not change

With greedy decoding the rule is simple: accept a drafted token if it equals the target's highest-probability token at that position.
The output is then identical, token for token, to greedy decoding with the target alone.

With sampling, you need a rule that preserves the target's distribution exactly.
Let p be the target's distribution at a position and q the drafter's.
The drafter sampled token x from q.

- Accept x with probability min(1, p(x) / q(x)).
- If rejected, sample a replacement from the residual distribution: max(0, p minus q), renormalized to sum to 1.

Follow the decision for one drafted token.

```mermaid
flowchart TD
    X["Drafted token x"] --> C{"p of x at least q of x?"}
    C -->|"yes"| A["Accept x"]
    C -->|"no"| R["Accept with prob p over q"]
    R -->|"accepted"| A
    R -->|"rejected"| S["Sample from max of p minus q"]
    A --> N["Check next drafted token"]
    S --> E["End round"]
```

Why does this give exactly p?
Consider any token y.
It can come out of this step in two ways.

- The drafter proposed y and it was accepted. Probability: q(y) times min(1, p(y)/q(y)), which equals min(p(y), q(y)).
- The drafter's proposal was rejected, and y was sampled from the residual. The residual puts mass proportional to p(y) minus min(p(y), q(y)) on y, and the total rejection probability exactly cancels its normalizing constant.

Add the two and you get min(p(y), q(y)) plus p(y) minus min(p(y), q(y)), which is p(y).
So each emitted token is distributed exactly as if the target had sampled it directly.

The intuition: where the drafter over-proposes a token relative to the target, some of those proposals are rejected.
Where it under-proposes, the residual tops that token back up.
The two corrections balance perfectly.

This is what separates speculative decoding from approximate speedups like smaller models or aggressive quantization.
Those change the output distribution.
Speculative decoding only changes how fast you get it.
In practice, floating point differences between a batched verification pass and a single-token pass can still cause rare token-level differences, the same way different batch sizes can, but there is no systematic quality change.

## 5. Acceptance rate and expected speedup

Everything depends on how often the target agrees with the drafter.
Call the per-token acceptance probability alpha, and assume for a simple model that it is the same at every position.

The expected number of tokens produced per round with k drafted tokens is:

```
expected tokens = (1 - alpha^(k+1)) / (1 - alpha)
```

Some values with k = 4, as worked arithmetic rather than measurements:

| Acceptance rate | Expected tokens per round |
|---|---|
| 0.5 | about 1.9 |
| 0.6 | about 2.3 |
| 0.7 | about 2.8 |
| 0.8 | about 3.4 |
| 0.9 | about 4.1 |

Then account for the cost of a round.
Say one draft step costs c of a target step, and verification costs about one target step.
A round costs roughly 1 + k times c target steps.

With alpha = 0.8, k = 4, and a drafter at 5 percent of the target's cost:

- Round cost: 1 + 4 times 0.05 = 1.2 target steps.
- Tokens per round: about 3.4.
- Speedup: about 3.4 / 1.2, so roughly 2.8 times faster than plain decoding.

With alpha = 0.5, the same setup gives 1.9 / 1.2, about 1.6 times.

Two lessons follow.

- Acceptance rate dominates. A slightly bigger, more accurate drafter often beats a tiny, inaccurate one.
- Longer drafts have diminishing returns. Each extra drafted token is only useful if every token before it was accepted, so k usually stays small, often in the range of a few tokens. Some systems adapt k on the fly based on recent acceptance.

Acceptance is not constant in reality.
It is high for boilerplate, code syntax, repeated entities, and formulaic text, and low for novel content, numbers, and the first token of a new idea.
It also falls as sampling temperature rises, because the target spreads probability over more tokens that the drafter is unlikely to match.

## 6. Where drafts come from

The verification step is the same for every method.
What varies is how the guesses are made.

This map groups the main families by where the draft comes from, and the main cost each one carries.

```mermaid
flowchart TD
    S["Where drafts come from"] --> M["Draft model"]
    S --> SELF["Target itself"]
    S --> TXT["Earlier text"]
    M --> M2["More GPU memory"]
    SELF --> S2["Train new heads"]
    TXT --> T2["Needs repeats"]
```

### A separate draft model

A small model from the same family, such as a 1B model drafting for a 70B one.

- It must use the same tokenizer and vocabulary, or the probabilities cannot be compared token by token.
- It costs GPU memory for its weights and its own KV cache.
- It works best when it was trained on similar data, or distilled from the target, so it agrees often.

### Self-speculation

Instead of a second model, extend the target.

- Extra decoding heads: small heads attached to the target's final hidden state predict tokens 2, 3, and 4 positions ahead. Medusa-style methods do this, and EAGLE-style methods use a light drafter that works from the target's hidden features rather than raw tokens, which tends to improve acceptance.
- Early exit or layer skipping: run only some of the target's layers to draft, then the full model to verify. No extra weights, though the draft is less accurate.

These keep one set of weights and avoid tokenizer mismatches, but usually require training the extra heads.

### Prompt lookup and n-grams

The cheapest drafter is no model at all.
Search the prompt and the text generated so far for the most recent occurrence of the last few tokens, and propose whatever followed it.

This is remarkably effective when output copies input:

- Editing or rewriting a document, where most of the output repeats the original.
- Code changes, where unchanged lines are reproduced.
- Retrieval-augmented answers that quote sources.
- Structured extraction, where field names and values come from the input.

Cost is essentially zero, and when there is no match you just fall back to normal decoding.

### Tree verification

Instead of a single chain of k guesses, propose a small tree of alternatives, for example the top two candidates at each step.
The target verifies the whole tree in one pass using an attention mask that lets each branch see only its own ancestors.
The longest accepted path wins.
This raises tokens per round at the cost of more positions per verification pass.

## 7. When it does not help

Speculative decoding converts idle compute into fewer sequential steps.
When there is no idle compute, or the guesses are bad, the gain disappears.

- Large batches: a server running many sequences at once is already using the GPU's arithmetic. Verifying k extra positions per sequence is no longer free. Throughput can drop even if per-request latency improves slightly, and at high load it can get worse on both.
- Low acceptance: creative writing at high temperature, unusual domains the drafter was not trained on, or languages the drafter handles poorly. Every rejected token is wasted draft and verification work.
- Expensive drafters: if the drafter costs a quarter of the target, four draft steps cost as much as a full target step and the arithmetic stops working.
- Memory pressure: a separate draft model needs room for its weights and its KV cache, which reduces the batch size the server can hold.
- Short outputs and prefill-heavy work: if the response is a few tokens or the time is dominated by processing a long prompt, there is little decode time to save.
- Engineering complexity: rolling back KV caches on rejection, mixing speculative and non-speculative requests in one continuously batched step, and handling variable accepted lengths all add complexity to the serving stack.

Use this to decide whether to try it at all.

```mermaid
flowchart TD
    Q1{"Decode time dominates latency?"}
    Q1 -->|"no"| NO["Skip it"]
    Q1 -->|"yes"| Q2{"Batch sizes small to moderate?"}
    Q2 -->|"no"| NO2["Probably skip, measure"]
    Q2 -->|"yes"| Q3{"Output repeats input?"}
    Q3 -->|"yes"| PL["Start with prompt lookup"]
    Q3 -->|"no"| DM["Draft model or extra heads"]
```

## 8. What I would do

For a team that controls its own inference:

- Start by measuring where time goes. If time to first token dominates, work on prefill and caching first.
- For editing, code, extraction, and RAG workloads, enable prompt lookup decoding. It is cheap to try and often gives a solid speedup with no extra model.
- For general chat with latency targets at low concurrency, try a draft model from the same family or a self-speculation variant your engine supports.
- Log acceptance rate and accepted tokens per round per route. Acceptance is the number that tells you whether the drafter fits your traffic.
- Benchmark at your real batch sizes and request mix, not with one request at a time. Many published speedups are for batch size 1.
- Turn speculation off or shorten drafts automatically when the server is under heavy load. Several engines support this kind of adaptive policy.
- Keep the drafter's tokenizer identical to the target's, and re-check acceptance whenever you change either model.

If you use hosted APIs, you do not control this directly, but it helps explain why output speed varies by task: highly predictable or copy-heavy outputs can stream noticeably faster than novel prose.

| Do | Do not |
|---|---|
| Measure acceptance on real traffic | Trust speedups from a demo prompt |
| Benchmark at production batch sizes | Assume batch-1 gains hold at load |
| Try prompt lookup for copy-heavy tasks | Train heads before trying the free option |
| Keep drafts short and adaptive | Push k high hoping for big wins |
| Disable under heavy load | Leave it on when the GPU is saturated |

Speculative decoding is the rare optimization that makes generation faster without changing what the model says, as long as the GPU has idle compute to spend and the drafter guesses well enough to earn it.
