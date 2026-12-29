## 1. TL;DR

Most good retrieval systems run in two stages.
A fast first stage pulls a few dozen to a few hundred candidates out of millions.
A slower, smarter second stage, the reranker, reorders those candidates so the best ones land at the top.

The reason is a structural trade-off between two kinds of models.

- Bi-encoders embed the query and each document separately into vectors. Document vectors are computed once, ahead of time, so search is a fast nearest-neighbor lookup. The price is that the model never sees the query and the document together.
- Cross-encoders read the query and one document together, in a single pass, and output a relevance score. They see every interaction between query words and document words, so they are much more accurate. The price is one full model pass per query-document pair, at query time, with nothing to precompute.

So you use the bi-encoder to search everything cheaply and the cross-encoder to judge a short list carefully.

Default picks:

- First stage: hybrid retrieval, vector search plus keyword search, returning the top 50 to 100.
- Reranker: a dedicated cross-encoder reranking model, scoring those candidates and keeping the top 5 to 10.
- LLM reranking: only when you need reasoning about relevance and can afford the latency and cost.

Checklist:

- Measure first-stage recall at your candidate count, because the reranker can only reorder what it is given.
- Measure nDCG or MRR at the final cutoff with and without the reranker, on your own labeled queries.
- Set a latency budget and size the candidate count to fit it.
- Truncate documents to the reranker's input length deliberately, not by accident.

## 2. Two-stage retrieval

The shape of the pipeline is the same almost everywhere.

```mermaid
flowchart TD
    Q["User query"] --> V["Vector search"]
    Q --> K["Keyword search"]
    V --> F["Fuse into top 100"]
    K --> F
    F --> R["Cross-encoder scores each"]
    R --> T["Keep top 8"]
    T --> L["LLM or results page"]
```

Each stage has a different job.
The first stage optimizes recall: get the right answer somewhere into the candidate list, as cheaply as possible.
The reranker optimizes precision at the top: put the right answer first.

This division matters for how you evaluate.
A first stage with excellent recall at 100 and mediocre ordering is a good first stage.
A reranker cannot recover a document the first stage never returned, so first-stage recall is the ceiling on the whole system.

## 3. Why bi-encoders are fast

A bi-encoder is one model, usually a transformer, applied twice and independently.

- At index time, run every document through it to get a vector, and store the vectors in an index.
- At query time, run the query through it to get one vector, and find the nearest stored vectors.

The query and documents meet only at the very end, through a single number: the dot product or cosine of two vectors.
All the expensive work on documents happens offline, once.
At query time you pay for one encoder pass over a short query plus an approximate nearest neighbor search, which takes milliseconds even over millions of documents.

The weakness follows from the same design.
Each document has to be compressed into one vector before anyone knows what question will be asked.
That vector has to represent everything the document could be relevant to.
Fine distinctions get lost:

- Negation. "Supports retries" and "does not support retries" often land close together.
- Specific constraints. A question about the limit in one product version may match every document about limits.
- Multi-part questions. A document that answers one half strongly may beat one that answers both halves well.
- Exact identifiers. Error codes, SKUs, and names blur into their neighbors.

## 4. Why cross-encoders are accurate

A cross-encoder takes the query and one document concatenated into a single input, runs it through a transformer, and outputs one relevance score.

```mermaid
flowchart TD
    P["Query and one document"] --> W{"Which model?"}
    W -->|"bi-encoder"| B1["Encode each separately"]
    W -->|"cross-encoder"| C1["Concatenate into one input"]
    B1 --> B2["Compare two vectors"]
    C1 --> C2["Attention across both texts"]
    B2 --> O["Relevance score"]
    C2 --> O
```

The two branches end in the same kind of output, and the difference is where the query and document meet.
In the bi-encoder branch they meet only at the final vector comparison.
In the cross-encoder branch they meet at the first layer, so every attention layer can compare query tokens with document tokens directly.

That full interaction is what makes cross-encoders accurate.
The model can see that the query asks about version 3 and the document talks about version 2.
It can notice the negation.
It can check whether both parts of a question are addressed.

