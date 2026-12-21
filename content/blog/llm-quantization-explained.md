## 1. TL;DR

Quantization stores a model's numbers in fewer bits.
A 16-bit weight becomes an 8-bit or 4-bit integer plus a shared scale factor, and the model gets smaller and usually faster.

The core trade is simple to state.
You give up some precision in exchange for memory, bandwidth, and cost.
The hard part is knowing how much precision you can give up before the model gets noticeably dumber on your task.

What actually gets quantized:

- Weights: the learned parameters. Fixed after training, easy to quantize carefully offline. This is where most of the savings come from.
- Activations: the intermediate values flowing through the network at inference time. They change with every input and have nasty outliers, so they are much harder to squeeze.
- KV cache: the stored keys and values for every token in context. For long contexts it can rival the weights in size, and it quantizes reasonably well.

Default picks, as rules of thumb:

- Serving on datacenter GPUs with headroom: 16-bit, or 8-bit (int8 or fp8) if the hardware supports it well. 8-bit is close to lossless for most models.
- Fitting a model onto a smaller GPU or a laptop: 4-bit weight-only quantization with a calibrated method and a small group size.
- Below 4 bits: only when nothing else fits, and only after you have measured it on your own task.
- A bigger model at 4 bits often beats a smaller model at 16 bits for the same memory. Test that trade before you pick.

Checklist:

- Decide what you are optimizing: memory to fit, throughput per GPU, or latency per token.
- Quantize weights first, activations only if your kernels and hardware reward it.
- Use a calibration set that looks like your real traffic.
- Evaluate on your own task, not just perplexity.
- Re-check long-context and reasoning-heavy prompts specifically, because they degrade first.

## 2. Why bits matter more than FLOPs

A model's parameter count multiplied by bytes per parameter is the first number to know.

Take a 7 billion parameter model as a round example:

| Format | Bytes per weight | Weights only |
|---|---|---|
| fp32 | 4 | about 28 GB |
| fp16 or bf16 | 2 | about 14 GB |
| int8 or fp8 | 1 | about 7 GB |
| int4 | 0.5 | about 3.5 GB, plus scale overhead |

That table alone decides whether a model fits on a given device.
But size is not the only reason quantization helps.

Generating text one token at a time is mostly limited by memory bandwidth, not by arithmetic.
To produce each new token, the GPU has to stream every weight from memory through the compute units.
At small batch sizes the compute units sit idle waiting for bytes.

Here is the back-of-the-envelope version.
Say your GPU moves about 1 TB per second from memory.
A 14 GB model in 16-bit can be read at most about 70 times per second, so a single stream tops out near 70 tokens per second before any other overhead.
The same model at 4 bits is about 3.5 GB, so the ceiling moves to roughly 280 tokens per second.
Real numbers land well below these ceilings, but the ratio is the point: fewer bytes per weight means more tokens per second when you are bandwidth-bound.

```mermaid
flowchart TD
    W[("Weights in GPU memory")] -->|"stream every weight"| C["Compute units"]
    C --> T["One new token"]
    T --> Q{"Fewer bytes per weight?"}
    Q -->|"yes"| F["Less to stream, faster decode"]
    Q -->|"no"| S["Bandwidth is the ceiling"]
```

Read the top chain as one step of the decode phase: each new token requires one full pass over the weights, and then the loop repeats.
The question at the bottom is why weight-only quantization speeds up generation even when the math still happens in 16-bit.

Prefill, the phase that processes your prompt, is different.
It handles many tokens at once, so it is compute-bound, and weight-only quantization does little for it.
If your workload is dominated by long prompts and short answers, quantizing weights helps memory but may not help latency much.

## 3. How a number gets quantized

The basic operation is a linear mapping from floats to a small integer range.

For symmetric int8, you pick a scale `s` so the largest absolute value in a block maps to 127:

```
s = max(|w|) / 127
q = round(w / s)          # stored as int8
w_hat = q * s             # what the kernel uses at runtime
```

