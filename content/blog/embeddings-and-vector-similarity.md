## 1. TL;DR

An embedding is a list of numbers that a model produces for a piece of text, an image, or anything else, arranged so that things with similar meaning end up close together.
Similarity search is just geometry on those lists: find the stored vectors nearest to the query vector.

Most of the decisions you make around embeddings are boring once you know the rules, and most of the bugs come from breaking one of them.

The rules I work by:

- Use the similarity metric the model was trained with. If the docs say cosine, use cosine.
- Normalize vectors to unit length at write time and at query time. Then cosine, dot product, and L2 distance all rank results identically, and you can use the cheapest one.
- Never compare vectors from two different models, or two versions of the same model. Changing models means re-embedding everything.
- Treat similarity scores as rankings, not probabilities. A score of 0.8 means nothing on its own.
- Pick the model with an eval on your own data, not a leaderboard.

Default picks:

- Metric: cosine, implemented as dot product on normalized vectors.
- Dimensions: whatever the model produces, truncated only if the model supports it and your eval says the quality holds.
- Storage: float32 to start, then try int8 or binary quantization once the index gets large.

Checklist:

- The query and the documents are embedded with the same model and the same preprocessing.
- Any query or document prefix the model expects is applied consistently.
- You have a labeled set of queries with known relevant documents, and a recall number for it.
- The model name and version are stored next to every vector.

## 2. What an embedding actually is

An embedding model maps an input to a fixed-length vector of floats.
For text, the input is tokenized, run through a transformer, and the per-token outputs are pooled, often by averaging or by taking a special token's output, into one vector.
The vector might have a few hundred or a few thousand dimensions.

What makes it useful is how the model was trained.
Embedding models for retrieval are typically trained contrastively: given pairs of texts that belong together, like a question and its answer, the model is pushed to make their vectors close, and to push apart vectors of texts that do not belong together.
After enough of that, distance in the vector space tracks the relationship the training pairs encoded.

```mermaid
flowchart TD
    T["Input text"] --> K["Tokenizer"]
    K --> M["Transformer encoder"]
    M --> P["Pool token outputs"]
    P --> N["Normalize to unit length"]
    N --> V[("Stored vector")]
```

This is the whole write path for one chunk of text.
The query goes through the exact same steps at search time, which is why any difference in preprocessing between the two sides quietly breaks retrieval.

Two important consequences of the training setup:

- "Similar" means whatever the training pairs said it means. A model trained on question-answer pairs puts a question near its answer, not near other questions with the same wording. A model trained on paraphrases does the opposite.
- Individual dimensions do not mean anything you can read. Dimension 312 is not "sentiment". Only distances and directions in the full space carry meaning.

## 3. Cosine, dot product, and L2

There are three common ways to measure how close two vectors are.

Dot product multiplies matching components and sums them.
It is large when vectors point in the same direction and are long.

Cosine similarity is the dot product divided by both lengths.
It only measures the angle between vectors and ignores their lengths.
It ranges from -1 to 1.

Euclidean distance, L2, is the straight-line distance between the two points.
Smaller means closer.

```
dot(a, b)    = sum(a_i * b_i)
cos(a, b)    = dot(a, b) / (|a| * |b|)
l2(a, b)^2   = |a|^2 + |b|^2 - 2 * dot(a, b)
```

The last line is the important one.
If every vector has length 1, then `l2(a, b)^2 = 2 - 2 * cos(a, b)`, and cosine equals the dot product.
All three metrics produce the same ranking.

```mermaid
flowchart TD
    A{"Vectors unit length?"}
    A -->|"yes"| B["cos equals dot product"]
    B --> C["L2 squared is 2 minus 2 cos"]
    C --> D["Same ranking, use dot"]
    A -->|"no"| E["Metrics disagree"]
    E --> F["Use the trained metric"]
```

The "yes" branch is where you want to live.
Once vectors are normalized, the metric stops being a decision, and you use dot product because it is the cheapest to compute.