The cost is that nothing can be precomputed.
The document's representation depends on the query, so every query requires a full forward pass per candidate.
Running a cross-encoder over a million documents per query is out of the question.
Running it over 50 is routine.

### Late interaction: the middle ground

Late interaction models keep one vector per token instead of one per document.
Document token vectors are precomputed and stored.
At query time, each query token finds its best-matching document token, and the scores are summed.

You get some of the cross-encoder's token-level matching while keeping precomputation.
The cost is storage: one vector per token instead of one per document, which is many times larger.
They work as either a first stage or a reranker, and are worth evaluating when storage is cheap and cross-encoder latency is too high.

| | Bi-encoder | Late interaction | Cross-encoder | LLM reranker |
|---|---|---|---|---|
| Query and document meet | final dot product | per token, after encoding | every layer | every layer, with reasoning |
| Precompute documents | yes, one vector | yes, one vector per token | no | no |
| Cost per query | one encoding plus ANN | encoding plus token matching | one pass per candidate | one long prompt or many calls |
| Accuracy at the top | good | better | high | high, varies by model and prompt |
| Typical role | first stage | first stage or rerank | rerank top 50 to 200 | rerank top 10 to 50 |

## 5. Latency budgets

Reranking is where latency goes to grow quietly, so give it a budget before you choose anything.

The cost driver is the number of tokens the reranker reads per query: candidates times tokens per candidate, plus the query repeated for each pair.

A back-of-the-envelope with round numbers:

- 100 candidates of 300 tokens each is about 30,000 tokens per query.
- 50 candidates of 300 tokens is about 15,000.
- 50 candidates truncated to 150 tokens is about 7,500.

A small cross-encoder on a GPU, with candidates batched into one call, can usually score the tens-of-thousands case in tens of milliseconds.
On a CPU, the same work can take several times longer.
A large reranking model, or many concurrent queries sharing the same GPU, moves those numbers up fast.
Measure on your own hardware.

```mermaid
flowchart TD
    B["Total budget, say 300 ms"] --> F["First stage, about 40 ms"]
    F --> R["Rerank, about 60 ms"]
    R --> G["Generation gets the rest"]
    R --> K{"Rerank over budget?"}
    K -->|"yes"| A["Fewer candidates or shorter text"]
    K -->|"yes, still"| S["Smaller reranker model"]
```

The numbers are illustrative, but the shape is real: in a question-answering product the LLM generation dominates, and the reranker has to fit into what is left.
The two levers at the bottom are the ones you pull first, before reaching for a different model.

Ways to keep reranking cheap:

- Batch all candidates for a query into one forward pass.
- Rerank fewer candidates. Check how often the final top 10 comes from candidates ranked below 50 by the first stage. Often it rarely does.
- Truncate candidates to the passage that matched, not the whole document.
- Use a smaller reranker and measure the quality difference.
- Cache scores for repeated query-document pairs, which helps for popular queries.
- Skip reranking when the first stage is already confident, for example when one result scores far above the rest. Validate that rule on your eval.

## 6. LLM rerankers

A general-purpose LLM can rerank too.
There are three common styles.

- Pointwise: ask the model to rate each document's relevance to the query, or read the probability it assigns to "yes" when asked "is this relevant". One call per document, or many documents scored in a batch.
- Pairwise: ask which of two documents is more relevant. Accurate, and the number of comparisons grows quickly with the candidate count.
- Listwise: give the model the query and a numbered list of candidates, and ask it to return the IDs in order of relevance. For long lists, slide a window over the candidates and merge.

```mermaid
sequenceDiagram
    participant A as App
    participant L as LLM
    A->>L: query plus 20 numbered passages
    L-->>A: ranking: 7, 3, 12, 1, ...
    A->>A: validate IDs, fill any missing
    A->>L: next window, top 10 carried over
    L-->>A: ranking for the window
```

This is the listwise loop.
The app has to validate the output, because the model can skip IDs, repeat them, or invent ones that do not exist.

When LLM reranking is worth it:

- Relevance requires reasoning, like "which of these policies applies to a contractor in their first 90 days".
- You need instructions in the ranking, like "prefer official documentation over forum posts" or "prefer the most recent version".
- Query volume is low enough that the cost per query does not matter.