Asymmetric quantization adds a zero point so the integer range can cover a lopsided distribution, for example values that are mostly positive.
It costs one extra stored number per block and usually buys a bit of accuracy at low bit widths.

```mermaid
flowchart TD
    A["fp16 weights in a block"] --> B["Find max absolute value"]
    B --> C["Compute scale"]
    C --> D["Divide and round"]
    D --> E[("Store int4 codes plus scale")]
    E --> F["At runtime: code times scale"]
    F --> G["Approximate fp16 weight"]
```

The diagram shows the whole idea: you store small integer codes plus one scale per block, and at runtime you multiply them back out.
The error you introduce is the rounding error in step four.

### Granularity: how many numbers share a scale

The block that shares a scale is the most important design choice after bit width.

- Per-tensor: one scale for a whole matrix. Cheapest, but one outlier ruins precision for everything else.
- Per-channel: one scale per output row. The standard for int8 weights.
- Per-group: one scale per small group of consecutive weights, say 32, 64, or 128. The standard for 4-bit weights.

Smaller groups mean less error and more overhead.
With 16-bit scales and a group size of 128, the scale adds 16 / 128 = 0.125 bits per weight, so "4-bit" is really about 4.1 to 4.25 bits once you count zero points.
With a group size of 32 it is closer to 4.5 bits.
That overhead is worth it at 4 bits and below.

### Why activations are harder

Weights in trained transformers are mostly well behaved.
Activations are not.
A small number of hidden dimensions carry values far larger than the rest, and these outlier features show up consistently in larger models.

If you quantize a whole activation tensor with one scale, the outliers set the scale, and every normal value gets rounded to zero or close to it.
The model loses information it depends on.

The common fixes:

- Keep activations in 16-bit and quantize only weights. This is the most popular option for 4-bit.
- Handle outlier channels separately in higher precision and quantize the rest.
- Mathematically shift the difficulty from activations into weights by rescaling channels, so both end up in a range that 8-bit can represent. This is the idea behind smoothing approaches for W8A8 (8-bit weights and 8-bit activations).
- Use fp8 instead of int8 for activations. A float format has dynamic range built in, so it tolerates outliers far better than a fixed integer grid.

## 4. Post-training quantization vs quantization-aware training

There are two ways to arrive at a quantized model.

Post-training quantization (PTQ) takes a finished model and converts it.
No training loop, no gradients over the full dataset, usually minutes to a few hours on one GPU.
Almost every quantized model you download was produced this way.

Quantization-aware training (QAT) simulates quantization during training or fine-tuning.
The forward pass rounds weights (and sometimes activations) to the target grid, so the loss sees the quantization error.
The backward pass passes gradients straight through the rounding step as if it were the identity, a trick called the straight-through estimator.
The model learns weights that survive rounding.

```mermaid
flowchart TD
    M["Trained fp16 model"] --> Q{"Which path?"}
    Q -->|"PTQ"| P1["Run calibration samples"]
    Q -->|"QAT"| Q1["Insert fake quantization"]
    P1 --> P2["Choose scales, round"]
    Q1 --> Q2["Fine-tune on real data"]
    P2 --> O["Quantized model"]
    Q2 --> O
```

The PTQ branch is cheap and needs only a small calibration set.
The QAT branch costs a training run but lets the model adapt to the lower precision, which matters most at very low bit widths.

| | PTQ | QAT |
|---|---|---|
| Cost | minutes to hours, one GPU | a fine-tuning run |
| Data needed | a few hundred representative samples | a real training set |
| Quality at 8-bit | close to lossless | close to lossless |
| Quality at 4-bit | good with a calibrated method | better |
| Quality at 2 to 3 bits | often degrades badly | the realistic way to get there |
| Who does it | you, on any open model | usually the model publisher |

My default is PTQ for everything at 4 bits and above.
QAT is worth it when the model publisher ships a QAT checkpoint, or when you are deploying a model at a scale where a training run is cheap compared to the inference bill.

