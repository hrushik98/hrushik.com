## 1. TL;DR

Chunking decides what unit of text your retrieval system can find.
If the answer to a question is split across two chunks, or buried in a chunk that is mostly about something else, no embedding model or reranker will fully rescue it.

There is no universally best chunk size.
There is a best chunking for your documents and your questions, and the only way to find it is to measure retrieval on a labeled set.

The strategies, from simplest to most involved:

- Fixed-size: cut every N tokens, with some overlap. A baseline, not a destination.
- Recursive: split on the largest natural boundary that keeps chunks under a size limit, falling back to smaller boundaries. The best general default.
- Structure-aware: split along the document's own structure, like headings, sections, list items, table rows, or functions in code.
- Semantic: split where the topic shifts, detected by embedding similarity between neighboring sentences.
- Parent-child: retrieve small chunks for precision, then hand the model the larger parent section for context.

Default picks:

- Start with structure-aware splitting where structure exists, recursive splitting where it does not.
- Aim for chunks that answer one kind of question, often a few hundred tokens.
- Prepend the document title and section path to each chunk before embedding.
- Use parent-child when answers need surrounding context but search needs precision.

Checklist:

- A labeled eval set of real questions with the text span that answers each one.
- Recall at k measured at the span level, so you can compare different chunkings fairly.
- Every chunk carries metadata: source, section path, position, and timestamps.
- Tables, code, and lists are never cut in the middle.

## 2. Why chunking matters so much

Retrieval works on chunks, not documents.
Each chunk becomes one embedding, one entry in a keyword index, and one candidate a reranker can score.

Two failure modes pull in opposite directions.

Chunks that are too large dilute the signal.
An embedding of a long chunk is a blend of everything in it.
A chunk covering five topics matches each of them weakly, and it loses to a smaller chunk that covers one topic well.
Large chunks also waste the context window, because you send the model a lot of irrelevant text along with the relevant sentence.

Chunks that are too small lose context.
A chunk that says "It is disabled by default and must be enabled per project" does not say what "it" is.
The embedding cannot match a question about a specific feature, and even if retrieved, the model cannot use it confidently.

```mermaid
flowchart TD
    S{"Chunk too big?"} -->|"yes"| B["Blended, weak match"]
    S -->|"no"| T{"Too small?"}
    T -->|"no"| G["One idea per chunk"]
    T -->|"yes"| M["Missing context"]
    G --> G2["Sharp match, usable answer"]
    M --> M2["Ambiguous, unanswerable"]
```

The path where both answers are no is the target: each chunk covers one coherent idea and carries enough context to stand on its own.
Every strategy below is a different way of approximating that.

## 3. Fixed-size chunking

Split the text every N tokens, with an overlap of M tokens between consecutive chunks.

```python
def fixed_chunks(tokens, size=400, overlap=50):
    step = size - overlap
    return [tokens[i:i + size] for i in range(0, len(tokens), step)]
```

It is trivial, predictable, and fast.
It also ignores meaning entirely.
It cuts sentences in half, splits a table between two chunks, and puts the end of one section and the start of the next into the same chunk.

Overlap is the patch for the boundary problem.
If a key sentence straddles a cut, overlap makes sure at least one chunk contains it whole.
The cost is storage and duplicate results: with 50 tokens of overlap on 400-token chunks, you store about 14 percent more text, and neighboring chunks often both get retrieved for the same question.

Use fixed-size chunking as a baseline in your eval.
If a fancier strategy cannot beat it, the fancier strategy is not worth its complexity.

## 4. Recursive chunking

Recursive splitting tries the largest natural separator first and only falls back to smaller ones when a piece is still too big.

A typical separator order for prose:

1. Double newline, which usually means a paragraph break.
2. Single newline.
3. Sentence-ending punctuation.
4. Space.
5. Individual characters, as a last resort.

The splitter cuts on paragraph breaks, then merges adjacent paragraphs until the next one would push the chunk past the size limit.
Any single paragraph that is too big on its own gets split on sentences, and so on down the list.

```mermaid
flowchart TD
    D["Document"] --> P["Split on paragraphs"]
    P --> Q{"Piece under the limit?"}
    Q -->|"yes"| M["Merge neighbors up to limit"]
    Q -->|"no"| S["Split that piece on sentences"]
    S --> Q
    M --> C["Final chunks"]
```

