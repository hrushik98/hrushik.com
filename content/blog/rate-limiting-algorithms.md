## 1. TL;DR

A rate limiter answers one question per request: has this caller used up its allowance?
The five classic algorithms differ in how they remember past usage, and that choice decides accuracy, memory, and how bursty traffic is allowed to be.

- Fixed window: one counter per time window. Cheapest, but allows up to double the limit around window boundaries.
- Sliding log: store every request timestamp. Exact, but memory grows with the limit.
- Sliding window counter: two fixed-window counters blended by time. Close to exact, two numbers per key.
- Token bucket: tokens refill at a steady rate up to a cap, each request spends one. Allows controlled bursts. Two numbers per key.
- Leaky bucket: requests drain at a constant rate. Smooths traffic into a steady stream.

Default picks:

- Public API limits per key or per user: token bucket. Bursts are natural for clients, and the rate and burst size are easy to explain.
- Simple quotas like "1,000 per hour": sliding window counter.
- Protecting a fragile downstream that needs a steady input rate: leaky bucket as a queue.
- Billing-grade exact counts over small limits: sliding log.

Across many servers, keep the state in a shared store and update it atomically, usually with a single script in Redis.
Decide in advance whether the limiter fails open or closed when that store is down.

Checklist:

- Return 429 with a Retry-After header when you reject.
- Expose limit, remaining, and reset so clients can pace themselves.
- Key limits by the right identity: API key, user, tenant, or IP, not just one of them.
- Make the check atomic, and use one clock.
- Set limits from measured capacity, then load test the limiter itself.

## 2. Why and where to rate limit

Rate limiting is not just abuse prevention.
It protects you in several distinct ways:

- Capacity: keep total load under what your services and databases can handle.
- Fairness: stop one noisy tenant from starving everyone else.
- Cost: cap calls to expensive downstreams such as paid APIs or GPU-backed models.
- Security: slow down credential stuffing, scraping, and enumeration.

It also runs at several layers, each with a different identity and purpose.
Follow a request from the outside in.

```mermaid
flowchart TD
    C["Clients"] --> E["Edge or CDN"]
    E --> G["API gateway"]
    G --> S["Service"]
    S --> D[("Downstream or DB")]
    E -.-> E1["Per IP, coarse"]
    G -.-> G1["Per key or tenant"]
    S -.-> S1["Per expensive operation"]
```

The edge drops floods cheaply by IP before they cost you compute.
The gateway enforces the product's published limits per API key or tenant.
Services add targeted limits on expensive operations, such as exports, searches, or model calls, that the gateway cannot see in detail.

A limit has three parts: the identity (who), the scope (which endpoints or operations), and the policy (how many per how long, with how much burst).
Most bugs come from getting the identity wrong, such as limiting by IP when thousands of real users share one office or mobile carrier address.

## 3. Fixed window

Split time into windows, say one minute each.
Keep a counter per key per window.
Increment on each request, reject once the counter exceeds the limit.

```
key = f"rl:{user}:{now // 60}"
count = INCR key
if count == 1: EXPIRE key 60
allow = count <= limit
```

It is cheap and simple: one integer per active key, one atomic increment per request, and old windows expire on their own.

The flaw is the boundary.
The window resets all at once, so a client can spend the full limit at the end of one window and the full limit again at the start of the next.

This sequence shows a 100 per minute limit being hit with 200 requests in two seconds.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Limiter
    Note over L: window 1 counter at 0
    C->>L: 100 requests at 0:59
    L-->>C: all allowed
    Note over L: window 2 starts, counter 0
    C->>L: 100 requests at 1:00
    L-->>C: all allowed
    Note over C,L: 200 requests in about 2 seconds
