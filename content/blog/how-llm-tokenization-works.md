## 1. TL;DR

A language model never sees your text.
It sees a list of integers, and a tokenizer decides what those integers are.

Tokens are not words and not characters.
They are frequent chunks of bytes that a training algorithm decided were worth a single slot in the vocabulary.
" the" is one token, "tokenization" might be two, a rare surname might be five, and a single emoji can be several.

The algorithm behind almost every modern tokenizer is some flavor of byte pair encoding (BPE):
start from bytes, repeatedly merge the most frequent adjacent pair into a new token, and stop when the vocabulary hits a target size.
WordPiece and Unigram are cousins that pick merges or prune vocabularies with different scoring rules, but the output looks the same: a fixed vocabulary and a deterministic way to split any string into it.

Why you should care as an engineer:

- Cost: you are billed per token, input and output, so the same request costs different amounts in different languages and formats.
- Context: every limit ("128k context") is in tokens, not characters or words.
- Latency: output is generated one token at a time, so token count is roughly decode time.
- Correctness: tasks that need to see individual characters or digits (spelling, counting letters, reversing strings, some arithmetic) fight the tokenizer.
- Fairness: tokenizers trained mostly on English text split other languages into many more pieces, so those users pay more and get less context.

Rules of thumb:

- For English prose, a common approximation is around 4 characters or three quarters of a word per token. Measure your own data before you trust it.
- Code, JSON, non-Latin scripts, and numbers usually tokenize worse than prose.
- Always count tokens with the exact tokenizer of the model you call. Never estimate budgets from character counts in production.

Checklist:

- Count tokens with the real tokenizer in tests and budget checks.
- Measure tokens per request per language for your actual traffic.
- Strip boilerplate and pretty-printing from prompts before you pay for it.
- Route character-level work (counting, exact string edits) to code, not to the model.

## 2. Why not just use words or characters

There are two obvious ways to turn text into numbers, and both fail.

Word-level vocabularies explode.
English alone has hundreds of thousands of word forms once you count plurals, tenses, names, typos, and jargon.
Add code, URLs, and other languages and the list never ends.
Any word not in the vocabulary becomes an "unknown" token, and the model loses that information completely.

Character-level vocabularies are tiny and never hit an unknown, but they make sequences long.
A 1,000 word document becomes roughly 5,000 to 6,000 characters.
Attention cost grows with sequence length, the model has to spend capacity learning to spell before it can learn meaning, and generation has to emit every character one step at a time.

Subword tokenization is the compromise.
Frequent strings get their own token, so common words cost one step.
Rare strings fall back to smaller pieces, so nothing is ever unknown.
The vocabulary stays at a size you choose, typically tens of thousands to a few hundred thousand entries.

| Approach | Vocabulary size | Sequence length | Unknown inputs |
|---|---|---|---|
| Words | huge, open-ended | short | common, information lost |
| Characters | small | very long | rare |
| Bytes | 256 | longest | never |
| Subwords (BPE and cousins) | chosen, fixed | moderate | never, with byte fallback |

The vocabulary size is a real trade-off, not a free knob.
Each token needs a row in the embedding matrix and a column in the output layer, so a bigger vocabulary costs parameters and makes the final softmax more expensive.
In exchange, text compresses into fewer tokens, which buys more effective context and fewer decode steps.
Model builders have moved toward larger vocabularies over time, largely to compress multilingual text and code better.

## 3. The pipeline from text to integers

Tokenization is a short pipeline, and each stage matters for the weird behaviors later in this post.

Follow the arrows: raw text is normalized, split into coarse chunks, broken into subword tokens by the learned merges, and only then mapped to integer IDs that index into the embedding table.
The dotted side notes are the details that cause surprises later.

```mermaid
flowchart TD
    A["Raw text"] --> B["Normalize"]
    B --> C["Pre-tokenize into chunks"]
    C --> D["Apply learned merges"]
    D --> E["Map tokens to IDs"]
    E --> F["Embedding lookup"]
    C -.-> C2["Split words, digits, spaces"]
    D -.-> D2["Never crosses a chunk"]
    E -.-> E2["Plus special tokens"]
```

Each stage in plain terms:

