## 1. TL;DR

A transformer is a stack of identical blocks that repeatedly does two things to a sequence of vectors, one vector per token:

- Attention: every token looks at other tokens and pulls in the information it needs.
- MLP: every token thinks about what it gathered, on its own, in parallel.

Attention is a soft dictionary lookup.
Each token emits a query ("what am I looking for"), a key ("what do I contain"), and a value ("what I will hand over if picked").
A token's output is a weighted average of other tokens' values, weighted by how well its query matches their keys.

The other pieces exist to make that work:

- Multi-head attention runs several smaller lookups in parallel so different heads can track different relationships.
- Positional information is injected because attention on its own has no idea about word order.
- Residual connections and normalization let you stack dozens of blocks without training falling apart.
- A causal mask stops each token from peeking at future tokens, which turns the stack into a next-token predictor.

Why it won:

- Training is parallel across the whole sequence, unlike recurrent networks that walk token by token.
- Almost all the work is large matrix multiplications, which is exactly what GPUs are built for.
- The block is uniform, so scaling is mostly "more layers, wider vectors, more data", and quality has improved fairly predictably as all three grow.

What it costs:

- Attention compute grows with the square of sequence length.
- During generation, every past token's keys and values must be kept in memory, so long contexts are memory-hungry.

Checklist for reading any model card:

- Layers, model width, and number of heads: these set parameter count and per-token compute.
- Number of key-value heads: this sets the memory cost of long contexts.
- Position scheme and trained context length: these set how far the model can reliably look.
- Vocabulary size: this sets the embedding and output layer cost.

## 2. The problem attention solves

A language model is trained on one task: given the tokens so far, predict the next one.

To predict well, each position needs information from other positions.
In "The cat sat on the mat because it was tired", the representation of "it" is only useful if it carries something about "cat".
In code, a closing bracket needs to know which bracket it closes.

Before transformers, the standard tool was the recurrent network.
It reads tokens one at a time and carries a hidden state forward.
That has two problems.

- Sequential: step 500 cannot start until step 499 is done, so training cannot use the parallelism of modern hardware across the sequence.
- Bottlenecked: everything about the first 499 tokens has to squeeze through one fixed-size state vector. Long-range details fade.

This diagram contrasts the two shapes.
In the recurrent shape, information about token 1 has to pass through every step to reach token 4.
In the attention shape, token 4 reads from every earlier token directly, in one step.

```mermaid
flowchart TD
    subgraph rnn ["Recurrent"]
        R1["Token 1"] --> R2["Token 2"]
        R2 --> R3["Token 3"]
        R3 --> R4["Token 4"]
    end
    subgraph att ["Attention"]
        A1["Token 1"] --> A4["Token 4"]
        A2["Token 2"] --> A4
        A3["Token 3"] --> A4
    end
    R4 ~~~ A2
```

Attention makes the path between any two tokens one hop long, and computes all those hops at once with matrix math.

## 3. Queries, keys, and values

Every token enters a layer as a vector, say of width d (often a few thousand numbers).
Attention produces three new vectors from it with three learned weight matrices:

- Query q: what this token is looking for.
- Key k: what this token offers to others who are looking.
- Value v: the content this token passes along if someone attends to it.

The lookup for one token works like this:

1. Compare its query with every key using a dot product. A high dot product means a good match.
2. Divide the scores by the square root of the key width. Without this, scores grow with vector size and the softmax saturates into a hard one-hot choice that trains badly.
3. Apply softmax so the scores become weights that are positive and sum to 1.
4. Output the weighted sum of the values.

In matrix form for a whole sequence at once:

```
Attention(Q, K, V) = softmax(Q K^T / sqrt(d_k) + mask) V
```

Follow one head of attention from input vectors to output vectors.
The mask is what makes it causal in a decoder.

```mermaid
flowchart TD
    X["Token vectors X"] --> Q["Q = X Wq"]
    X --> K["K = X Wk"]
    X --> V["V = X Wv"]
    Q --> S["Scores: Q times K"]
    K --> S
    S --> M["Scale, mask, softmax"]
    M --> O["Weights times V"]
    V --> O
    O --> Y["Output vectors"]
```

Why separate queries and keys instead of comparing token vectors directly?
Because "what I am looking for" and "what I am" are different questions.
The pronoun "it" is looking for a noun that could be the subject.
The noun "cat" advertises that it is an animate noun.
Separate projections let the model learn those asymmetric roles.

Why separate values from keys?
Because the feature that makes a token findable is not necessarily the information you want to copy.
You might find a token by its grammatical role and then copy its meaning.

### The causal mask

In a decoder, position t may only attend to positions up to t.
The mask adds negative infinity to every score where the key comes after the query, so softmax gives those positions zero weight.

That one constraint is what lets you train on a whole document at once.
Every position predicts its next token in the same forward pass, and none of them can cheat by reading the answer.
A 2,000-token training sequence gives 2,000 prediction examples for the price of one pass.

