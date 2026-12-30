## 1. TL;DR

Over a network, a sender can never know for sure whether its message was processed.
If the response is lost, "it failed" and "it worked but the reply vanished" look exactly the same.
So every system has to choose: send once and accept occasional loss, or retry and accept occasional duplicates.

That gives you two real delivery guarantees:

- At-most-once: never retry. Nothing is processed twice, and some things are never processed.
- At-least-once: retry until acknowledged. Nothing is lost, and some things arrive more than once.

Exactly-once delivery is not something the network can give you.
What you can build is exactly-once effect: at-least-once delivery plus a receiver that makes duplicates harmless.
That is usually called effectively-once, and idempotency is how you get it.

The rules I work by:

- Retry anything that matters, and make the receiver idempotent.
- For operations that are not naturally idempotent, like charging a card or creating an order, require an idempotency key from the client.
- Store the key in the same transaction as the side effect, with a unique constraint.
- Remember the response for each key and replay it on retries.
- Reject a reused key with a different request body.
- For message consumers, record processed message IDs in the same transaction as the effect.

Checklist for an API that is safe to retry:

- POST endpoints that create or charge accept an `Idempotency-Key` header.
- Keys are scoped per client account and operation.
- Concurrent requests with the same key cannot both execute.
- Keys live long enough to cover every client's retry window.
- Calls to downstream services pass a key along too.

## 2. Why the network forces the choice

Here is the problem in its simplest form.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    participant D as Database
    C->>S: POST /payments, charge 50
    S->>D: insert, charge card
    D-->>S: committed
    S--xC: 200 OK, lost
    Note over C: timeout, did it work?
    C->>S: POST /payments, charge 50
    S->>D: insert, charge card
    Note over D: customer charged twice
```

The first request succeeded.
The client never learned that, because the response was lost to a dropped connection, a proxy timeout, or a pod restart.
From the client's side, a timeout carries no information about whether the work happened.

The client has two options, and both are bad without help from the server.
Give up, and maybe the payment never happened.
Retry, and maybe the customer pays twice.

This is not a rare edge case.
Mobile clients drop connections constantly.
Load balancers time out slow requests.
Deploys kill in-flight requests.
Message brokers redeliver whenever a consumer fails to acknowledge in time.
At any real scale, retries and duplicates happen every day.

## 3. Delivery semantics

Watch where the two delivery policies split after a missing ack, and what each one has to accept.

```mermaid
flowchart TD
    M["Message sent"] --> A{"Ack received?"}
    A -->|"yes"| D["Done"]
    A -->|"no"| P{"Policy?"}
    P -->|"at-most-once"| L["Give up, may lose it"]
    P -->|"at-least-once"| R["Retry, may duplicate"]
    R --> I["Idempotent receiver"]
    I --> E["Effectively once"]
```

The fork at "Policy?" is the only real choice you have.
The bottom of the diagram is how you get the behavior people mean when they say exactly-once: retry on the sending side, dedupe on the receiving side.

At-most-once is the right call for data where loss is cheaper than duplication or retries add no value: metrics samples, best-effort notifications, telemetry you can afford to drop.

At-least-once is the right call for anything that matters: payments, orders, state changes, emails that must go out.
It is also what most message brokers and job queues give you by default.

### What "exactly-once" products actually mean

Some systems advertise exactly-once semantics.
Read the scope carefully.

Kafka, for example, offers an idempotent producer and transactions, and together they give exactly-once processing for a read-process-write loop that reads from Kafka and writes back to Kafka.
The broker dedupes producer retries using sequence numbers, and transactions commit the output and the consumer offsets together.

The moment your consumer calls an external API, writes to a separate database, or sends an email, that side effect sits outside the transaction.
You are back to at-least-once for that effect, and it needs its own idempotency.

The general rule: exactly-once is always exactly-once within some boundary.
Know where the boundary is, and make everything that crosses it idempotent.

## 4. Natural idempotency first

An operation is idempotent if doing it twice has the same effect as doing it once.
Many operations can be designed to be idempotent without any keys at all.

HTTP already classifies methods this way.
GET, HEAD, PUT, and DELETE are defined as idempotent.
POST is not, and PATCH is not guaranteed to be.
Servers have to honor that contract for clients and proxies to retry safely.

Ways to make operations naturally idempotent:

- Set values instead of incrementing them. "Set balance to 150" is idempotent, "add 50 to balance" is not.
- Use PUT with a client-chosen ID. `PUT /orders/7f3a...` creates the order the first time and is a no-op the second time.
- Upsert on a natural unique key. Insert the row for (user, date) if it does not exist.
- Use conditional writes. Send the version you read with the update, using an `If-Match` ETag or a version column, and the second attempt fails cleanly because the version moved.
- Make state transitions explicit. "Move order 42 from pending to paid" is a no-op if it is already paid.

When the operation is naturally idempotent, prefer that over keys.
It is simpler and has no store to manage.
When the operation is "do this new thing", like charge a card, send a message, or create a resource with a server-assigned ID, you need an idempotency key.

## 5. Designing idempotency keys

An idempotency key is a unique value the client generates for one logical operation and sends with every attempt of that operation.
The server uses it to recognize retries.

```
POST /v1/payments
Idempotency-Key: 4f9c2a8e-6b1d-4e7a-9f0c-2d5b8a1e3c77
Content-Type: application/json