```

Whether that matters depends on the limit's purpose.
For a daily quota, a doubled burst at midnight is harmless.
For protecting a service that can handle 100 requests a minute, a 2x spike is exactly the overload you were trying to prevent.

There is a second, quieter problem: synchronized resets.
If every client's window resets at the top of the minute, well-behaved clients that waited for the reset all retry at once.

## 4. Sliding log

Keep a log of request timestamps per key.
On each request, drop timestamps older than the window, count the rest, and allow if the count is under the limit.

In Redis this is usually a sorted set scored by timestamp:

```
ZREMRANGEBYSCORE key 0 (now - window)
count = ZCARD key
if count < limit: ZADD key now request_id
EXPIRE key window
```

It is exact.
There is no boundary effect because the window really slides with every request.

The cost is memory and work proportional to the limit.
A limit of 10,000 per hour means storing up to 10,000 entries per key, and every check touches that set.
Rejected requests also need a policy: if you log them too, a client that keeps hammering stays locked out longer, which may or may not be what you want.

Sliding logs make sense when limits are small, accuracy matters (for example, "5 password attempts per 15 minutes"), or you need the actual timestamps for auditing.

## 5. Sliding window counter

The sliding window counter gets most of the sliding log's accuracy with the fixed window's memory.

Keep counters for the current window and the previous one.
Estimate the count over the last full window by assuming requests in the previous window were spread evenly:

```
estimate = current_count + previous_count * (1 - elapsed_in_current / window)
```

A worked example with a 100 per minute limit:

- Previous minute had 80 requests.
- Current minute so far has 30 requests.
- We are 15 seconds into the current minute, so 25 percent elapsed and 75 percent of the previous window still overlaps.
- Estimate: 30 + 80 times 0.75 = 90. Under 100, so allow.

The approximation is wrong when the previous window's traffic was bunched up.
If all 80 came in its last second, the true count over the last minute is 110, and you allowed a request you should have rejected.
In practice the error is small and bounded, and you never get the full 2x boundary burst of a fixed window.

Two integers per key, two reads and one increment per request, and no boundary spike.
For most "N per period" quotas this is the right default.

## 6. Token bucket

Picture a bucket that holds up to B tokens and refills at r tokens per second.
Each request takes one token.
If the bucket is empty, the request is rejected.

Two parameters, two different meanings:

- r is the sustained rate. Over the long run a client gets r requests per second.
- B is the burst size. A client that has been idle can fire B requests back to back.

That split matches how real clients behave.
An app that opens and loads a dashboard fires 20 requests at once, then goes quiet.
A token bucket with r = 5 per second and B = 30 lets that through instantly while still capping sustained load.

You do not need a timer to refill the bucket.
Store the token count and the time of the last update, and refill lazily on each request.

This flow shows the whole decision.

```mermaid
flowchart TD
    R["Request arrives"] --> L["Load tokens and last time"]
    L --> F["Add elapsed times rate, cap at B"]
    F --> Q{"Tokens at least cost?"}
    Q -->|"yes"| A["Subtract cost, allow"]
    Q -->|"no"| D["Reject with Retry-After"]
    A --> S["Save tokens and time"]
    D --> S
```

Retry-After falls straight out of the state: the time until the bucket holds enough tokens is (cost minus tokens) divided by r.

Token buckets also handle weighted costs naturally.
A cheap read costs 1 token and a bulk export costs 50, against the same bucket.
That is a fairer model than counting requests when operations vary wildly in expense, which is why model APIs often meter tokens per minute rather than only requests per minute.

## 7. Leaky bucket

The leaky bucket shows up in two forms, and people mean different things by the name.

As a queue, requests enter a FIFO buffer of fixed size and a worker drains it at a constant rate.
If the buffer is full, new requests are dropped.
Output is perfectly smooth, which is great in front of a downstream that cannot absorb bursts, such as a legacy system or a third-party API with a strict per-second cap.
The cost is added latency, because requests wait in the queue.

As a meter, it is a mirror image of the token bucket: a level rises by one per request and leaks at a fixed rate, and a request is rejected if it would overflow.
Used this way it makes the same allow or reject decisions as a token bucket with matching parameters, just phrased the other way around.

A neat implementation of the meter form is GCRA, the generic cell rate algorithm.
It stores a single timestamp per key, the theoretical arrival time of the next request, and compares the current time against it.
One number per key, no refill arithmetic, and the retry time is just the difference between two timestamps.

| Algorithm | State per key | Accuracy | Bursts | Best for |
|---|---|---|---|---|
| Fixed window | 1 counter | boundary 2x error | at window edges | coarse quotas |
| Sliding log | up to limit timestamps | exact | none beyond limit | small, strict limits |
| Sliding window counter | 2 counters | close | smoothed | general quotas |
| Token bucket | tokens plus time | exact for its model | up to B | public APIs |
| Leaky bucket queue | queue | exact | absorbed by queue | smoothing for downstreams |
| GCRA | 1 timestamp | exact for its model | configurable | high-volume meters |

## 8. Distributed rate limiting

One server can keep counters in memory.
Ten servers behind a load balancer cannot, because each sees only a slice of a client's traffic.
A client limited to 100 per minute could get 100 per server, or 1,000 in total.

The standard fix is a shared store, usually Redis, holding the limiter state for every key.

The important part is atomicity.
A naive read, compute, write sequence races: two servers both read 99, both allow, both write 100, and the client got 101.
Do the whole check in one atomic operation, such as INCR for fixed windows or a server-side script for anything more complex.

```mermaid
sequenceDiagram
    participant C as Client
    participant G as Gateway
    participant R as Redis
    C->>G: GET /orders
    G->>R: EVAL token_bucket key 1
    R->>R: refill, check atomically
    R-->>G: allowed, 41 left
    G-->>C: 200 plus RateLimit headers