## 5. Calibrated PTQ methods, described generically

Plain round-to-nearest (RTN) quantization rounds each weight independently.
At 8 bits that works fine.
At 4 bits it leaves accuracy on the table, because it ignores which weights matter most.

The well-known 4-bit methods all use a small calibration set to decide how to round.

### Error-compensating quantization (GPTQ-style)

GPTQ quantizes a layer's weights one column at a time.
After rounding a column, it adjusts the not-yet-quantized weights to compensate for the error it just introduced, using second-order information estimated from calibration activations.
The layer's output on real inputs stays close to the original, even though each individual weight moved.

It is weight-only, works layer by layer, and needs a GPU and a calibration pass, but no training.

### Activation-aware quantization (AWQ-style)

AWQ starts from an observation: a small fraction of weight channels matter far more than the rest, and you can find them by looking at which input channels have large activations.
Instead of keeping those channels in higher precision, it scales them up before quantization so their relative rounding error shrinks, and folds the inverse scale into the neighboring operation.
The result is still uniform 4-bit, which keeps kernels simple and fast.

### Block-quantized file formats for local inference (GGUF family)

The GGUF file format, used by llama.cpp and the tools built on it, packages a model with its quantized weights for CPU and consumer GPU inference.
Its quantization types follow a naming pattern that encodes the bit width and a variant.
Speaking generically:

- The simple types quantize fixed-size blocks of weights with one scale per block, sometimes with a minimum value too.
- The "k-quant" types use super-blocks that contain smaller sub-blocks with their own quantized scales, which squeezes more accuracy out of the same average bit budget.
- The mixed variants spend more bits on the tensors that are most sensitive, such as some attention and output projections, and fewer elsewhere.
- Some variants use an importance matrix computed from calibration text to decide where precision matters.

The practical reading: an 8-bit GGUF type is near lossless, the mid-sized 4-bit and 5-bit k-quant variants are the usual sweet spot for local use, and the 2-bit and 3-bit types are for when you have no other way to fit the model.

### fp8 and other float formats

Newer datacenter GPUs support 8-bit floating point in hardware.
fp8 keeps an exponent, so it covers a wide dynamic range and handles activation outliers far better than int8.
That makes W8A8 in fp8 attractive: real compute speedups in both prefill and decode with little accuracy loss, as long as your hardware and serving stack support it.

## 6. What you actually lose

Quantization error does not show up evenly.
It concentrates in a few places, and they are the places that matter for hard prompts.

Smaller models suffer more.
A large model has redundancy that absorbs rounding noise.
A small model at 4 bits loses a larger share of its capability than a large model at 4 bits.

Long contexts suffer more.
Small errors in attention scores compound across thousands of tokens, and a quantized KV cache adds its own error on top.
A model that looks fine on short chat can get noticeably worse at retrieving one fact from deep inside a long document.

Multi-step reasoning suffers more.
Math, code, and long chains of logic depend on many steps going right.
A small per-token degradation compounds over a long answer.

Rare knowledge suffers more.
Facts the model saw rarely in training are stored more fragilely, and they are the first to blur.

Perplexity hides most of this.
Perplexity on generic text barely moves between 16-bit and a good 4-bit quant, which is why it makes quantization look free.
Task evals on your own prompts tell the real story.

```mermaid
flowchart TD
    A["Pick candidate quant levels"] --> B["Run your task eval set"]
    B --> C["Add long-context probes"]
    C --> D["Add reasoning and code probes"]
    D --> E{"Within tolerance of fp16?"}
    E -->|"yes"| F["Measure speed and memory"]
    E -->|"no"| G["Go up one level"]
    G --> B
    F --> H["Ship the smallest that passes"]
```

This is the evaluation loop I run: compare each candidate against the 16-bit baseline on the prompts that break first, and only then look at speed.
Picking by speed first and checking quality later is how quantized models ship with silent regressions.