### A tiny worked example

Take "it" in "the cat sat because it was tired", and pretend there are only three earlier tokens worth considering.
Say the raw dot products between the query for "it" and the keys come out as 4.0 for "cat", 1.0 for "sat", and 0.5 for "because".
These are made-up numbers to show the mechanics.

- Softmax of (4.0, 1.0, 0.5) is roughly (0.93, 0.05, 0.03).
- The output for "it" is about 93 percent of the value vector for "cat", plus small amounts of the others.

After this layer, the vector at the "it" position carries information about the cat.
Later layers can use that to predict that "tired" applies to the cat, or that the next pronoun should agree with it.

## 4. Multi-head attention

One attention lookup produces one weighted average per token.
That is a single focus, and language has many relationships to track at once: syntax, coreference, nearby words, matching brackets, the previous occurrence of the same name.

Multi-head attention splits the width into several heads.
With width 4,096 and 32 heads, each head works in 128 dimensions with its own query, key, and value projections.
The heads run in parallel, their outputs are concatenated back to full width, and a final output projection mixes them.

Look at how the input fans out to independent heads and then merges back into one vector per token.

```mermaid
flowchart TD
    X["Token vectors"] --> H1["Head 1"]
    X --> H2["Head 2"]
    X --> H3["Head h"]
    H1 --> C["Concatenate"]
    H2 --> C
    H3 --> C
    C --> W["Output projection"]
    W --> Y["Back to full width"]
```

The cost is about the same as one big head of full width, because each head is proportionally smaller.
What you gain is several independent lookups instead of one.

Interpretability work has found heads that do recognizable jobs, such as attending to the previous token or copying a pattern seen earlier in the context.
Many heads are less legible, and some can be pruned with little loss.
For engineering purposes the right mental model is simply "several parallel lookups, each free to specialize".

### Sharing keys and values across heads

Modern decoder models often give queries many heads but share keys and values among groups of query heads.
Multi-query attention uses a single key-value head for all queries.
Grouped-query attention uses a few.
Quality stays close to full multi-head attention, and the memory needed to store past keys and values during generation drops by the sharing factor.
When a model card lists a separate "KV heads" number, this is what it means.

## 5. Where word order comes from

Attention by itself is order-blind.
Shuffle the input tokens and each token gets the same set of scores, just in a different order.
"Dog bites man" and "man bites dog" would look identical apart from the mask.

So position has to be injected.
The main approaches:

- Absolute position embeddings: add a vector to each token embedding that encodes its index. The original transformer used fixed sine and cosine patterns. Others learn a vector per position. Both tie the model to the lengths it saw in training.
- Rotary position embeddings (RoPE): rotate each query and key vector by an angle that depends on its position. The dot product between a rotated query and a rotated key then depends on their relative distance, not their absolute indices. This is the common choice in current open decoder models.
- Attention biases such as ALiBi: add a penalty to attention scores that grows with distance, so the model prefers nearby tokens unless something far away matches strongly.

The practical consequence for engineers is context length.
A model trained on sequences up to some length has only learned to use position patterns up to that length.
Techniques that rescale rotary angles can stretch the window after training, usually with some fine-tuning, but "supports a long context" and "uses a long context well" are different claims.
Test retrieval from the middle and the end of long prompts with your own data before trusting a big window.

## 6. The block and the stack

A transformer block wraps attention and an MLP in residual connections.

The residual stream is the key idea.
Each token has one vector that flows up through the whole network.
Each sublayer reads from that vector, computes something, and adds its result back.
Nothing overwrites the stream.
Each layer contributes an edit.

Follow the main path up the middle and the skip paths on the side.
Modern models normalize before each sublayer, which keeps training stable at depth.

```mermaid
flowchart TD
    I["Residual stream in"] --> N1["Norm"]
    N1 --> AT["Multi-head attention"]
    AT --> P1["Add to stream"]
    I -.->|"skip"| P1
    P1 --> N2["Norm"]
    N2 --> FF["MLP"]
    FF --> P2["Add to stream"]
    P1 -.->|"skip"| P2
```

The two sublayers have very different jobs:

- Attention moves information between positions. It is the only place tokens talk to each other.
- The MLP works on each position independently. It expands the vector to a wider hidden size (often around 3 to 4 times wider), applies a nonlinearity, and projects back. A common mental model is that this is where much of the model's stored knowledge and feature computation lives.

### The decoder-only stack

Almost every current chat and code model is decoder-only.
The full forward pass is short to describe:

1. Tokenize the text into IDs.
2. Look up each ID in the embedding table to get a vector.
3. Run the vectors through N identical blocks.
4. Apply a final norm.
5. Multiply by the output matrix (the unembedding) to get one score per vocabulary entry: the logits.
6. Turn the last position's logits into a probability distribution and sample the next token.
7. Append that token and repeat.