```

Here is a token bucket as a Redis Lua script.
It reads the server's own clock with TIME so that gateway nodes with skewed clocks cannot corrupt the bucket.

```lua
-- KEYS[1]: bucket key. ARGV: capacity, rate per second, cost
local cap, rate, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local t = redis.call('TIME')
local now = t[1] + t[2] / 1e6
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or cap
local ts = tonumber(b[2]) or now
tokens = math.min(cap, tokens + math.max(0, now - ts) * rate)
local ok = tokens >= cost
if ok then tokens = tokens - cost end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('EXPIRE', KEYS[1], math.ceil(cap / rate) + 1)
return { ok and 1 or 0, tostring(tokens) }
```

The expiry is set to the time it takes to refill a full bucket, so idle keys clean themselves up without losing anything meaningful.

### Costs and failure modes of a shared store

- Latency: every request now waits on a network round trip to the store. Keep it in the same zone, pipeline where you can, and watch its p99.
- Hot keys: one very busy tenant hammers one key on one shard. Shard by key and consider local pre-limiting for the noisiest identities.
- Store outage: decide in advance. Failing open keeps the product up and drops protection. Failing closed protects the backend and takes the product down. Most public APIs fail open with a conservative local fallback limit per node.
- Cluster replication: a replica that lags can serve stale counts after failover. For rate limiting that is usually acceptable, since a brief over-allowance is not a correctness bug.

### Cheaper approximations

Not every limit needs a central store.

- Local limits with a split budget: give each of N nodes a limit of total divided by N. Fast and store-free, but uneven routing makes it inaccurate.
- Local counting with periodic sync: each node counts locally and pushes deltas to a shared store every second or so. Accurate within the sync interval, much less load on the store.
- Sticky routing: hash each key to one node so that node can limit it in memory. Works until that node restarts or the fleet scales.

### A worked memory example

Say you have 1 million active API keys and a limit of 1,000 requests per hour each.
These are round illustrative numbers.

- Sliding log at full usage: up to 1,000 timestamps per key at around 8 bytes each plus set overhead. That is at least 8 GB before Redis overhead, which is often several times the raw size.
- Sliding window counter: 2 counters per key, tens of bytes with overhead. Around tens of megabytes total.
- Token bucket: 2 numbers per key, a similar small footprint.

That difference is why sliding logs are reserved for small limits.

## 9. Telling clients what happened

A limiter that rejects silently creates support tickets and retry storms.
Tell clients the rules and the state.

On rejection, return status 429 Too Many Requests with a Retry-After header in seconds:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 12
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 12
Content-Type: application/json

{"error": "rate_limited", "retry_after_seconds": 12}
```

On successful responses, include the limit, how much is left, and when it resets, so well-behaved clients can slow down before they hit the wall.
Many APIs use X-RateLimit-Limit, X-RateLimit-Remaining, and X-RateLimit-Reset.
There is also an IETF effort to standardize unprefixed RateLimit header fields.
Whichever you pick, document it and be consistent, including whether reset is a number of seconds or a Unix timestamp.

On the client side:

- Honor Retry-After when present.
- Otherwise back off exponentially with jitter, so thousands of clients do not retry in lockstep.
- Cap total retries, and surface the limit to the user instead of spinning forever.

Use 503 Service Unavailable, not 429, when the server is overloaded as a whole rather than the client exceeding its own allowance.
That distinction helps clients and dashboards tell "you are doing too much" from "we are having a bad day".

## 10. Choosing and rolling out

Start from the shape of traffic you need to allow, and follow the questions down to an algorithm.

```mermaid
flowchart TD
    Q1{"Need smooth output to a downstream?"}
    Q1 -->|"yes"| LB["Leaky bucket queue"]
    Q1 -->|"no"| Q2{"Small limit, must be exact?"}
    Q2 -->|"yes"| SL["Sliding log"]
    Q2 -->|"no"| Q3{"Bursts are normal for clients?"}
    Q3 -->|"yes"| TB["Token bucket or GCRA"]
    Q3 -->|"no"| SW["Sliding window counter"]
```

What I would do for a typical API:

- Token bucket per API key at the gateway, with a burst size a bit above what your own client apps fire on page load.
- Per-IP coarse limits at the edge for unauthenticated traffic.
- Separate, smaller buckets for expensive operations, or weighted costs on the same bucket.
- State in Redis with a single atomic script, server-side time, and expiring keys.
- Fail open with a local per-node fallback limit if the store is unreachable, and alert on it.
- Launch new limits in shadow mode first: compute and log the decision, but do not enforce it. Look at who would have been blocked before you block them.

Do and do not:

| Do | Do not |
|---|---|
| Make the check one atomic operation | Read, compute, and write in separate calls |
| Use the store's clock | Trust each node's clock |
| Return 429 with Retry-After | Return 500 or drop the connection |
| Key by API key or tenant when you have one | Limit only by IP |
| Shadow new limits before enforcing | Turn on a guess in production |

A good rate limiter is boring for well-behaved clients, predictable for heavy ones, and a wall for abusive ones, and the algorithm you pick is mostly a choice about how much burst you are willing to let through.