- Normalize: optional Unicode cleanup, such as NFC or NFKC normalization. Some tokenizers do almost nothing here so the transformation is perfectly reversible.
- Pre-tokenize: split text into chunks with a rule, usually a regex that separates letters, digits, punctuation, and whitespace. Merges never cross a chunk boundary, which is why " dog" and "dog." tokenize as you would expect rather than gluing the period to the next word.
- Apply merges: inside each chunk, run the BPE merges (or WordPiece or Unigram) to get subword pieces.
- Map to IDs: look each piece up in the vocabulary.
- Special tokens: add markers such as beginning-of-sequence, end-of-turn, or role tags used by the chat template.

Decoding runs the pipeline backwards: IDs to byte strings, concatenate, decode the bytes as UTF-8.

A detail that surprises people: leading spaces are usually part of the token.
" cat" (with a space) and "cat" (without) are different tokens with different IDs.
That is why "Cat", " cat", " Cat", and "CAT" can all be different token sequences that the model has to learn are related.

## 4. How BPE learns its vocabulary

BPE training is greedy and almost embarrassingly simple.

Look at the loop: count adjacent pairs, merge the winner everywhere, record the merge, and repeat until the vocabulary is the size you asked for.

```mermaid
flowchart TD
    A["Corpus as bytes"] --> C["Count adjacent pairs"]
    C --> D["Merge most frequent pair"]
    D --> E["Record merge, add token"]
    E --> G{"Vocab size reached?"}
    G -->|"no"| C
    G -->|"yes"| H["Save vocab and merges"]
```

The output is two artifacts: the vocabulary (token string to ID) and the ordered merge list.
The order matters, because encoding replays the merges in the order they were learned.

A toy example makes it concrete.
Say the corpus is just these words with these counts: "low" 5 times, "lower" 2 times, "newest" 6 times, "widest" 3 times.

- Start from characters: l o w, l o w e r, n e w e s t, w i d e s t.
- The pair "e s" appears in newest and widest: 6 + 3 = 9 times. It wins, so "es" becomes a token.
- Now "es t" appears 9 times. Merge it into "est".
- "l o" appears 5 + 2 = 7 times. Merge into "lo".
- "lo w" appears 7 times. Merge into "low".

After four merges, "lowest" (never seen in training) tokenizes as "low" + "est".
That is the whole trick: frequent fragments become reusable building blocks, and unseen words are assembled from them.

### Byte-level BPE

Running BPE on Unicode characters leaves a problem: there are far more possible characters than you want in a base vocabulary.
Byte-level BPE starts from the 256 possible byte values instead.
Every string in every language, including emoji and binary-looking junk, is a sequence of bytes, so nothing is ever unknown.
Merges then build up multi-byte tokens for common sequences, including the multi-byte UTF-8 encodings of common non-Latin characters.

The cost is that a rare character can be split mid-character into byte fragments that are meaningless on their own.
A model sometimes emits an invalid partial UTF-8 sequence while streaming, which is why streaming clients buffer bytes until they form a complete character.

### The cousins

- WordPiece: the scheme behind BERT-style models. It builds a vocabulary like BPE but picks merges by how much they improve the likelihood of the training data rather than raw pair frequency. Continuation pieces carry a "##" prefix.
- Unigram: start from a large candidate vocabulary and prune it, keeping the pieces that best explain the corpus under a simple probabilistic model. At encode time it can pick the most likely segmentation, or sample alternative segmentations during training as a regularizer.
- SentencePiece: a library, not an algorithm. It runs BPE or Unigram directly on raw text, treats the space as an ordinary symbol (shown as a special underscore-like character), and does not need language-specific pre-tokenization. That makes it popular for multilingual models.

For an engineer calling an API, the differences rarely matter.
What matters is that each model family has its own tokenizer, and token counts are not portable between them.

## 5. Encoding a string, step by step

Encoding replays the learned merges on new text.
For each pre-tokenized chunk, the tokenizer starts from bytes and repeatedly applies the highest-priority merge available until no merge applies.

This sequence shows the shape of what happens when your application sends a prompt: the tokenizer runs locally or inside the API, and the model only ever receives integers.