{"amount": 5000, "currency": "usd", "customer": "cus_123"}
```

An IETF draft proposes standardizing this `Idempotency-Key` header, and many payment and commerce APIs already use the same convention.

### Who generates the key

The client, before the first attempt.
A random UUID is the usual choice.
The client must persist the key with its own record of the operation, so a retry after the client itself crashes and restarts reuses the same key.
A key regenerated on every retry is worse than useless, because it defeats the whole mechanism while looking correct.

### What the server stores

A row per key, with:

- The key, scoped by the client's account and the operation. Two customers who happen to send the same UUID must not collide.
- A fingerprint of the request, such as a hash of the method, path, and body.
- A status: in progress or completed.
- The response status code and body, once completed.
- Created time, for expiry.

### How a request is handled

Follow both paths here: the first attempt on the "no" branch, and every retry on the "yes" branches.

```mermaid
flowchart TD
    R["Request with key"] --> L{"Key seen before?"}
    L -->|"no"| I["Insert key, do work, save response"]
    L -->|"yes"| F{"Same fingerprint?"}
    F -->|"yes"| S{"Completed?"}
    F -->|"no"| E["422: key reused"]
    S -->|"yes"| P["Replay stored response"]
    S -->|"no"| C["409: still in progress"]
```

The "no" branch is the first attempt.
The "yes" branches are retries: replay the stored answer if the work is done, refuse if the work is still running, and reject outright if the same key arrives with a different request.

The details that make this correct:

- The insert on the first-attempt branch must be atomic and unique. Two concurrent requests with the same key race to insert, and exactly one wins. The other sees the key and takes the "in progress" path.
- The side effect and the key's completion should commit in the same database transaction whenever possible. Then a crash either leaves no trace, so a retry does the work, or leaves both, so a retry replays the response.
- Replay the original response exactly, including the original status code and resource IDs. The client should not be able to tell a replay from the first answer.

### Which outcomes to store

- Success: store and replay.
- Deterministic client errors, like validation failures: store and replay, because retrying the same request will fail the same way.
- Failures before any side effect happened, like a dependency being down: do not store a final result. Mark the key as retriable so the client's retry can do the work.
- Failures after a side effect started: this is the hard case. Record enough progress that a retry can resume or reconcile, instead of starting over.

### How long to keep keys

Long enough to cover every realistic retry from every client, including retries after outages and offline mobile clients.
Hours is a minimum, and a day or more is common.
After expiry, a late retry is treated as a new request, so the window should be comfortably longer than your clients' longest retry schedule.

## 6. Where the dedupe store lives

The best place for the idempotency record is the same database as the side effect.
Then one transaction covers both, and there is no gap.

```sql
BEGIN;
INSERT INTO idempotency_keys (account_id, key, fingerprint, status)
VALUES ($1, $2, $3, 'in_progress');          -- unique (account_id, key)
INSERT INTO payments (id, account_id, amount) VALUES (...);
UPDATE idempotency_keys
   SET status = 'completed', response = $4
 WHERE account_id = $1 AND key = $2;