During training, step 6 happens at every position at once, compared against the real next tokens.
During generation, only the last position matters, and the loop runs once per output token.
The keys and values for earlier tokens do not change, so inference engines cache them instead of recomputing them.
That cache is why long conversations eat GPU memory.

| Architecture | What it sees | Typical use |
|---|---|---|
| Encoder-only | all tokens both ways | classification, embeddings, search |
| Encoder-decoder | encoder both ways, decoder causal | translation, some summarization |
| Decoder-only | causal, left to right | chat, code, general generation |

Decoder-only won for general models because one objective (predict the next token) on one stack covers almost every task, and the same model can both read and write.

## 7. The numbers, roughly

You can estimate a model's size and cost from three numbers: layers L, width d, and vocabulary size V.

Per block, ignoring small terms:

- Attention projections (query, key, value, output): about 4 d squared parameters with full multi-head attention.
- MLP with a hidden size around 4d: about 8 d squared parameters.
- Total: about 12 d squared per layer.

Worked example with round numbers similar to common 7B-class models: d = 4,096, L = 32, V = 32,000.

- Per layer: 12 times 4,096 squared is about 200 million parameters.
- All layers: 32 times that is about 6.4 billion.
- Embedding and output tables: 2 times 32,000 times 4,096 is about 0.26 billion if they are not shared.
- Total: roughly 6.7 billion, which is where the "7B" label comes from.

Compute per generated token is roughly 2 floating point operations per parameter, so about 13 to 14 billion operations for this model, plus the attention scores themselves.
Those scores grow with context length: each new token compares its query against every cached key, in every layer.

Memory for the cache of past keys and values per token is 2 (keys and values) times layers times KV heads times head width times bytes per number.
With 32 layers, 32 KV heads, head width 128, and 2-byte numbers, that is about 0.5 MB per token.
A 4,000-token conversation is about 2 GB of cache for one user.
Grouped-query attention with 8 KV heads cuts that by 4 times.
This is why KV heads matter so much for serving cost.

## 8. Why it scales, and where it strains

The reasons transformers scaled better than what came before are mostly engineering reasons.

- Parallel training: every position in a sequence is processed in the same pass. Recurrent models had to step through time.
- Hardware fit: projections, attention, and MLPs are dense matrix multiplications, the operation accelerators do best.
- Uniform blocks: the same block repeated L times is easy to shard across devices by layer, by width, or by sequence.
- Short paths: any token can reach any other in one attention hop, so long-range dependencies do not have to survive many steps of recurrence.
- Predictable returns: across many reported experiments, loss has improved smoothly as parameters, data, and compute grow together, which made large training runs a planning exercise rather than a gamble.

The strains are equally concrete.

- Quadratic attention: a sequence of n tokens builds n by n scores per head per layer. Fused kernels like FlashAttention avoid storing the full score matrix and make this much cheaper in memory, but the compute still grows quadratically.
- KV cache growth: memory grows with layers, KV heads, context length, and the number of concurrent users. Serving long contexts at scale is often limited by memory, not arithmetic.
- Sequential decoding: training is parallel, but generation still emits one token per forward pass. Latency is roughly output length times time per step.
- Position limits: models are reliable up to the lengths and patterns they trained on, and degrade in hard-to-predict ways beyond that.

Here is the generation loop, which shows where the cache and the sequential step sit.

```mermaid
flowchart TD
    P["Prompt tokens"] --> F["Prefill: one parallel pass"]
    F --> KV[("KV cache")]
    F --> D["Decode one token"]
    KV --> D
    D --> A["Append keys and values"]
    A --> KV
    D --> Q{"Stop token or limit?"}
    Q -->|"no"| D
    Q -->|"yes"| OUT["Return text"]
```

Prefill is compute-heavy and parallel.
Decode is a tight loop that reads the whole cache and all the weights for every single token.
Most of the inference engineering you hear about, from batching to cache paging to speculative decoding, is about making that loop cheaper.

## 9. What to take away

The mental model I would keep:

- A token's vector is a running notebook. Each layer reads it and writes an edit back.
- Attention is how tokens read each other's notebooks. Query asks, key advertises, value delivers.
- Heads are parallel lookups. KV heads are the memory bill for remembering the past.
- The MLP is per-token computation on what was gathered.
- Position is injected, not inherent, and its training range is a real limit.
- Training is parallel, generation is sequential, and that asymmetry drives most serving costs.

When you evaluate or deploy a model, these are the questions that follow from the architecture:

- How many layers, how wide, and how many KV heads? That gives you parameter memory and per-token cache memory.
- What context length was it trained on, and how does it do on retrieval at the far end of that length with your data?
- What is your typical prompt length versus output length? Prefill-heavy and decode-heavy workloads need different serving setups.
- How many concurrent sequences do you need? Multiply the per-token cache by context length and concurrency before you pick hardware.

Once you see a transformer as lookups plus per-token computation on a shared stream, most of its strengths and costs stop being surprising.