## 7. Speed is not automatic

Smaller weights do not guarantee faster inference.
The speedup depends on whether your kernels and hardware actually exploit the format.

- Weight-only 4-bit speeds up decode at small batch sizes, because decode is bandwidth-bound. The kernel dequantizes weights on the fly and does the math in 16-bit.
- At large batch sizes the workload becomes compute-bound, and the dequantization work starts to cost time. Weight-only quantization can then be roughly neutral or even slower than 16-bit.
- W8A8 (int8 or fp8 for both weights and activations) uses lower-precision tensor cores for the math itself, so it helps prefill and high-batch serving too.
- On CPUs and Apple silicon, memory bandwidth is the bottleneck almost all the time, so lower bit widths translate fairly directly into speed.

The KV cache deserves its own decision.
For a long-context, high-concurrency service, the cache for all active sequences can take more memory than the weights.
Quantizing it to 8 bits roughly doubles how many concurrent tokens fit, which directly raises throughput.
Check long-context quality after you do it.

## 8. A worked example: fitting a model on one GPU

Say you want to serve a 70 billion parameter model and you have a single GPU with 80 GB of memory.
These are round numbers for illustration.

- At 16-bit, the weights alone are about 140 GB. It does not fit.
- At 8-bit, about 70 GB. It fits, but leaves around 10 GB for the KV cache and runtime, which limits you to a handful of concurrent long-context requests.
- At 4-bit with group size 128, about 35 to 37 GB. That leaves over 40 GB for KV cache and batching headroom.

Now compare against an alternative: a 30 billion parameter class model at 16-bit is about 60 GB, which also fits.

The honest answer to "which is better" is: evaluate both.
In many cases the larger model at 4 bits beats the smaller model at full precision on quality, because parameter count buys more than precision does.
But the 4-bit large model is slower per token at the same batch size than an equally sized small model would be, and its quality on long-context or rare-knowledge prompts may regress more than the averages suggest.

## 9. Do and don't

Do:

- Quantize weights before you think about activations.
- Use per-group scales at 4 bits and below.
- Calibrate on data that matches your traffic, including the language and the domain.
- Keep the 16-bit model around as a baseline for every eval.
- Treat the KV cache as a separate quantization decision.

Don't:

- Judge a quant by perplexity alone.
- Assume a smaller file means faster serving at your batch size.
- Stack quantization with other aggressive compression (pruning, very low-rank adapters) without re-evaluating the combination.
- Compare quality across quant formats from different tools without running the same eval on each.
- Go below 4 bits for production without a task eval that proves it holds up.

## 10. How I pick a level

This decision chain asks one memory question per level, and each "no" drops you to the next smaller format.

```mermaid
flowchart TD
    Q1{"16-bit fits with headroom?"}
    Q1 -->|"yes"| A["16-bit, or fp8 if fast"]
    Q1 -->|"no"| Q3{"8-bit fits?"}
    Q3 -->|"yes"| C["8-bit weights"]
    Q3 -->|"no"| D{"4-bit fits?"}
    D -->|"yes"| E["Calibrated 4-bit, small groups"]
    D -->|"no"| F["Smaller model or more GPUs"]
```

Start at the top and stop at the first answer that fits your memory budget with room for the KV cache.
Note that the last box is not "go to 2 bits": a smaller model at 4 bits is usually a better product than a big model crushed below 4.

The decision in practice:

- Production API on modern datacenter GPUs: fp8 weights and activations if supported, otherwise 16-bit, with an 8-bit KV cache for long-context workloads.
- Self-hosting on one or two consumer GPUs: a calibrated 4-bit weight-only quant from a reputable converter, then test it.
- Laptop or edge: a 4-bit or 5-bit block-quantized local format, and pick the model size that leaves memory for your context length.
- Anything below 4 bits: a QAT checkpoint from the publisher, or a smaller model.

Quantization is the cheapest performance win available for LLM inference, as long as you measure what it costs on the prompts you actually serve.