COMMIT;
```

If the unique constraint fails, the key exists, and you load it to decide between replay, conflict, and mismatch.

A separate fast store, like a cache with set-if-absent and a TTL, is tempting for speed.
It works as an in-flight lock to stop concurrent duplicates, but it cannot be atomic with your database write.
A crash between the two leaves them disagreeing.
Use it as an optimization in front of the database record, not as a replacement for it.

When the side effect is an external API call, like a card network or an email provider, you cannot put it in your transaction.
Two things help:

- Pass an idempotency key downstream. Derive it from your own key, so your retries are deduped by the provider too.
- Record intent before the call and outcome after it. On retry, if intent exists without an outcome, query the provider for the result before calling again.

## 7. Idempotent message consumers

Queues and event streams deliver at least once.
Consumers see duplicates after redeliveries, rebalances, and producer retries.
The consumer-side pattern is an inbox, also called a processed-messages table.

```mermaid
flowchart TD
    M["Message with ID arrives"] --> T["Begin transaction"]
    T --> Q{"Insert ID into inbox ok?"}
    Q -->|"duplicate key"| A["Skip, ack message"]
    Q -->|"inserted"| W["Apply the state change"]
    W --> C["Commit, then ack"]
```

The ID insert and the state change share a transaction, so a message either fully takes effect once or not at all.
The ack comes after the commit, so a crash before the ack only causes a redelivery, which the inbox then skips.

Details that matter:

- The message ID must be stable across redeliveries and producer retries. Assign it at the producer, from the business operation, not from the broker's delivery metadata.
- Pair it with a transactional outbox on the producer side, so state changes and published events never disagree.
- Prune the inbox after a window longer than the broker's maximum redelivery delay.
- If the consumer's effect is naturally idempotent, like setting a status, you may not need the inbox at all.

Ordering is a separate concern.
Deduplication does not stop an old message from being applied after a newer one.
If order matters, carry a version or sequence number and ignore messages older than what you have already applied.

## 8. A worked example: retries at scale

Say an API handles 2,000 payment requests per second at peak, and say about 1 in 1,000 requests ends in a client-side timeout where the server actually completed the work.
These are illustrative numbers.

That is 2 ambiguous outcomes per second, about 170,000 per day.
Without idempotency, each retry of those is a potential double charge.
With idempotency keys, each one becomes a cheap replay of a stored response.

Storage for the keys, with round numbers:

- 2,000 requests per second for a 24-hour key window is about 170 million rows at peak rate, fewer in practice because traffic is not flat.
- At a few hundred bytes per row including the stored response, that is tens of gigabytes.
- Partition the table by day and drop old partitions instead of deleting rows one by one.

The cost is real and bounded.
The alternative is refunds, support tickets, and lost trust.

## 9. Common mistakes

- Generating a new key on each retry. The key must identify the operation, not the attempt.
- Checking for the key, then inserting it, as two separate steps. Two concurrent retries both pass the check.
- Storing the key in a cache and the effect in the database, then trusting them to agree after a crash.
- Not scoping keys per client, so two tenants collide.
- Ignoring the request fingerprint, so a buggy client reusing a key for a different payment silently gets the old response.
- Caching transient failures as final, so a retry after a brief outage keeps returning the old error.
- Expiring keys before clients stop retrying.
- Deduping at the API and forgetting the downstream call, so your own retries double-charge at the provider.

## 10. What I would do

This chain picks the lightest protection for an operation, starting with whether it needs any at all.

```mermaid
flowchart TD
    A{"Naturally idempotent?"}
    A -->|"yes"| B["Retry freely"]
    A -->|"no"| C{"Synchronous API call?"}
    C -->|"yes"| D["Idempotency key, same-DB store"]
    C -->|"no, message"| E["Inbox table, stable message ID"]
    D --> F["Pass key downstream"]
    E --> F
```

Start by asking whether the operation can be made naturally idempotent, because that removes the most machinery.
Everything else ends at the same last box: whatever you call next needs its own protection.

The rules I apply to any service that changes important state:

- Design operations as sets, upserts, conditional writes, or explicit state transitions wherever you can.
- Require an `Idempotency-Key` on every non-idempotent POST that creates resources or moves money.
- Store the key, fingerprint, status, and response in the same database and transaction as the effect, behind a unique constraint.
- Return the stored response on replay, a conflict while in progress, and an error on fingerprint mismatch.
- Make consumers idempotent with an inbox table and stable, producer-assigned message IDs.
- Derive and pass idempotency keys to every downstream service that accepts them.
- Keep keys longer than any client's retry window, and partition the table for cheap expiry.
- Test it: send the same request twice concurrently, kill the server mid-request, and drop responses on purpose.

Exactly-once is a property you build at the receiver, one idempotent operation at a time, on top of a network that only promises at-least-once if you keep retrying.