What to watch for:

- Cost and latency. A listwise prompt over 20 passages is thousands of input tokens per query.
- Position bias. Models tend to favor candidates near the start or end of the list. Shuffle candidates, or run twice in different orders and combine.
- Inconsistency. Scores and orders can vary between runs. Use deterministic settings and test stability.
- Output parsing. Ask for a strict format and handle malformed responses.

A dedicated cross-encoder reranker is usually the better default.
It is cheaper, faster, deterministic, and trained for exactly this job.
Reach for an LLM reranker when the evaluation shows the cross-encoder missing cases that need reasoning.

## 7. Measuring the lift

Do not add a reranker because a blog post said to.
Add it because your eval says it helps more than it costs.

You need a labeled set: real queries, each with the documents or passages that are relevant, ideally with graded relevance such as "perfect", "useful", "not relevant".
A few hundred queries is a reasonable start.

The measurements that matter:

- First-stage recall at K, where K is your candidate count. This is the upper bound for the reranker.
- nDCG at 10, or MRR, for the first stage alone, ranked by first-stage score.
- The same metrics after reranking the same candidates.
- The fraction of queries that improved, stayed the same, or got worse. An average gain can hide a group of queries that got much worse.
- p50 and p95 latency for the rerank step, at your real concurrency.
- End-to-end answer quality, if the results feed an LLM.

| Configuration | Recall at 100 | nDCG at 10 | p95 rerank latency |
|---|---|---|---|
| Vector only, no reranker | your number | your number | none |
| Hybrid, no reranker | your number | your number | none |
| Hybrid plus cross-encoder | same as above | your number | your number |
| Hybrid plus LLM reranker | same as above | your number | your number |

Fill this in with your own runs.
Note that recall at 100 does not change when you add a reranker, because the candidates are the same.
If recall at 100 is low, fix the first stage first: better chunking, hybrid search, a better embedding model, or a larger K.

Also sweep K.
Rerank the top 20, 50, 100, and 200, and plot nDCG at 10 against latency.
You will usually see the gain flatten well before the latency does.

## 8. Common mistakes

- Reranking a candidate list that does not contain the answer, then blaming the reranker.
- Using reranker scores as calibrated probabilities. They are good for ordering within a query, and thresholds still need tuning on your data.
- Letting the reranker silently truncate long candidates, so the relevant paragraph at the end is never seen.
- Reranking whole documents instead of the passages that matched.
- Evaluating on the same handful of queries used to choose the model.
- Measuring average latency instead of p95 under load.
- Feeding the LLM the top 20 after reranking, which throws away the precision you just paid for. Keep the final list short.

## 9. What I would do

Read this as a sequence of checks, where each one must pass before the next, more expensive step is worth adding.

```mermaid
flowchart TD
    A{"First-stage recall at 100 good?"}
    A -->|"no"| B["Fix retrieval first"]
    A -->|"yes"| C{"Top-10 ordering weak?"}
    C -->|"no"| D["Skip the reranker"]
    C -->|"yes"| E["Add a cross-encoder"]
    E --> F{"Still missing reasoning cases?"}
    F -->|"yes"| G["Try an LLM reranker"]
    F -->|"no"| H["Tune K for latency"]
```

Walk it top to bottom.
The first question saves the most time, because a reranker over a candidate list that lacks the answer only rearranges wrong results.

The setup I start with for a new retrieval feature:

- Hybrid first stage returning the top 50 to 100 passages, not whole documents.
- A dedicated cross-encoder reranker, batched on a GPU if latency matters, scoring passages truncated to a sensible length.
- Keep the top 5 to 10 for the LLM or the results page.
- A labeled eval set with graded relevance, and a dashboard showing first-stage recall, final nDCG, and rerank p95.
- Sweep the candidate count once, pick the knee of the curve, and revisit it when the corpus or traffic changes.
- An LLM reranker only for query types where the eval shows the cross-encoder failing on reasoning.

Bi-encoders find the neighborhood, cross-encoders pick the house, and your eval tells you whether the second trip was worth the time.