The "no" loop is the recursion: a piece that is still too large drops down to the next, finer separator and comes back through the size check.
Most chunks end up on paragraph boundaries, and only oversized paragraphs get cut finer.

This respects the author's own structure most of the time and needs nothing beyond the raw text.
It is the default I reach for on unstructured prose.

## 5. Structure-aware chunking

Most real documents have structure you can parse: Markdown headings, HTML sections, PDF outlines, slide boundaries, code syntax.
Use it.

What structure-aware splitting looks like per format:

- Markdown and HTML: split on headings, keep each section together if it fits, and recurse into subsections if it does not.
- Code: split on functions, classes, or methods using a parser, not on line counts. A function split in half is useless to retrieve.
- Tables: keep each table whole if it fits, otherwise split by rows and repeat the header row in every piece. A row without its header is just numbers.
- Lists and FAQs: keep each question with its answer, and each list with the sentence that introduces it.
- PDFs: extract layout first. Headers, footers, page numbers, and multi-column text interleaved line by line will poison every chunk if you split the raw text.
- Transcripts and chats: split on speaker turns or time windows, and keep speaker names.

### Add the context the chunk lost

The single most effective trick in chunking is cheap: prepend context to every chunk before you embed it.

```
Document: Billing API reference
Section: Webhooks > Retries
---
Failed deliveries are retried with exponential backoff for up to three days.
```

Now the chunk about retries says what it is retrying.
Questions like "how long are billing webhooks retried" match it, even though the chunk body never says "billing" or "webhooks".

You can go further and have an LLM write a one or two sentence summary situating each chunk within its document, then prepend that.
It costs an LLM call per chunk at ingest time, and it often helps on documents where sections refer back to earlier context.

## 6. Semantic chunking

Semantic chunking splits where the meaning changes rather than where the formatting does.

The usual approach:

1. Split the text into sentences.
2. Embed each sentence, or a small window of sentences.
3. Compute the similarity between each sentence and the next.
4. Cut where similarity drops sharply, for example below a percentile threshold of all the drops in the document.
5. Enforce minimum and maximum sizes so you do not get one-sentence or thousand-sentence chunks.

It is appealing for long, loosely formatted text, like transcripts, essays, or notes, where there are no headings to follow.

My experience is that it is less of a win than it sounds.
It costs an embedding call per sentence at ingest, its threshold needs tuning per corpus, and on documents with real structure it rarely beats structure-aware splitting.
Treat it as a candidate to test on your eval, not a default.

## 7. Parent-child chunking

Small chunks are good for search and bad for answering.
Large chunks are the reverse.
Parent-child chunking uses both.

- Split each document into parent sections, for example whole sections of a few thousand tokens or less.
- Split each parent into small child chunks, for example a few sentences each.
- Embed and index only the children, and store a pointer from each child to its parent.
- At query time, search the children, then replace each hit with its parent, deduplicating parents that appear more than once.

```mermaid
flowchart TD
    Q["Query"] --> S["Search small child chunks"]
    S --> H["Top child hits"]
    H --> P["Look up parent sections"]
    P --> D["Deduplicate parents"]
    D --> L["Send parents to the LLM"]
```

The search step gets the precision of small chunks, and the generation step gets the context of large ones.
Deduplication matters, because several children from the same parent often match the same question.

Variants of the same idea:

- Sentence window: retrieve one sentence, return it with N sentences on either side.
- Hierarchical: retrieve at several levels and choose the level based on how many children of the same parent matched.

The cost is context window size.
If you return five parents of 2,000 tokens each, that is 10,000 tokens per question.
Cap the total, and fall back to child chunks when the budget is tight.

## 8. Metadata is part of chunking

Every chunk should carry structured fields alongside its text:

- Source document ID, title, and URL or path.
- Section path, such as "Webhooks > Retries".
- Position in the document, so you can fetch neighbors.
- Created and updated timestamps, and a content hash.
- Access control fields, like tenant or permission groups.
- Type: prose, table, code, FAQ.

