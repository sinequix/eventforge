---------------------------- MODULE LoginLockout ----------------------------
(***************************************************************************)
(* Failed password sign-in in apps/cloudflare/src/auth.ts                  *)
(* (signInWithPassword) and the pure counter in passwords.ts               *)
(* (nextFailureState).                                                      *)
(*                                                                          *)
(* Each probe SELECTs identity_login_attempts, computes the next count in  *)
(* the Worker, then writes that absolute value:                            *)
(*                                                                          *)
(*   on conflict(identity_id) do update set                                 *)
(*     failed_count = excluded.failed_count                                 *)
(*                                                                          *)
(* The SELECT and the INSERT are not one statement, and the INSERT does    *)
(* not add one to the row that is stored at write time. Two probes that    *)
(* read the same snapshot both write snapshot+1.                           *)
(*                                                                          *)
(* Atomic = FALSE is that write. Atomic = TRUE is                           *)
(* failed_count = identity_login_attempts.failed_count + 1 in the UPDATE,  *)
(* which is the increment nextFailureState already computed locally.       *)
(*                                                                          *)
(* Promise: Threshold distinct failed attempts lock the account.           *)
(* Production MAX_FAILED_ATTEMPTS is 8 (passwords.ts). The model uses a    *)
(* smaller Threshold; the write is the same shape at either bound, and     *)
(* each probe fails at most once.                                           *)
(*                                                                          *)
(* Checked against commit 64de462.                                          *)
(*   everystate specs/tla/LoginLockout.tla                                  *)
(*   everystate -config specs/tla/LoginLockoutAtomic.cfg \                  *)
(*     specs/tla/LoginLockout.tla                                           *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS Probes, Threshold, Atomic

VARIABLES
  stored,  \* identity_login_attempts.failed_count (0 if no row)
  actual,  \* failed attempts that have committed their write
  locked,  \* locked_until is set
  busy,    \* probe has read and not yet written
  done,    \* probe has written once
  seen     \* failed_count returned by that probe's SELECT

vars == <<stored, actual, locked, busy, done, seen>>

Init ==
  /\ stored = 0
  /\ actual = 0
  /\ locked = FALSE
  /\ busy = [p \in Probes |-> FALSE]
  /\ done = [p \in Probes |-> FALSE]
  /\ seen = [p \in Probes |-> 0]

\* signInWithPassword: SELECT failed_count, then lockStateFor. A locked
\* account returns before verifyPassword. The read is not locked.
Start(p) ==
  /\ ~busy[p]
  /\ ~done[p]
  /\ ~locked
  /\ busy' = [busy EXCEPT ![p] = TRUE]
  /\ seen' = [seen EXCEPT ![p] = stored]
  /\ UNCHANGED <<stored, actual, locked, done>>

\* nextFailureState + the upsert. The awaited password check sits between
\* Start and Finish, so other probes interleave there.
Finish(p) ==
  /\ busy[p]
  /\ ~done[p]
  /\ LET next == IF Atomic THEN stored + 1 ELSE seen[p] + 1
     IN stored' = next /\ locked' = (next >= Threshold)
  /\ actual' = actual + 1
  /\ busy' = [busy EXCEPT ![p] = FALSE]
  /\ done' = [done EXCEPT ![p] = TRUE]
  /\ UNCHANGED seen

Next == \E p \in Probes: Start(p) \/ Finish(p)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stored \in 0..Threshold
  /\ actual \in 0..Cardinality(Probes)
  /\ locked \in BOOLEAN
  /\ busy \in [Probes -> BOOLEAN]
  /\ done \in [Probes -> BOOLEAN]
  /\ seen \in [Probes -> 0..Threshold]

\* passwords.ts: lock once failed_count reaches MAX_FAILED_ATTEMPTS.
Lockout == actual >= Threshold => locked

=============================================================================