When vectors are not normalized, the metrics disagree.
Dot product rewards long vectors, so documents whose embeddings happen to have large magnitude rank higher regardless of relevance.
Some models are trained with dot product deliberately and encode something useful in the length, and for those you should not normalize.
The model's documentation tells you which case you are in.
If it does not, normalize and use cosine, because that is the safest default.

| Metric | Sensitive to length | Range | When to use |
|---|---|---|---|
| Cosine | no | -1 to 1 | default for text embeddings |
| Dot product | yes | unbounded | model trained for it, or vectors normalized |
| L2 distance | yes | 0 to infinity | model trained for it, or vectors normalized |

## 4. Scores are not probabilities

A cosine score of 0.82 does not mean "82 percent relevant".
Different models produce very different score distributions for the same pair of texts.

Many text embedding models place all their outputs inside a narrow region of the space, so even unrelated texts score well above zero.
With one model, unrelated pairs might sit around 0.2 and good matches around 0.5.
With another model, unrelated pairs might sit around 0.7 and good matches around 0.9.
These numbers are illustrative, but the pattern is real: the absolute value depends on the model, the domain, and the text length.

Practical consequences:

- A fixed threshold like "only return results above 0.75" does not transfer between models. Calibrate thresholds on labeled data for the exact model you use.
- Rank first, then filter. Take the top K by similarity and let a reranker or the application decide what is relevant.
- If you must threshold, set it from the score distributions of known relevant and known irrelevant pairs from your own data.

## 5. Dimensions, storage, and cost

Every vector you store costs dimensions times bytes per dimension.

Back-of-the-envelope, with round numbers:

| Vectors | Dimensions | float32 | int8 | binary |
|---|---|---|---|---|
| 1 million | 768 | about 3 GB | about 0.8 GB | about 0.1 GB |
| 1 million | 1,536 | about 6 GB | about 1.5 GB | about 0.2 GB |
| 100 million | 768 | about 300 GB | about 77 GB | about 10 GB |

Those are raw vectors only.
An approximate nearest neighbor index adds overhead on top, and many indexes need the vectors in memory to be fast.

So dimensions matter for three costs: memory, the CPU or GPU time to compute distances, and the bytes you move per query.

Ways to reduce the cost:

- Pick a smaller model. Fewer dimensions, and often faster to embed. Check recall on your eval.
- Truncate dimensions. Some models are trained so that the first N dimensions form a usable embedding on their own, often called Matryoshka-style training. With those models you can keep the first 256 of 1,024 dimensions, re-normalize, and lose surprisingly little. With models not trained that way, truncation hurts a lot.
- Quantize the stored vectors. int8 scalar quantization costs a small amount of recall. Binary quantization, one bit per dimension, costs more recall but is tiny and fast to compare.
- Rescore. Search with the compressed vectors to get, say, the top 100, then recompute exact scores on full-precision vectors for just those 100. Most of the lost recall comes back.

```mermaid
flowchart TD
    Q["Query vector"] --> B["Search compressed index"]
    B --> C["Top 100 candidates"]
    C --> F[("Full-precision vectors")]
    F --> R["Exact rescoring"]
    R --> K["Final top 10"]
```

This two-pass pattern is how large vector stores keep memory low without giving up much quality.
The compressed index only has to get the right answers into the candidate pool, and the exact pass sorts them.

## 6. Choosing an embedding model

Leaderboards are a fine place to make a shortlist and a bad place to make a decision.
They average over many tasks and domains, and the one you care about is probably not among them.

What to check before you even evaluate:

- Task fit. Retrieval models, clustering models, and paraphrase models are trained differently. Use a retrieval model for retrieval.
- Language and domain. A model trained mostly on English web text may do poorly on legal text, code, or another language.
- Max input length. Inputs longer than the limit are truncated silently. If your chunks are 1,000 tokens and the model reads 512, half of each chunk is invisible.
- Asymmetric prefixes. Some models expect different instructions or prefixes for queries and documents. Leaving them off is a common, silent quality loss.
- Hosting. An API is easy and adds network latency, cost per token, and a dependency on a model version you do not control. A self-hosted open model gives you a frozen version and costs infrastructure.