Metadata does three jobs.
It lets you filter before ranking, so a tenant never sees another tenant's chunks.
It lets you re-ingest efficiently, by comparing hashes and only re-embedding chunks that changed.
And it lets you cite, because an answer that links to the exact section is more trustworthy than one that does not.

## 9. Measuring chunking with retrieval evals

The tricky part of evaluating chunking is that labels tied to chunk IDs break every time the chunking changes.
Label at the span level instead.

Build the eval set like this:

- Collect 100 to 300 real questions.
- For each one, record the document and the character span of text that answers it. This label survives any rechunking.
- For each candidate chunking, ingest the corpus, run every question, and mark a retrieved chunk as a hit if it overlaps the answer span enough, for example if it contains most of it.

Metrics worth tracking:

- Recall at k: fraction of questions where a hit appears in the top k. The main number.
- MRR or nDCG: rewards putting the hit near the top.
- Context tokens per question: how much text you send to the model. Big chunks can win recall by brute force while doubling your cost.
- End-to-end answer quality, judged by people or a calibrated LLM judge, on a subset.

```mermaid
flowchart TD
    Q["Questions with answer spans"] --> C["Chunk corpus, strategy X"]
    C --> I["Embed and index"]
    I --> R["Retrieve top k"]
    R --> O{"Chunk overlaps answer span?"}
    O --> M["Recall, MRR, tokens"]
    M --> N["Next strategy"]
    N --> C
```

The loop runs once per candidate strategy against the same questions and the same answer spans.
Because the labels are spans, not chunk IDs, every strategy is graded on the same scale.

### A worked example

Say you are choosing between three setups for a documentation corpus, and your eval has 200 questions.
These numbers are illustrative, the kind of table you should produce.

| Strategy | Recall at 5 | Avg context tokens | Notes |
|---|---|---|---|
| Fixed 512, overlap 64 | baseline | about 2,600 | cuts tables and code |
| Headings plus recursive, with title prefix | higher | about 2,000 | fewer, cleaner chunks |
| Parent-child, 150-token children | highest | about 6,000 | best recall, triple the tokens |

The decision is not just "pick the highest recall".
If parent-child wins recall by a small margin at triple the tokens, the cost and latency may not be worth it.
If it wins by a large margin on the questions that matter most, it probably is.

Break the results down by question type too.
A strategy that wins on average can still lose badly on table lookups or code questions.

## 10. Common mistakes

- Choosing chunk size from a blog post instead of your own eval.
- Splitting raw PDF text without layout extraction, so headers and footers end up in every chunk.
- Cutting tables and code blocks in the middle.
- Chunks that exceed the embedding model's input limit, so their tails are silently truncated.
- No title or section context, so chunks full of "it" and "this" cannot be matched.
- Huge overlaps that fill the top results with near-duplicates.
- Labeling the eval with chunk IDs, which forces you to relabel every time you change chunking.
- Re-embedding the whole corpus on every update instead of hashing chunks and updating only what changed.

## 11. What I would do

This flow shows the order of decisions for one document type, from splitting to how chunks are returned.

```mermaid
flowchart TD
    A{"Documents have structure?"}
    A -->|"yes"| B["Split on structure, recurse if big"]
    A -->|"no"| C["Recursive split, a few hundred tokens"]
    B --> D["Prefix title and section path"]
    C --> D
    D --> E{"Answers need wider context?"}
    E -->|"yes"| F["Parent-child retrieval"]
    E -->|"no"| G["Retrieve chunks directly"]
```

Follow the path for each document type in your corpus, since a mixed corpus often needs more than one splitter.
Then let the eval decide whether semantic chunking or a different size is worth trying.

The sequence I follow on a new corpus:

- Build the span-labeled eval set first.
- Write format-specific parsers for the top document types, and keep tables, code, and Q and A pairs intact.
- Use structure-aware splitting with a recursive fallback and modest overlap.
- Prepend title and section path to every chunk before embedding.
- Measure recall at 5 and 10 and context tokens against a fixed-size baseline.
- Try parent-child if answers keep coming back without enough context.
- Only then try semantic chunking or LLM-written chunk context, and keep them only if the numbers move.

Good chunking is mostly respecting the document's own structure and then proving it with an eval.
