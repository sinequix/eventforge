------------------------------ MODULE Delivery ------------------------------
(***************************************************************************)
(* One hosted delivery, the queue consumer in apps/cloudflare/src/index.ts *)
(* (queue), and a second queue message produced by publishOutbox.          *)
(*                                                                          *)
(* publishOutbox sends to INGEST_QUEUE and only then marks the outbox row  *)
(* published (index.ts publishOutbox). A crash or an overlapping cron      *)
(* therefore delivers the same message twice. The consumer quarantines a   *)
(* message immediately when the installation is no longer active           *)
(* (queue, installation.status !== "active" -> quarantine), and that       *)
(* UPDATE refuses to touch a completed, quarantined, or rejected row.      *)
(* The success path does not: the completion UPDATE matches only id and    *)
(* workspace (index.ts, the batch that sets status = 'completed' and       *)
(* inserts delivery_usage_records). It does not require the lease, the     *)
(* attempt, or a non-terminal status.                                       *)
(*                                                                          *)
(* Fenced = FALSE is that completion UPDATE. Fenced = TRUE is the same     *)
(* statement restricted to the worker that still owns a processing row,    *)
(* which is what the claim UPDATE already does for itself.                 *)
(*                                                                          *)
(* Promise: once quarantine has written the DLQ row, the delivery stays    *)
(* quarantined and records no billable usage. The DLQ table is never       *)
(* deleted by the completion batch (0002_durable_deliveries.sql).          *)
(*                                                                          *)
(* Bounds: one delivery, one consumer, one duplicate message, suspension   *)
(* happens at most once. Lease expiry is not required for this bug: the    *)
(* inactive-installation path quarantines a live processing row.           *)
(*                                                                          *)
(* Checked against commit 64de462.                                          *)
(*   everystate specs/tla/Delivery.tla                                      *)
(*   everystate -config specs/tla/DeliveryFenced.cfg specs/tla/Delivery.tla *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS Workers, Fenced

VARIABLES
  status,     \* queued | processing | completed | quarantined
  owner,      \* worker that holds the lease, or "none"
  phase,      \* idle | checked | claimed | ready
  suspended,  \* installation status left "active"
  extra,      \* none | queued | done, the duplicate queue message
  dlq,        \* a delivery_dlq row exists
  usage       \* rows in delivery_usage_records for this delivery (0 or 1)

vars == <<status, owner, phase, suspended, extra, dlq, usage>>

Init ==
  /\ status = "queued"
  /\ owner = "none"
  /\ phase = [w \in Workers |-> "idle"]
  /\ suspended = FALSE
  /\ extra = "none"
  /\ dlq = FALSE
  /\ usage = 0

\* index.ts publishOutbox: INGEST_QUEUE.send happens before published_at is set.
PublishDuplicate ==
  /\ extra = "none"
  /\ extra' = "queued"
  /\ UNCHANGED <<status, owner, phase, suspended, dlq, usage>>

\* Operator or control-plane suspends the installation after the first
\* consumer has already observed status = "active".
Suspend ==
  /\ suspended = FALSE
  /\ suspended' = TRUE
  /\ UNCHANGED <<status, owner, phase, extra, dlq, usage>>

\* index.ts queue: installation is inactive, so quarantine() runs and the
\* message is acked without taking the lease. quarantine() will not override
\* completed / quarantined / rejected, and it inserts the DLQ row.
QuarantineDuplicate ==
  /\ extra = "queued"
  /\ suspended = TRUE
  /\ extra' = "done"
  /\ IF status \notin {"completed", "quarantined"}
     THEN /\ status' = "quarantined"
          /\ dlq' = TRUE
          /\ owner' = "none"
     ELSE UNCHANGED <<status, dlq, owner>>
  /\ UNCHANGED <<phase, suspended, usage>>

\* Duplicate message while the installation is still active: the claim
\* matches zero rows (someone already owns the lease, or the row is
\* terminal) and the message is acked. No status change.
AckDuplicate ==
  /\ extra = "queued"
  /\ suspended = FALSE
  /\ extra' = "done"
  /\ UNCHANGED <<status, owner, phase, suspended, dlq, usage>>

\* index.ts queue reads the installation and continues only when it is
\* active. The SELECT of the delivery row is a later await, so this read
\* is its own step.
ObserveActive(w) ==
  /\ phase[w] = "idle"
  /\ suspended = FALSE
  /\ phase' = [phase EXCEPT ![w] = "checked"]
  /\ UNCHANGED <<status, owner, suspended, extra, dlq, usage>>

\* index.ts queue claim UPDATE. It does not read the installation again.
\* Only a queued row with no owner is taken; the duplicate message does
\* not reach this statement when it quarantines.
Claim(w) ==
  /\ phase[w] = "checked"
  /\ status = "queued"
  /\ owner = "none"
  /\ status' = "processing"
  /\ owner' = w
  /\ phase' = [phase EXCEPT ![w] = "claimed"]
  /\ UNCHANGED <<suspended, extra, dlq, usage>>

\* PAYLOADS.head succeeded. This is local progress: a concurrent quarantine
\* does not stop the handler from reaching the completion batch.
PassHead(w) ==
  /\ phase[w] = "claimed"
  /\ phase' = [phase EXCEPT ![w] = "ready"]
  /\ UNCHANGED <<status, owner, suspended, extra, dlq, usage>>

\* Completion batch. Fenced = FALSE is the SQL as written (match id and
\* workspace only) and it always inserts the usage row. Fenced = TRUE is
\* one atomic step that writes completed and usage only while this worker
\* still owns a processing row. A D1 batch does not do that by itself: a
\* 0-row UPDATE still runs the later INSERTs, so the usage INSERT has to
\* be an INSERT...SELECT guarded by the same predicate.
Commit(w) ==
  /\ phase[w] = "ready"
  /\ phase' = [phase EXCEPT ![w] = "idle"]
  /\ IF ~Fenced \/ (owner = w /\ status = "processing")
     THEN (status' = "completed" /\ owner' = "none" /\ usage' = 1)
     ELSE UNCHANGED <<status, owner, usage>>
  /\ UNCHANGED <<suspended, extra, dlq>>

Next ==
  \/ PublishDuplicate
  \/ Suspend
  \/ QuarantineDuplicate
  \/ AckDuplicate
  \/ \E w \in Workers: ObserveActive(w) \/ Claim(w) \/ PassHead(w) \/ Commit(w)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ status \in {"queued", "processing", "completed", "quarantined"}
  /\ owner \in (Workers \cup {"none"})
  /\ phase \in [Workers -> {"idle", "checked", "claimed", "ready"}]
  /\ suspended \in BOOLEAN
  /\ extra \in {"none", "queued", "done"}
  /\ dlq \in BOOLEAN
  /\ usage \in 0..1

\* The DLQ row is the committed decision that this delivery will not be
\* billed. Completion must not resurrect it.
QuarantineIsTerminal == dlq => status = "quarantined" /\ usage = 0

=============================================================================