```mermaid
sequenceDiagram
    participant A as App
    participant T as Tokenizer
    participant M as Model
    A->>T: Tokenizers are weird
    T->>T: pre-split into 3 chunks
    T->>T: apply merges per chunk
    T->>M: IDs for Token, izers, are, weird
    M-->>T: next token IDs, one at a time
    T-->>A: decoded text stream
```

A few properties fall out of this:

- Deterministic: the same string always gives the same IDs for a given tokenizer.
- Not unique in principle: many token sequences decode to the same string, but the tokenizer only ever produces its canonical one. The model mostly saw canonical splits in training, so non-canonical splits look odd to it.
- Context-sensitive at chunk boundaries: "hello" at the start of a message and " hello" after a space are different tokens.

That last point produces a real bug class.
If your prompt ends with a trailing space, you have forced a split the model rarely saw, because in training data the space would have been glued to the next word.
Completions can get worse in subtle ways.
Some libraries handle this with "token healing": back up one token and let the model regenerate it with the prefix constrained.
The simpler fix is to not end prompts with whitespace.

## 6. How tokens drive cost, context, and latency

Every operational number you care about is denominated in tokens.

- Price: APIs charge per input token and per output token, usually with output priced higher.
- Context window: the limit covers system prompt, tools, history, retrieved documents, and the answer, all in tokens.
- Latency: prefill processes input tokens in parallel, then decode emits output tokens one at a time. Long outputs are slow outputs.
- Rate limits: many providers meter tokens per minute, not just requests per minute.

### A back-of-the-envelope example

Say you run a support assistant that handles 100k conversations a day.
Each turn sends a 1,500-token system prompt, 2,000 tokens of retrieved docs, 500 tokens of history, and gets back a 300-token answer.
These are illustrative numbers, not a benchmark.

- Input per turn: 1,500 + 2,000 + 500 = 4,000 tokens.
- Output per turn: 300 tokens.
- At 3 turns per conversation: 12,000 input and 900 output tokens per conversation.
- Per day: 1.2 billion input tokens and 90 million output tokens.

Now notice where the leverage is.
The system prompt is 37 percent of every input.
Trimming it from 1,500 to 750 tokens cuts input volume by almost a fifth, which beats most model-level optimizations, and prompt caching on that stable prefix cuts it further.
Pretty-printed JSON in retrieved docs is another quiet tax: indentation and repeated keys are tokens you pay for on every call.

Here is where a typical request's token budget goes, and which pieces you control.
Whatever is left after these three is the room the model has for its answer.

```mermaid
flowchart TD
    W["Context window"] --> S["System prompt and tools"]
    W --> H["Chat history"]
    W --> R["Retrieved docs"]
    S --> X["Stable: cache it"]
    H --> Y["Grows: trim it"]
    R --> Z["Varies: rank and cut"]
```

The stable parts (system prompt and tool definitions) should be cached and kept lean.
The growing parts (history) need a trimming or summarizing policy before they silently push out the answer budget.
The variable parts (retrieval) should be ranked so you can cut from the bottom when space runs short.

### Formats tokenize differently

Not all text is equally dense.
Rough patterns that hold across most tokenizers:

- Common English prose compresses well.
- Code compresses reasonably for popular languages, but whitespace, indentation, and unusual identifiers add up. Many newer tokenizers include merged tokens for runs of spaces to help with this.
- JSON pays for every brace, quote, and repeated key name.
- UUIDs, hashes, base64, and random IDs compress terribly, often close to one token per two or three characters.
- Numbers depend on the tokenizer: some split digits into groups, some split every digit.

If you stuff a prompt with long hashes or base64 blobs, you are paying a lot for content the model cannot reason about anyway.
Replace them with short handles and map back in code.

## 7. The multilingual tax

A tokenizer's vocabulary reflects its training mix.
If most of that mix is English, English words get whole-word tokens and other languages get split into smaller pieces.

The same sentence can take noticeably more tokens in Hindi, Thai, Amharic, or Burmese than in English.
For scripts that the tokenizer barely saw, byte-level BPE falls back to raw UTF-8 bytes, and many of those characters take 3 bytes each.
Multiples of several times the English token count are possible for the same meaning.

The consequences stack up for users of those languages:

