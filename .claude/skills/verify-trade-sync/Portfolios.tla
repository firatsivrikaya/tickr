---------------------------- MODULE Portfolios ----------------------------
(***************************************************************************)
(* What portfolios add to trade sync: which portfolio a trade is in, and   *)
(* the list of portfolios. TradeSync.tla covers the trades themselves, so  *)
(* here no trade is deleted, and a round's GET and POST are one step each. *)
(*                                                                         *)
(* One extra portfolio, G. The first one is FIRST, the empty id. UNSAID is *)
(* a trade without the field: a trade from before portfolios, or a save by *)
(* a program that knows of none. `qty` tells one save's contents apart.    *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

CONSTANTS
  NumIds,       \* distinct trades
  MaxOps,       \* what the owner does on the devices
  MaxPrograms,  \* saves by a program, or a page, from before portfolios
  MaxWipes,     \* times the server loses its data
  MaxRestores,  \* backups restored from before portfolios
  MaxLost,      \* replies lost after the server applied the change
  CalmWipe,     \* TRUE: the server loses its data only when every device has sent and heard everything,
                \* and the owner changes nothing after
  Mutant        \* one code check removed, or "none"

UNSAID == "unsaid"
FIRST == "first"
G == "g"
NONE == [qty |-> 0, portfolio |-> UNSAID]
NOTHING == "nothing"   \* no outbox entry for G
Ids == 1..NumIds
Devices == {1, 2}

VARIABLES
  store, trades, list, restored,   \* TradeStore.copy
  dev,                             \* each device's TradeBook, which is also its localStorage
  saved,                           \* history: ids ever saved
  placed,                          \* history: where the owner last put each trade, when only one device ever said so
  sayers,                          \* history: the devices that have said where each trade goes
  listed, listSayers,              \* history: the same for G itself
  ops, programs, wipes, restores, lost

vars == <<store, trades, list, restored, dev, saved, placed, sayers, listed, listSayers, ops, programs, wipes,
          restores, lost>>

Empty == [i \in Ids |-> NONE]
Held(t) == t.qty > 0

(* CODE: shared/trades.ts keepPortfolio. *)
Keep(t, held) == IF t.portfolio = UNSAID /\ Held(held) THEN [t EXCEPT !.portfolio = held.portfolio] ELSE t

NoRestore == [gen |-> 0, trades |-> Empty]

Init ==
  /\ store = 1 /\ trades = Empty /\ list = FALSE /\ restored = 0
  /\ dev = [d \in Devices |->
       [trades |-> Empty, list |-> FALSE, out |-> Empty, outG |-> NOTHING, store |-> 1, restoring |-> NoRestore,
        phase |-> "idle", asked |-> 0, sent |-> Empty, sentG |-> NOTHING, sentRestore |-> NoRestore]]
  /\ saved = {} /\ placed = [i \in Ids |-> UNSAID] /\ sayers = [i \in Ids |-> {}]
  /\ listed = FALSE /\ listSayers = {}
  /\ ops = 0 /\ programs = 0 /\ wipes = 0 /\ restores = 0 /\ lost = 0

(* CODE: src/outbox.ts record(), under TradeBook.save. *)
Save(d, i, t) ==
  dev' = [dev EXCEPT ![d].trades[i] = t, ![d].out[i] = Keep(t, @)]

Budget ==
  /\ ops < MaxOps /\ ops' = ops + 1
  /\ ~(CalmWipe /\ wipes > 0)

(* CODE: src/ui/portfolioPanel.ts record(): a new trade in the first portfolio says nothing of it. *)
OwnerAdds(d, i, p) ==
  /\ Budget
  /\ i \notin saved /\ \A j \in Ids \ saved : i <= j
  /\ p = G => dev[d].list
  /\ Save(d, i, [qty |-> 1, portfolio |-> p])
  /\ saved' = saved \cup {i}
  /\ placed' = [placed EXCEPT ![i] = p]
  /\ sayers' = [sayers EXCEPT ![i] = IF p = UNSAID THEN {} ELSE {d}]
  /\ UNCHANGED <<store, trades, list, restored, listed, listSayers, programs, wipes, restores, lost>>

(* An edit that leaves the portfolio alone carries what this device holds, said or not. *)
OwnerEdits(d, i) ==
  /\ Budget
  /\ Held(dev[d].trades[i])
  /\ Save(d, i, [dev[d].trades[i] EXCEPT !.qty = 3 - @])
  /\ sayers' = [sayers EXCEPT ![i] = IF dev[d].trades[i].portfolio = UNSAID THEN @ ELSE @ \cup {d}]
  /\ UNCHANGED <<store, trades, list, restored, saved, placed, listed, listSayers, programs, wipes, restores, lost>>

OwnerMoves(d, i, p) ==
  /\ Budget
  /\ Held(dev[d].trades[i]) /\ dev[d].trades[i].portfolio # p
  /\ p = G => dev[d].list
  /\ Save(d, i, [dev[d].trades[i] EXCEPT !.portfolio = p])
  /\ placed' = [placed EXCEPT ![i] = p]
  /\ sayers' = [sayers EXCEPT ![i] = @ \cup {d}]
  /\ UNCHANGED <<store, trades, list, restored, saved, listed, listSayers, programs, wipes, restores, lost>>

(* CODE: src/tradeBook.ts savePortfolios(). Deleting G touches no trade. *)
OwnerLists(d, on) ==
  /\ Budget
  /\ dev[d].list # on
  /\ dev' = [dev EXCEPT ![d].list = on, ![d].outG = IF on THEN "set" ELSE "remove",
                        ![d].trades = IF Mutant = "delete-takes-trades" /\ ~on
                                      THEN [i \in Ids |-> IF @[i].portfolio = G THEN NONE ELSE @[i]] ELSE @]
  /\ listed' = on /\ listSayers' = listSayers \cup {d}
  /\ UNCHANGED <<store, trades, list, restored, saved, placed, sayers, programs, wipes, restores, lost>>

(* CODE: shared/trades.ts applyTradeChange. *)
Land(i, t) == IF Mutant = "merge-resets" THEN t ELSE Keep(t, trades[i])

(* A program, or a page open since before portfolios, saves a trade it read here without the field. *)
ProgramSaves(i) ==
  /\ programs < MaxPrograms /\ programs' = programs + 1
  /\ Held(trades[i]) \/ i \in saved
  /\ trades' = [trades EXCEPT ![i] = Land(i, [qty |-> IF Held(@) THEN 3 - @.qty ELSE 1, portfolio |-> UNSAID])]
  /\ UNCHANGED <<store, list, restored, dev, saved, placed, sayers, listed, listSayers, ops, wipes, restores, lost>>

(* CODE: src/backup.ts withPortfolios, then src/tradeBook.ts restore() without portfolios. The backup holds the same
   trades without the field. TradeSync.tla covers what a restore does to trades the backup lacks. *)
OldBackupRestored(d) ==
  /\ restores < MaxRestores /\ restores' = restores + 1
  /\ saved # {} /\ \A i \in saved : Held(dev[d].trades[i]) /\ dev[d].trades[i] = trades[i]
  /\ \A x \in Devices : dev[x].out = Empty /\ dev[x].phase = "idle"
  /\ LET bare == [i \in Ids |-> IF i \in saved THEN [qty |-> 1, portfolio |-> UNSAID] ELSE NONE]
         next == [i \in Ids |-> IF i \in saved THEN Keep(bare[i], dev[d].trades[i]) ELSE NONE]
     IN dev' = [dev EXCEPT ![d].trades = next, ![d].out = Empty, ![d].restoring = [gen |-> restores + 1, trades |-> bare]]
  /\ UNCHANGED <<store, trades, list, restored, saved, placed, sayers, listed, listSayers, ops, programs, wipes, lost>>

(* CODE: src/outbox.ts over(). *)
Over(theirs, out) == [i \in Ids |-> IF Held(out[i]) THEN Keep(out[i], theirs[i]) ELSE theirs[i]]
OverG(theirs, outG) == IF outG = NOTHING THEN theirs ELSE outG = "set"

(* CODE: src/tradeBook.ts take(). *)
Taken(r) ==
  [r EXCEPT !.store = store, !.phase = "idle", !.sent = Empty, !.sentG = NOTHING, !.sentRestore = NoRestore,
            !.trades = IF r.restoring.gen # 0 THEN @ ELSE Over(trades, r.out),
            !.list = IF r.restoring.gen # 0 THEN @ ELSE OverG(list, r.outG)]

(* CODE: src/tradeBook.ts fill(). *)
Offer(r, i) ==
  IF Held(r.out[i]) \/ ~Held(r.trades[i]) THEN r.out[i]
  ELSE IF ~Held(trades[i]) THEN r.trades[i]
  ELSE IF Mutant # "refill-skips-portfolio" /\ Keep(trades[i], r.trades[i]) # trades[i] THEN Keep(trades[i], r.trades[i])
  ELSE NONE

Gets(d) ==
  /\ dev[d].phase = "idle"
  /\ LET r == dev[d]
         filling == r.store # store /\ r.restoring.gen = 0
         out == IF filling THEN [i \in Ids |-> Offer(r, i)] ELSE r.out
         outG == IF filling /\ r.outG = NOTHING /\ r.list /\ ~list THEN "set" ELSE r.outG
         r1 == [r EXCEPT !.out = out, !.outG = outG]
     IN dev' = [dev EXCEPT ![d] =
          IF out = Empty /\ outG = NOTHING /\ r.restoring.gen = 0 THEN Taken(r1)
          ELSE [r1 EXCEPT !.phase = "posting", !.asked = store, !.sent = out, !.sentG = outG, !.sentRestore = r.restoring]]
  /\ UNCHANGED <<store, trades, list, restored, saved, placed, sayers, listed, listSayers, ops, programs, wipes,
                 restores, lost>>

Posts(d, replyLost) ==
  /\ dev[d].phase = "posting"
  /\ replyLost => lost < MaxLost
  /\ lost' = IF replyLost THEN lost + 1 ELSE lost
  /\ LET r == dev[d]
         replacing == r.sentRestore.gen # 0 /\ r.sentRestore.gen # restored
         base == [i \in Ids |-> IF ~replacing THEN trades[i]
                                ELSE IF Mutant = "old-restore-resets" THEN r.sentRestore.trades[i]
                                ELSE Keep(r.sentRestore.trades[i], trades[i])]
         land(i) == IF Mutant = "merge-resets" THEN r.sent[i] ELSE Keep(r.sent[i], base[i])
     IN /\ trades' = [i \in Ids |-> IF Held(r.sent[i]) THEN land(i) ELSE base[i]]
        /\ list' = OverG(list, r.sentG)
        /\ restored' = IF r.sentRestore.gen # 0 THEN r.sentRestore.gen ELSE restored
        /\ dev' = [dev EXCEPT ![d].phase = IF replyLost THEN "idle" ELSE "posted"]
  /\ UNCHANGED <<store, saved, placed, sayers, listed, listSayers, ops, programs, wipes, restores>>

(* The reply is the copy as it was when the POST landed. Reading it here instead only lets a device hear of later
   changes sooner, and the stream would send it back for those anyway. *)
Hears(d) ==
  /\ dev[d].phase = "posted"
  /\ LET r == dev[d]
         settled == [r EXCEPT !.out = [i \in Ids |-> IF r.out[i] = r.sent[i] THEN NONE ELSE r.out[i]],
                              !.outG = IF r.outG = r.sentG THEN NOTHING ELSE @,
                              !.restoring = IF r.restoring = r.sentRestore THEN NoRestore ELSE @]
     IN dev' = [dev EXCEPT ![d] = IF r.asked = store THEN Taken(settled) ELSE [settled EXCEPT !.phase = "idle"]]
  /\ UNCHANGED <<store, trades, list, restored, saved, placed, sayers, listed, listSayers, ops, programs, wipes,
                 restores, lost>>

(* Everything has been sent. *)
Settled ==
  \A d \in Devices :
    /\ dev[d].phase = "idle" /\ dev[d].out = Empty /\ dev[d].outG = NOTHING /\ dev[d].restoring.gen = 0
    /\ dev[d].store = store

Seen == \A d \in Devices : dev[d].trades = trades /\ dev[d].list = list

ServerWiped ==
  /\ CalmWipe => Settled /\ Seen
  /\ wipes < MaxWipes /\ wipes' = wipes + 1
  /\ store' = store + 1 /\ trades' = Empty /\ list' = FALSE /\ restored' = 0
  /\ dev' = [d \in Devices |-> IF dev[d].phase = "idle" THEN dev[d] ELSE [dev[d] EXCEPT !.phase = "idle"]]
  /\ UNCHANGED <<saved, placed, sayers, listed, listSayers, ops, programs, restores, lost>>

Next ==
  \/ \E d \in Devices :
       \/ \E i \in Ids :
            \/ \E p \in {UNSAID, G} : OwnerAdds(d, i, p)
            \/ \E p \in {FIRST, G} : OwnerMoves(d, i, p)
            \/ OwnerEdits(d, i)
       \/ \E on \in BOOLEAN : OwnerLists(d, on)
       \/ OldBackupRestored(d) \/ Gets(d) \/ Hears(d)
       \/ \E replyLost \in BOOLEAN : Posts(d, replyLost)
  \/ \E i \in Ids : ProgramSaves(i)
  \/ ServerWiped

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules, in the owner's words.                                        *)
(***************************************************************************)

(* Nothing done with portfolios loses a trade, deleting one included. *)
NoTradeLost == Settled => \A i \in saved : Held(trades[i])
NoTradeHidden == \A i \in saved : \E d \in Devices : Held(dev[d].trades[i])

(* A trade is where the owner last put it, whatever programs, old pages, old backups, lost replies and a lost server
   did since. Where two devices both said, the later save wins, as it does for the rest of a trade. *)
StaysPut ==
  Settled => \A i \in saved :
    Cardinality(sayers[i]) = 1 /\ placed[i] # UNSAID => trades[i].portfolio = placed[i]

(* The same for the portfolio itself. *)
ListStays == Settled /\ Cardinality(listSayers) = 1 => list = listed
=============================================================================
