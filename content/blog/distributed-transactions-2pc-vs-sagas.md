## 1. TL;DR

A distributed transaction is one logical operation that changes data in more than one place: two databases, two services, or a database and a message broker.
You want all of the changes to happen or none of them, and the network will try hard to give you some of them.

There are two families of answers.

- Two-phase commit (2PC): a coordinator asks every participant to prepare, and only if all of them vote yes does it tell them to commit. You get atomicity and isolation, and you pay with locks held across network round trips and a blocking problem when the coordinator fails at the wrong moment.
- Sagas: break the operation into a sequence of local transactions, each committed on its own, and define a compensating action that semantically undoes each step if a later step fails. You get availability and loose coupling, and you give up isolation, because intermediate states are visible.

Default picks:

- Inside one database, use its transactions. Do not distribute what you do not have to.
- Across shards of one distributed database that supports transactions, let the database run its internal commit protocol.
- Across services you own, use a saga, usually orchestrated, with an outbox for reliable messaging.
- Across third-party APIs, you only have sagas, because no external API will join your 2PC.

Checklist for any saga:

- Every step is idempotent, because it will be retried.
- Every step before the point of no return has a compensation, and compensations are idempotent too.
- State changes and outgoing messages are written atomically, using an outbox.
- The saga's progress is persisted, so a crash resumes it instead of forgetting it.
- You have decided what users see while the saga is halfway done.

## 2. The problem

Take a classic example: placing an order.

1. Create the order in the order service.
2. Charge the customer in the payment service.
3. Reserve stock in the inventory service.

Each service has its own database.
If step 3 fails because the item is out of stock, the customer must not stay charged.
If the payment service times out, you do not know whether the charge happened.
If the process running this sequence crashes after step 2, someone has to finish or undo it.

Inside a single database, a transaction makes all of this disappear.
Across databases, you need a protocol.

## 3. Two-phase commit

2PC has one coordinator and several participants.
Each participant is a resource that can hold a transaction open, like a database.

Phase one, prepare:

- The coordinator sends prepare to every participant.
- Each participant does all the work, writes everything it needs to durable storage, takes the locks it needs, and votes yes or no.
- A yes vote is a promise: "I can commit this no matter what happens to me from now on, including a crash, and I will not decide on my own."

Phase two, commit or abort:

- If every vote is yes, the coordinator durably records the decision to commit and tells every participant to commit.
- If any vote is no, or a participant does not answer in time, the coordinator records abort and tells everyone to roll back.
- Participants apply the decision, release their locks, and acknowledge.

```mermaid
sequenceDiagram
    participant C as Coordinator
    participant A as Orders DB
    participant B as Payments DB
    C->>A: prepare
    C->>B: prepare
    A-->>C: yes, locks held
    B-->>C: yes, locks held
    Note over C: log decision COMMIT
    C->>A: commit
    C->>B: commit
    A-->>C: done
    B-->>C: done
```

Look at the gap between "yes, locks held" and "commit".
For that whole window, both databases hold locks on the affected rows, and neither may decide on its own.
That is fine when the window is a few milliseconds.
It is a problem when the coordinator disappears.

## 4. The blocking problem

Suppose a participant has voted yes and then loses contact with the coordinator.

It cannot commit, because another participant might have voted no.
It cannot abort, because the coordinator might have already decided commit and told someone else.
It is in doubt, and it must keep its locks and wait until the coordinator comes back.

```mermaid
flowchart TD
    P["Participant voted yes"] --> W{"Decision received?"}
    W -->|"yes"| D["Apply it, release locks"]
    W -->|"no, coordinator down"| B["In doubt: cannot decide"]
    B --> L["Holds locks, blocks others"]
    L --> R{"Coordinator recovers?"}
    R -->|"yes"| D
    R -->|"never"| M["Manual resolution"]
```

The bottom of the diagram is what operators actually see: rows locked by a transaction nobody can finish, blocking other transactions that touch them, until the coordinator recovers or a human resolves it by hand.

That is the fundamental cost of 2PC.
It trades availability for atomicity, and the failure of one component can stall the others.