### Build an eval set first

You need a small labeled set before you compare anything.

- Collect 100 to 300 real queries, from logs if you have them, or written by people who know the domain.
- For each query, mark the documents or chunks that are relevant. Even one relevant item per query is enough to start.
- Embed your corpus with each candidate model and run the queries.
- Measure recall at K (did a relevant item appear in the top K) and a rank-aware metric like MRR or nDCG.

```mermaid
flowchart TD
    A["Real queries with labels"] --> B["Embed corpus per model"]
    B --> C["Run every query"]
    C --> D["Recall at 10 and nDCG"]
    D --> E{"Quality gap worth the cost?"}
    E -->|"yes"| F["Pick the better model"]
    E -->|"no"| G["Pick the cheaper model"]
```

The loop ends in a cost decision, not a quality decision.
Once you know the recall of each candidate on your data, you can ask whether the extra points are worth the extra dimensions, latency, or price.

A few hundred labeled queries is enough to tell a real difference from noise for big gaps.
For small differences between close candidates, you need more queries, or you should treat them as a tie and pick on cost.

## 7. Common mistakes

These are the ones I see most often, roughly in order of how much damage they do.

- Mixing models. Some vectors in the index came from the old model, new ones from the new model. Similarities between them are meaningless, and nothing errors. Store the model ID with every vector, and re-embed the full corpus on any model change.
- Inconsistent preprocessing. Documents were lowercased and stripped of markup at ingest time, queries were not. Or a required prefix was applied on one side only.
- Silent truncation. Chunks longer than the model's input limit get cut off, so the end of every long chunk is never searchable.
- Embedding the wrong thing. Embedding a whole 40-page PDF as one vector averages away everything specific. Embed chunks that each cover one idea.
- Normalizing inconsistently. Normalizing documents but not queries, or the reverse, makes dot product rankings depend on query length.
- Fixed global thresholds. A cutoff tuned on one model or one domain filters out good results on another.
- Expecting keyword precision. Embeddings capture meaning and blur exact tokens. Product codes, error codes, names, and rare identifiers often retrieve poorly. Pair vector search with keyword search and merge the results.
- Never re-evaluating. The corpus grows, query patterns change, and recall drifts. Rerun the eval on a schedule.

## 8. Embeddings in a real retrieval stack

In production, embedding search is rarely the whole retrieval pipeline.
It is the first, cheap, wide stage.

A typical shape:

- Hybrid retrieval: run vector search and keyword search, often BM25, in parallel, and merge the two ranked lists. Reciprocal rank fusion is a simple, robust way to merge.
- Metadata filters: restrict by tenant, permissions, document type, or date before or during the vector search.
- Reranking: score the top 50 to 100 merged candidates with a more expensive model that reads the query and document together.
- Generation or display: pass the top handful to an LLM or show them to the user.

Each stage has a job.
The embedding stage needs high recall in its candidate set, not perfect ordering, because the later stages fix the ordering.
That is why recall at 50 or 100 is often a more useful metric for the embedding model than precision at 1.

## 9. What I would do

Starting a new retrieval feature today, my sequence:

- Write 100 or more labeled queries before writing pipeline code.
- Shortlist two or three retrieval-trained models that support your language, domain, and chunk length.
- Normalize every vector, use dot product, and store the model ID beside each vector.
- Measure recall at 10 and at 50 for each model on your eval set, then pick on quality per unit of cost.
- Add keyword search and merge with rank fusion, and measure the lift on the same eval.
- Add a reranker if the eval says the ordering in the top 10 is the weak point.
- Once the index is large, try int8 or binary quantization with rescoring, and confirm recall holds.
- Rerun the eval whenever you change the model, chunking, or preprocessing.

Embeddings are geometry with a contract: same model, same preprocessing, same metric, and an eval that tells you when the contract is broken.