- Higher cost per request for the same content.
- Less effective context, because the same window holds fewer words.
- Slower responses, because the model emits more tokens per answer.
- Possibly weaker quality, because the model sees fragmented pieces with less consistent meaning.

What you can do about it:

- Measure tokens per character or per word for each language in your traffic. Do not assume English ratios.
- Pick models whose tokenizers were trained on broader multilingual data. Larger, more multilingual vocabularies have generally reduced this gap.
- Set per-language context and output budgets instead of one global character limit.
- If you translate to English internally, account for translation error before celebrating the token savings.

## 8. Failure modes caused by tokenization

Many "the model is dumb" moments are really "the model cannot see that" moments.

The classic is counting letters.
Ask how many r's are in "strawberry" and the model might see something like "str" + "aw" + "berry".
It has no direct view of the individual characters inside each token.
It has to recall spelling as a learned fact about each token, which it does imperfectly.

This diagram shows the gap between what you see and what the model receives.

```mermaid
flowchart TD
    A["You see: s t r a w b e r r y"] --> B["Tokenizer"]
    B --> C["Model sees: 3 opaque IDs"]
    C --> D{"Spelling memorized?"}
    D -->|"yes"| E["Correct count"]
    D -->|"partly"| F["Plausible wrong count"]
```

The same root cause shows up in a family of tasks:

- Reversing a string or a word.
- Counting characters, words, or syllables precisely.
- Rhymes and puns that depend on spelling or sound rather than meaning.
- Character-level edits such as "change the third letter".
- Arithmetic on long numbers, when digits are chunked into irregular groups that do not line up with place value. Tokenizers that split numbers into single digits or fixed groups make this much easier for the model.
- Exact length constraints such as "write exactly 50 characters".

Other tokenization quirks worth knowing:

- Glitch tokens: strings that became tokens because they were frequent in the tokenizer's training data but were rare in the model's training data. The model never learned what they mean, and prompting with them has produced bizarre outputs in some models.
- Whitespace sensitivity: trailing spaces, tabs versus spaces, and unusual Unicode spaces change the token sequence and can change behavior.
- Case sensitivity: "Apple", "apple", and "APPLE" are unrelated IDs that the model learns to connect, and all-caps text often tokenizes into more pieces.
- Lookalike characters: Unicode homoglyphs look identical to you and are completely different bytes to the tokenizer. This matters for filters and for prompt injection defenses that match on strings.

### What actually works

- Do character-level work in code. Have the model call a tool or write a short function for counting, reversing, or validating lengths.
- Ask the model to spell the word out with separators first ("s-t-r-a-w..."), which forces one character per token, then count. This helps, but it is a workaround, not a guarantee.
- Normalize Unicode and whitespace before tokenization for anything security-relevant.
- Never rely on the model to enforce exact length limits. Validate and truncate in code.

## 9. Practical guide for engineers

Here is how I would handle tokenization on a real project.

- Use the model's own tokenizer library to count tokens in your budget checks, tests, and cost dashboards. Counts from a different model family can be off by a meaningful margin.
- Log input and output token counts per request, split by prompt section if you can. Most cost surprises are one section that grew quietly.
- Keep stable prefixes stable. System prompts and tool schemas that do not change byte for byte between calls are what make prompt caching work.
- Minify structured data in prompts. Drop indentation, shorten keys, and remove fields the model does not need.
- Replace long opaque IDs with short local handles and map them back after the call.
- Budget per language. Measure your actual multilingual traffic and set context and output limits accordingly.
- Do not end prompts with trailing whitespace, and be consistent about newlines in templates.
- Route spelling, counting, exact formatting, and math to tools.
- When you switch models, re-measure. A new tokenizer changes cost, context headroom, and sometimes behavior on edge cases.

| Do | Do not |
|---|---|
| Count with the exact tokenizer | Estimate from characters in production |
| Measure per language | Assume English ratios everywhere |
| Cache stable prefixes | Reorder system prompt pieces per request |
| Minify JSON in prompts | Send pretty-printed payloads |
| Use tools for character tasks | Trust the model to count letters |

Tokens are the unit of everything you pay for and everything the model can see, so treat the tokenizer as part of your system, not a hidden detail of someone else's.