Mitigations exist:

- Make the coordinator highly available. Replicate its decision log with consensus, so a new coordinator can read the decision and finish. Distributed databases that run 2PC internally do this, which is why their 2PC is far less painful than the textbook version.
- Let participants ask each other. If any participant knows the decision, or any participant voted no, the others can learn the outcome. This helps sometimes and does not remove the problem.
- Three-phase commit adds a round to avoid blocking, and it relies on assumptions about timing that real networks do not keep, so it is rarely used.

### Other costs of 2PC

- Latency. At least two round trips plus durable writes at every participant before anyone can release locks.
- Throughput. Locks held across network calls reduce concurrency on hot rows.
- Coupling. Every participant must support the prepare protocol, for example XA in relational databases. Most message brokers, caches, SaaS APIs, and many cloud services do not.
- Availability. The transaction can only commit if every participant is up. More participants, lower odds.

2PC works best when the participants are close together, few in number, and part of one system designed for it.
That is why it thrives inside distributed databases and struggles across microservices.

## 5. Sagas

A saga gives up on atomic isolation and builds the guarantee you actually need from local transactions.

- The operation is a sequence of steps.
- Each step is a local transaction in one service, and it commits immediately.
- For each step there is a compensating transaction that semantically undoes it: refund a charge, release a reservation, cancel an order.
- If step k fails, run the compensations for steps k-1 down to 1, in reverse order.

The guarantee is eventual: either all steps complete, or the completed ones are compensated.
There is no moment where the whole thing is locked, and no participant ever waits on another to release its resources.

```mermaid
flowchart TD
    S1["Create order: pending"] --> S2["Charge payment"]
    S2 --> S3{"Reserve stock ok?"}
    S3 -->|"yes"| S4["Confirm order"]
    S3 -->|"no"| C2["Refund payment"]
    C2 --> C1["Cancel order"]
```

The happy path runs down the middle.
When stock reservation fails, the saga walks backwards: it refunds the charge and cancels the order, each as its own local transaction.

### Compensation is not rollback

A rollback makes it as if nothing happened.
A compensation is a new business action that counteracts an earlier one, and the earlier one was real.

- The customer may have seen a pending charge on their card. A refund does not unsee it.
- An email confirming the order may already be out. The compensation sends a cancellation email.
- Some actions cannot be compensated at all, like shipping a package or sending a wire transfer.

This leads to a useful way to order steps:

- Compensatable steps first. These can be undone.
- A pivot step in the middle. Once it commits, the saga is committed to going forward.
- Retriable steps after the pivot. These must eventually succeed, so they are retried until they do.

Put the irreversible action, like shipping, after every step that might fail for business reasons.
Then no compensation for it is ever needed.

### The isolation problem

Because each step commits immediately, other transactions can see the saga's intermediate state.
A report run in the middle sees a charged customer with no reserved stock.
Another saga might read a balance that is about to be refunded.

Common countermeasures:

- Semantic locks. Mark records with a state like "pending" and have other operations treat pending records carefully, for example by not shipping a pending order.
- Commutative updates. Design changes so order does not matter, like incrementing and decrementing a counter, instead of overwriting values.
- Reread before acting. Check that a value has not changed since the saga read it, and fail or retry if it has.
- Version numbers on records, so concurrent sagas detect conflicts instead of silently overwriting each other.

Show the pending state in the UI.
"Payment processing" is a correct, honest state, and it is far better than pretending the operation is atomic.

## 6. Orchestration vs choreography

There are two ways to drive a saga.

Orchestration puts one component in charge.
The orchestrator stores the saga's state, sends a command to each service in turn, waits for its reply, and decides the next step or the compensations.

Choreography has no central controller.
Each service listens for events and reacts: the order service publishes "order created", the payment service charges and publishes "payment completed", the inventory service reserves and publishes "stock reserved" or "stock unavailable", and the payment service listens for "stock unavailable" to refund.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant P as Payments
    participant I as Inventory
    O->>P: charge order 42
    P-->>O: charged
    O->>I: reserve items for 42
    I-->>O: out of stock
    O->>P: refund order 42
    P-->>O: refunded
    Note over O: mark order 42 cancelled
```

With an orchestrator, the whole flow, including the failure path, lives in one place you can read and test.
In a choreography, the same flow would be spread across event handlers in three services.

| | Orchestration | Choreography |
|---|---|---|
| Where the flow lives | one orchestrator | spread across services |
| Visibility | saga state in one place | reconstructed from events |
| Coupling | orchestrator knows every service | services know event types |
| Adding a step | change the orchestrator | add a listener, check side effects |
| Failure handling | explicit and central | each service must react correctly |
| Risk | orchestrator becomes a god service | hidden cycles, nobody owns the flow |
| Good for | multi-step business processes | short flows, two or three steps |

My default is orchestration for anything with more than two or three steps or any compensation logic.
Choreography looks elegant in a diagram and becomes hard to debug once a flow spans more than a few services, because nobody can answer "where is order 42 right now" without stitching events together.

Durable workflow engines are a natural fit for orchestration.
They persist each step's result, retry with backoff, and resume after crashes, so the orchestrator itself does not lose track of in-flight sagas.

## 7. Designing for failure

Sagas only work if every step behaves well under retries and crashes.
These are the rules that make them reliable.

### Idempotent steps

Messages get redelivered and requests get retried.
Every step and every compensation must be safe to run twice.
Pass a saga ID and step ID with every command, and have each service record which ones it has already processed.

### The transactional outbox

A service often needs to update its database and publish an event.
If it does the two separately, a crash between them either loses the event or publishes an event for a change that never committed.

The outbox pattern fixes this:

- In the same local transaction as the business change, insert the outgoing message into an outbox table.
- A separate relay reads the outbox and publishes to the broker, marking messages as sent.
- The relay may publish a message twice after a crash, which is fine because consumers are idempotent.

### Timeouts and unknown outcomes

A timeout does not mean failure.
It means you do not know.
The payment might have gone through.

Before compensating after a timeout, query the outcome.
If the downstream service supports idempotency keys, retry the same request with the same key: it will either perform the action once or return the earlier result.

### Compensations can fail too

A refund can fail because the payment provider is down.
Compensations must be retried until they succeed, and they need a dead-letter path and an alert for the cases that never do.
Some saga failures end with a human looking at a queue, and that is an acceptable design as long as the queue exists.

### Persist the saga state

Store which steps completed, which compensations ran, and what the current status is.
After a crash, the orchestrator reloads in-flight sagas and continues.
This record is also your audit log and your best debugging tool.

## 8. Choosing

Each question in this chain checks whether you can avoid a distributed transaction before it picks a saga style.

```mermaid
flowchart TD
    Q1{"All data in one DB?"}
    Q1 -->|"no"| Q2{"Distributed SQL DB?"}
    Q1 -->|"yes"| A["Local transaction"]
    Q2 -->|"yes"| B["Database-managed commit"]
    Q2 -->|"no"| Q3{"Over 3 steps or compensations?"}
    Q3 -->|"yes"| C["Orchestrated saga"]
    Q3 -->|"no"| D["Choreographed saga"]
```

Walk it from the top.
Most of the work is in the first question: if you can redraw service boundaries so the data that changes together lives together, the distributed transaction disappears.

What I would do:

- Before designing any distributed transaction, ask whether the boundary is in the wrong place. Data that must change atomically usually belongs in one service.
- Inside a distributed database, trust its transaction support and measure its latency.
- Between services, use an orchestrated saga on a durable workflow engine or a persisted state machine.
- Write every step and compensation as idempotent, keyed by saga ID and step.
- Use a transactional outbox for every state change that emits a message.
- Order steps so compensatable ones come first and irreversible ones come last.
- Expose pending states to users and to other services instead of hiding them.
- Alert on sagas stuck in one state for too long, and give humans a way to finish or compensate them.

2PC buys atomicity by making everyone wait, sagas buy availability by making you design the undo, and across services the second bill is the one you can actually pay.
