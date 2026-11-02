---------------------------- MODULE TradeSync ----------------------------
(***************************************************************************)
(* Portfolio trade sync: TradeBook in each browser tab, TradeStore on the  *)
(* server, and the two devices or two tabs that share them.                *)
(*                                                                         *)
(* One action is one unbroken run of JavaScript. Browser code runs to its  *)
(* next await, so an action starts where an await resumes and ends at the  *)
(* next one that can yield to another task. Rule: the "CODE:" line above   *)
(* each action names the lines it stands for.                              *)
(*                                                                         *)
(* A trade is an id with a revision. Revision 0 means "not held". In an    *)
(* outbox, ABSENT means no entry and 0 means the `null` of a removal.      *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

CONSTANTS
  NumIds,        \* distinct trades
  MaxRev,        \* contents one trade can have
  MaxOps,        \* saves the owner makes: add, edit, delete
  MaxVersion,    \* state bound on the server's version
  MaxStores,     \* store ids the server can ever make
  MaxCrashes,    \* server stops
  MaxWipes,      \* times trades.json is lost while the server is down
  MaxRestores,   \* backups taken, and backups restored
  MaxReloads,    \* page reloads
  MaxBadReplies, \* GET replies that aren't the trades API
  BadReplies,    \* which ones: a subset of {"page", "404"}
  MaxOutages,    \* times a device goes offline
  MaxShown,      \* times the owner returns to a tab
  MaxWriteFails, \* JsonFile writes that fail, a full disk for instance
  FreshStart,    \* TRUE: every page opens new to the store. FALSE: already synced on store 1.
  SameDevice,    \* TRUE: the two tabs share one browser. FALSE: two devices.
  ReplaceWins,   \* TRUE: applies the accepted exclusion, see `first` in ServerAppliesChange
  TabIsElsewhere,\* TRUE: extends it to another tab of the restoring browser
  SetWithReplaceWins, \* TRUE: excuses a set sent with a replace, for the findings `resent-set-undoes-delete` and
                      \* `edit-outlives-restore`: it may lift a delete when skipped, and may outlive the restore
  CalmElsewhere, \* TRUE: at a restore, no other device has anything unsent or a round running
  NoDeleteWaiting, \* TRUE: at a restore, nothing anywhere holds an unsent delete of a trade in the backup
  QuietPage,     \* TRUE: nobody saves on the restoring browser between the reload and finishRestore
  DurableReads,  \* TRUE: nothing is read or queued while a write is pending, so no reply runs ahead of the file
  LegacyDevice,  \* TRUE: device 1 predates store ids and holds a version instead
  Mutant         \* "none", or a deliberately broken variant, each one a code edit

ABSENT == -1
NONE == -1
NOBODY == 0
Ids == 1..NumIds
Revs == 1..MaxRev
Tabs == {1, 2}
Dev(t) == IF SameDevice THEN 1 ELSE t
Devices == {Dev(t) : t \in Tabs}
TabsOf(d) == {t \in Tabs : Dev(t) = d}

Empty == [i \in Ids |-> 0]
Clear == [i \in Ids |-> ABSENT]
NoCopy == [store |-> 0, version |-> 0, trades |-> Empty, removed |-> {}, restored |-> 0]
NoBackup == [i \in Ids |-> NONE]
\* A restore: its `replace.id`, and the backup's trades. `gen` also stands for object identity in
\* `this.restoring === replace`. restore() makes the id once for each pending restore, so one `gen` is one id.
NoRestore == [gen |-> 0, trades |-> Empty]
IdsIn(trades) == {i \in Ids : trades[i] > 0}
Unsent(o) == {i \in Ids : o[i] # ABSENT}

VARIABLES
  up,        \* the server process is running
  copy,      \* TradeStore.copy, in memory; NoCopy while down
  file,      \* data/trades.json as it is on disk; NoCopy when there is none
  writes,    \* JsonFile's chain of saves, oldest first: what each writes and whose POST waits on it
  storeSeq,  \* store ids made so far
  online,    \* each device can reach the server
  ls,        \* each device's localStorage
  tab,       \* each tab's TradeBook in memory, and where its round is
  used,      \* history: ids ever saved
  gone,      \* history: ids deleted on purpose, by Delete or by a restore
  buried,    \* history: gone ids the server has acknowledged as removed, on any store
  buriedHere,\* history: the same, on the store the server has now
  displaced, \* history: what the last restore replaced
  restorer,  \* history: the device of the last restore
  lastBy,    \* history: the tab that last saved each id
  backup,    \* the backup file, NoBackup until taken: localStorage's trades at that time
  ops, crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails

vars == <<up, copy, file, writes, storeSeq, online, ls, tab, used, gone, buried, buriedHere, displaced, restorer,
          lastBy, backup, ops, crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails>>
history == <<used, gone, buried, buriedHere, displaced, restorer, lastBy, backup>>
budgets == <<ops, crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails>>

Reachable(t) == up /\ online[Dev(t)]

(* CODE: src/tradeBook.ts:22-31 fields read from localStorage. A page starts with nothing in flight. *)
Page(l) ==
  [ trades |-> l.trades, outbox |-> l.outbox, store |-> l.store,
    version |-> NONE,
    restoring |-> l.restoring,  \* this.restoring: read once, so a tab that was open at a restore doesn't have it
    phase |-> "getting",        \* start() -> sync() -> round() -> fetch(GET): :35-42,:78-81,:93
    reply |-> NoCopy, sending |-> Clear,
    replacing |-> NoRestore,    \* send()'s `replace`
    asked |-> 0,                \* the store of the GET this round's POST follows
    armed |-> FALSE,            \* this.retry is set
    queued |-> FALSE,           \* a further round waits on this.running
    notified |-> NONE,          \* an SSE `trades` event on its way: its version
    notifiedStore |-> 0,        \* and its store
    stream |-> "off",           \* "off" before listen(), then "lost" or "live"
    noServer |-> FALSE,
    startup |-> l.pending.gen # 0, \* finishRestore is still to run: src/main.ts:2367
    firstDone |-> FALSE ]       \* start()'s first round is over, which is what src/main.ts:2367 waits on

NewLs(t, s, seen) ==
  [ trades |-> t, outbox |-> Clear, store |-> s, seen |-> seen, restoring |-> NoRestore, pending |-> NoRestore ]

LegacyTrades == [i \in Ids |-> IF i = 1 THEN 1 ELSE 0]

Init ==
  /\ up = TRUE
  /\ writes = <<>>
  /\ storeSeq = 1
  /\ online = [d \in Devices |-> TRUE]
  /\ used = (IF LegacyDevice THEN {1} ELSE {})
  /\ gone = {} /\ buried = {} /\ buriedHere = {} /\ displaced = {} /\ restorer = NONE /\ backup = NoBackup
  /\ lastBy = [i \in Ids |-> NONE]
  /\ ops = 0 /\ crashes = 0 /\ wipes = 0 /\ restores = 0 /\ taken = 0 /\ reloads = 0 /\ bad = 0 /\ outages = 0
  /\ shown = 0 /\ writeFails = 0
  /\ IF LegacyDevice
       \* The server and the device as they were before stores had ids: tradeBook.ts:12-13, server/trades.ts:30-37
       THEN /\ copy = [store |-> 1, version |-> 1, trades |-> LegacyTrades, removed |-> {}, restored |-> 0]
            /\ file = copy
            /\ ls = [d \in Devices |-> IF d = 1 THEN NewLs(LegacyTrades, 0, 1) ELSE NewLs(Empty, 0, NONE)]
       \* server/trades.ts:43: a new store has an id, version 0, and isn't written yet
       ELSE /\ copy = [store |-> 1, version |-> 0, trades |-> Empty, removed |-> {}, restored |-> 0]
            /\ file = NoCopy
            /\ ls = [d \in Devices |-> NewLs(Empty, IF FreshStart THEN 0 ELSE 1, NONE)]
  /\ tab = [t \in Tabs |->
             IF FreshStart \/ LegacyDevice THEN Page(ls[Dev(t)])
             ELSE [Page(ls[Dev(t)]) EXCEPT !.phase = "idle", !.version = 0, !.stream = "live", !.firstDone = TRUE]]

(* CODE: src/tradeBook.ts:88-93, the start of round(): clearTimeout, the noServer check, then fetch. *)
StartRound(r) ==
  IF r.noServer THEN [r EXCEPT !.armed = FALSE, !.firstDone = TRUE]
  ELSE [r EXCEPT !.phase = "getting", !.armed = FALSE]

(* CODE: src/tradeBook.ts:78-81 sync(): a round chained on this.running. Rounds waiting are coalesced to one flag:
   each starts from the then-current state, so a second adds only what a later trigger would. *)
Sync(r) == IF r.phase = "idle" THEN StartRound(r) ELSE [r EXCEPT !.queued = TRUE]

(* CODE: src/tradeBook.ts:83-86 later(), and the end of round(), after which the chain runs what queued. *)
EndRound(r, retry) ==
  LET done == [r EXCEPT !.phase = "idle", !.reply = NoCopy, !.sending = Clear, !.replacing = NoRestore, !.asked = 0,
                        !.firstDone = TRUE,
                        !.armed = (r.armed \/ (retry /\ Mutant # "no-retry"))]
  IN IF r.queued THEN StartRound([done EXCEPT !.queued = FALSE]) ELSE done

(***************************************************************************)
(* Pure pieces of TradeBook, one per method.                               *)
(***************************************************************************)

(* CODE: src/tradeBook.ts:45-49 changeOutbox starts from what's stored, so tabs share it. *)
Shared(r, l) == IF Mutant = "outbox-no-reread" THEN r.outbox ELSE l.outbox

(* CODE: src/tradeBook.ts:125-126 fill returns unless nothing is restoring and this device is new to the store.
   this.store is the tab's own; the version is read now. *)
NewToStore(r, l, c) ==
  /\ r.restoring.gen = 0 \/ Mutant = "fill-while-restoring"
  /\ \/ Mutant = "fill-always"
     \/ r.store # c.store /\ (l.seen = NONE \/ c.version < l.seen)

(* CODE: src/tradeBook.ts:129-135 sends what only this tab holds. isOpening is left out, see the skill's scope. *)
Refilled(o, r, c) == [i \in Ids |-> IF r.trades[i] > 0 /\ c.trades[i] = 0 /\ o[i] = ABSENT THEN r.trades[i] ELSE o[i]]

(* CODE: src/tradeBook.ts:184-191 take(): the server's copy with the outbox on top. *)
Overlaid(c, o) == [i \in Ids |-> IF o[i] = ABSENT THEN c.trades[i] ELSE o[i]]

(* CODE: src/tradeBook.ts:181-183 take() leaves the view alone while a restore is on its way. *)
KeepsView(r) == r.restoring.gen # 0

(* CODE: src/tradeBook.ts:176-197 take(). localStorage's trades are written only when the result differs from this
   tab's own memory: :194. *)
TookLs(l, r, c) ==
  LET next == Overlaid(c, r.outbox)
  IN [l EXCEPT !.store = c.store, !.seen = NONE, !.trades = IF ~KeepsView(r) /\ next # r.trades THEN next ELSE l.trades]

TookTab(r, c) ==
  [r EXCEPT !.store = c.store, !.version = c.version, !.trades = IF KeepsView(r) THEN @ ELSE Overlaid(c, r.outbox)]

(* CODE: shared/trades.ts:62-89 applyTradeChange. A replace whose id the store has already applied is skipped: :63.
   Otherwise it comes first: what the store holds goes into `removed`, the backup's ids leave it, and the backup becomes
   the trades. Then removals, then sets, which `removed` ignores, except that any set in a change carrying a replace,
   skipped or not, first leaves `removed`: :80-82. A removal is remembered whether or not the store held the trade. *)
Carries(rep) == rep.gen # 0 /\ Mutant # "replace-ignored"
Replaces(c, rep) == Carries(rep) /\ (rep.gen # c.restored \/ Mutant = "replace-no-id")

Applied(c, sending, rep) ==
  LET replacing == Replaces(c, rep)
      base == IF replacing THEN rep.trades ELSE c.trades
      forgotten == IF replacing THEN (c.removed \cup IdsIn(c.trades)) \ IdsIn(base) ELSE c.removed
      withRemovals == forgotten \cup {i \in Ids : sending[i] = 0}
      remembered == IF Replaces(c, rep) THEN withRemovals \ {i \in Ids : sending[i] > 0} ELSE withRemovals
      blocked(i) == i \in remembered /\ Mutant # "no-tombstone"
  IN [c EXCEPT !.version = c.version + 1,
               !.removed = remembered,
               !.restored = IF Carries(rep) THEN rep.gen ELSE c.restored,
               !.trades = [i \in Ids |->
                 IF sending[i] = ABSENT THEN base[i]
                 ELSE IF sending[i] = 0 THEN 0
                 ELSE IF blocked(i) THEN base[i]
                 ELSE sending[i]]]

(***************************************************************************)
(* The owner.                                                              *)
(***************************************************************************)

(* CODE: src/tradeBook.ts:51-66 save(). Adds to what's stored, and writes the trades this tab sees, whatever another
   tab stored there. Trade ids are random: src/portfolio.ts:70, so a new id is any unused one. *)
Saved(t, id, rev) ==
  LET r == tab[t]
      l == ls[Dev(t)]
      o == [Shared(r, l) EXCEPT ![id] = rev]
      next == [r.trades EXCEPT ![id] = rev]
  IN /\ QuietPage => l.pending.gen = 0
     /\ ls' =[ls EXCEPT ![Dev(t)].outbox = o, ![Dev(t)].trades = next]
     /\ tab' = [tab EXCEPT ![t] = Sync([r EXCEPT !.outbox = o, !.trades = next])]
     /\ ops' = ops + 1
     /\ lastBy' = IF MaxRestores > 0 THEN [lastBy EXCEPT ![id] = t] ELSE lastBy

OwnerAdds(t) ==
  /\ ops < MaxOps
  /\ used # Ids
  /\ \E id \in Ids \ used :
       /\ \A other \in Ids \ used : id <= other
       /\ Saved(t, id, 1)
       /\ used' = used \cup {id}
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, gone, buried, buriedHere, displaced, restorer, backup,
                 crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails>>

OwnerEdits(t) ==
  /\ ops < MaxOps
  /\ \E id \in IdsIn(tab[t].trades), rev \in Revs :
       /\ rev # tab[t].trades[id]
       /\ Saved(t, id, rev)
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, used, gone, buried, buriedHere, displaced, restorer,
                 backup, crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails>>

OwnerDeletes(t) ==
  /\ ops < MaxOps
  /\ \E id \in IdsIn(tab[t].trades) :
       /\ Saved(t, id, 0)
       /\ gone' = gone \cup {id}
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, used, buried, buriedHere, displaced, restorer, backup,
                 crashes, wipes, restores, taken, reloads, bad, outages, shown, writeFails>>

(* CODE: src/backup.ts:33-39 createBackup: the backup is what localStorage holds. *)
OwnerTakesBackup(t) ==
  /\ taken < MaxRestores
  /\ taken' = taken + 1
  /\ backup' = ls[Dev(t)].trades
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, tab, used, gone, buried, buriedHere, displaced,
                 restorer, lastBy, ops, crashes, wipes, restores, reloads, bad, outages, shown, writeFails>>

ServerHolds(i) ==
  IF up THEN copy.trades[i] > 0 ELSE file.trades[i] > 0

(* A request whose page has gone is still in the chain, with nobody waiting on it. *)
Orphaned(leaving) ==
  [n \in DOMAIN writes |-> IF writes[n].owner \in leaving THEN [writes[n] EXCEPT !.owner = NOBODY] ELSE writes[n]]

(* CODE: src/main.ts:806-814 restore() then location.reload(); src/backup.ts:83-117 applyBackup clears only `tickr:`
   keys, so the outbox, the store id and any restore still waiting survive: tradeBook.ts:9-11. The page that reloads
   loses its round in flight. *)
OwnerRestores(t) ==
  /\ backup # NoBackup
  /\ restores < MaxRestores
  /\ CalmElsewhere => \A x \in Tabs : Dev(x) # Dev(t) => tab[x].phase = "idle" /\ Unsent(tab[x].outbox) = {}
  /\ NoDeleteWaiting => \A i \in IdsIn(backup) : /\ \A x \in Tabs : tab[x].outbox[i] # 0
                                                /\ \A o \in Devices : ls[o].outbox[i] # 0
  /\ LET d == Dev(t)
         kept == IdsIn(backup)
         known == IdsIn(tab[t].trades) \cup IdsIn(ls[d].trades) \cup {i \in Ids : ServerHolds(i)}
                  \cup {i \in Ids : tab[t].outbox[i] > 0 \/ ls[d].outbox[i] > 0}
         l == [ls[d] EXCEPT !.trades = backup, !.pending = [gen |-> restores + 1, trades |-> backup]]
     IN /\ ls' = [ls EXCEPT ![d] = l]
        /\ tab' = [tab EXCEPT ![t] = Page(l)]
        /\ writes' = Orphaned({t})
        /\ displaced' = known \ kept
        /\ gone' = (gone \cup (known \ kept)) \ kept
        /\ buried' = buried \ kept
        /\ buriedHere' = buriedHere \ kept
        /\ restorer' = d
        /\ restores' = restores + 1
  /\ UNCHANGED <<up, copy, file, storeSeq, online, used, lastBy, backup, ops, crashes, wipes, taken, reloads,
                 bad, outages, shown, writeFails>>

(* CODE: src/main.ts:2367 finishRestore runs when start()'s first round is over, whatever later rounds are doing,
   :816-828, then src/tradeBook.ts:69-76 restore(), which empties the outbox and holds the whole backup. *)
FinishStart(t) ==
  /\ tab[t].startup
  /\ tab[t].firstDone
  /\ LET d == Dev(t)
         l == ls[d]
         r == [tab[t] EXCEPT !.startup = FALSE]
         keep == Mutant = "restore-keeps-outbox"
     IN IF l.pending.gen # 0
        THEN /\ ls' = [ls EXCEPT ![d].pending = NoRestore, ![d].restoring = l.pending, ![d].trades = l.pending.trades,
                                 ![d].outbox = IF keep THEN @ ELSE Clear]
             /\ tab' = [tab EXCEPT ![t] = Sync([r EXCEPT !.outbox = IF keep THEN @ ELSE Clear,
                                                         !.restoring = l.pending,
                                                         !.trades = l.pending.trades])]
        ELSE /\ tab' = [tab EXCEPT ![t] = r]
             /\ UNCHANGED ls
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, history, budgets>>

(* CODE: src/tradeBook.ts:21-31 a new page reads localStorage. Trades only in another tab's memory aren't there. *)
PageReloads(t) ==
  /\ reloads < MaxReloads
  /\ reloads' = reloads + 1
  /\ tab' = [tab EXCEPT ![t] = Page(ls[Dev(t)])]
  /\ writes' = Orphaned({t})
  /\ UNCHANGED <<up, copy, file, storeSeq, online, ls, history, ops, crashes, wipes, restores, taken, bad, outages,
                 shown, writeFails>>

(* CODE: src/tradeBook.ts:36-40 the visibilitychange listener. Taken when idle: mid-round it only queues a round,
   which save, the stream and the timer reach too. *)
TabShown(t) ==
  /\ shown < MaxShown
  /\ tab[t].phase = "idle"
  /\ shown' = shown + 1
  /\ tab' = [tab EXCEPT ![t] = Sync(@)]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, ops, crashes, wipes, restores, taken, reloads,
                 bad, outages, writeFails>>

(***************************************************************************)
(* One round of sync. fetch and res.json are the awaits.                   *)
(***************************************************************************)

(* CODE: src/tradeBook.ts:83-86 the timer later() set. *)
RetryFires(t) ==
  /\ tab[t].armed
  /\ tab' = [tab EXCEPT ![t] = Sync([@ EXCEPT !.armed = FALSE])]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, budgets>>

(* CODE: server/trades.ts:78-80 GET sends store.current, written or not. The reply can sit in flight past anything. *)
ServerAnswersGet(t) ==
  /\ tab[t].phase = "getting"
  /\ Reachable(t)
  /\ DurableReads => writes = <<>>
  /\ tab' =[tab EXCEPT ![t].phase = "gotten", ![t].reply = copy]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, budgets>>

(* CODE: src/tradeBook.ts:93,:149-156 a fetch that fails, a reply that isn't ok (a 500 from a failed save:
   server/trades.ts:89-91), or a reply that doesn't arrive because the connection died. Each ends in later(): :116-118. *)
RequestFails(t) ==
  /\ \/ tab[t].phase = "failed"
     \/ tab[t].phase \in {"getting", "posting", "gotten", "posted"} /\ ~Reachable(t)
  /\ tab' = [tab EXCEPT ![t] = EndRound(@, TRUE)]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, budgets>>

(* CODE: src/tradeBook.ts:94-107 a 404 or an ok reply without trades ends sync only when no server has answered this
   page yet; otherwise it falls through to later(). Whatever sits in front of the server can answer this, whether the
   server is up or not. *)
BadReply(t) ==
  /\ bad < MaxBadReplies
  /\ tab[t].phase = "getting"
  /\ online[Dev(t)]
  /\ \E kind \in BadReplies :
       LET latches == tab[t].version = NONE \/ Mutant = "bad-reply-latches"
       IN tab' = [tab EXCEPT ![t] = EndRound([@ EXCEPT !.noServer = latches], ~latches)]
  /\ bad' = bad + 1
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, ops, crashes, wipes, restores, taken, reloads,
                 outages, shown, writeFails>>

(* CODE: src/tradeBook.ts:108-111 runs without yielding from the parsed GET reply to the POST leaving, through listen()
   :205-216, fill() :123-136 and the start of send() :139-153. send() reads this tab's this.outbox, which is what's
   stored only if fill() reached changeOutbox. With an empty outbox and no restore, send() returns at :141-143 and
   take() runs before anything else can, :113-115. *)
TabGetsCopy(t) ==
  /\ tab[t].phase = "gotten"
  /\ LET d == Dev(t)
         r == tab[t]
         l == ls[d]
         c == r.reply
         filling == NewToStore(r, l, c)
         o == IF filling THEN Refilled(Shared(r, l), r, c) ELSE r.outbox
         r1 == [r EXCEPT !.outbox = o, !.stream = IF @ = "off" THEN "lost" ELSE @]
         l1 == IF filling THEN [l EXCEPT !.outbox = o] ELSE l
     IN IF Unsent(o) = {} /\ r.restoring.gen = 0
        THEN /\ ls' = [ls EXCEPT ![d] = TookLs(l1, r1, c)]
             /\ tab' = [tab EXCEPT ![t] = EndRound(TookTab(r1, c), FALSE)]
        ELSE /\ ls' = [ls EXCEPT ![d] = l1]
             /\ tab' = [tab EXCEPT ![t] = [r1 EXCEPT !.phase = "posting", !.sending = o, !.replacing = r.restoring,
                                                     !.asked = c.store]]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, history, budgets>>

(* CODE: server/trades.ts:82,:86 reads the change, then :57-58 applies it in memory and queues the write
   (server/jsonFile.ts:68-89). The reply and the stream wait for that write. Under the mutant, they don't.

   A restore that lands replaces what's there, and history keeps the rules honest about that. What it displaced joins
   `displaced`, so RestoreReplaces covers it. With ReplaceWins, and only the first time this store sees this restore,
   what another device saved or deleted while the restore waited gives way to it: the accepted exclusion. Without
   ReplaceWins those are the rows that show the behaviour. A save from the restoring browser is excused only under
   TabIsElsewhere, and a replace sent again excuses nothing, because the store skips it. A delete that gave way stays
   in `gone`: if it is still on its way, it lands after the restore and is honoured. *)
ServerAppliesChange(t) ==
  /\ tab[t].phase = "posting"
  /\ Reachable(t)
  /\ DurableReads => writes = <<>>
  /\ LET s == tab[t].sending
         rep == tab[t].replacing
         next == Applied(copy, s, rep)
         removes == {i \in Ids : s[i] = 0}
         shed == IF Replaces(copy, rep) THEN (IdsIn(copy.trades) \ IdsIn(next.trades)) \ removes ELSE {}
         first == ReplaceWins /\ rep.gen # 0 /\ rep.gen # copy.restored
         elsewhere == {i \in Ids : TabIsElsewhere \/ Dev(lastBy[i]) # Dev(t)}
         lost == IF first THEN shed \cap elsewhere ELSE {}
         excused == IF SetWithReplaceWins /\ Carries(rep) THEN {i \in Ids : s[i] > 0} ELSE {}
         resentSets == IF Replaces(copy, rep) THEN {} ELSE excused
         back == IF first THEN gone \cap IdsIn(next.trades) \cap elsewhere ELSE gone \cap resentSets
         queued == [n \in DOMAIN writes |-> [writes[n] EXCEPT !.removes = @ \ back]]
         ack == removes \cup shed
         early == Mutant = "ack-before-disk"
     IN /\ copy' = next
        /\ writes' = Append(queued, [snap |-> next, owner |-> IF early THEN NOBODY ELSE t,
                                     removes |-> IF early THEN {} ELSE ack])
        /\ gone' = gone \cup lost
        /\ displaced' = (displaced \ excused) \cup shed
        /\ IF early
           THEN /\ tab' = [x \in Tabs |->
                             LET told == IF tab[x].stream = "live"
                                         THEN [tab[x] EXCEPT !.notified = next.version, !.notifiedStore = next.store]
                                         ELSE tab[x]
                             IN IF x = t THEN [told EXCEPT !.phase = "posted", !.reply = next] ELSE told]
                /\ buried' = (buried \ back) \cup (ack \cap gone')
                /\ buriedHere' = (buriedHere \ back) \cup (ack \cap gone')
           ELSE /\ tab' = [tab EXCEPT ![t].phase = "writing"]
                /\ buried' = buried \ back
                /\ buriedHere' = buriedHere \ back
  /\ UNCHANGED <<up, file, storeSeq, online, ls, used, restorer, lastBy, backup, budgets>>

(* CODE: src/tradeBook.ts:161-171 drops what went out and hasn't changed since, clears the restore if this POST carried
   the one this tab still holds, then :173 and :113-118 take() in the same turn if the reply's store is the GET's, and
   later() if not. *)
TabGetsAnswer(t) ==
  /\ tab[t].phase = "posted"
  /\ LET d == Dev(t)
         r == tab[t]
         base == Shared(r, ls[d])
         o == [i \in Ids |-> IF (r.sending[i] # ABSENT /\ base[i] = r.sending[i]) \/ Mutant = "send-clears-all"
                             THEN ABSENT ELSE base[i]]
         clears == /\ r.replacing.gen # 0
                   /\ Mutant # "replace-not-cleared"
                   /\ r.restoring = r.replacing \/ Mutant = "replace-cleared-any"
         r1 == [r EXCEPT !.outbox = o, !.restoring = IF clears THEN NoRestore ELSE @]
         l1 == [ls[d] EXCEPT !.outbox = o, !.restoring = IF clears THEN NoRestore ELSE @]
     IN IF r.reply.store = r.asked \/ Mutant = "send-no-store-compare"
        THEN /\ ls' = [ls EXCEPT ![d] = TookLs(l1, r1, r.reply)]
             /\ tab' = [tab EXCEPT ![t] = EndRound(TookTab(r1, r.reply), FALSE)]
        ELSE /\ ls' = [ls EXCEPT ![d] = l1]
             /\ tab' = [tab EXCEPT ![t] = EndRound(r1, TRUE)]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, history, budgets>>

(* CODE: src/data/serverStream.ts reconnect, server/app.ts:138-139 a stream opens with the current version and store. *)
StreamConnects(t) ==
  /\ tab[t].stream = "lost"
  /\ Reachable(t)
  /\ tab' = [tab EXCEPT ![t].stream = "live", ![t].notified = copy.version, ![t].notifiedStore = copy.store]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, budgets>>

(* CODE: src/tradeBook.ts:211-215 compares version and store. Later events replace earlier ones here: the test reads
   this.version on arrival, so only the last event can leave a round unstarted. *)
StreamEvent(t) ==
  /\ tab[t].notified # NONE
  /\ LET r == [tab[t] EXCEPT !.notified = NONE, !.notifiedStore = 0]
         moved == \/ tab[t].notified # r.version
                  \/ tab[t].notifiedStore # r.store /\ Mutant # "stream-no-store"
                  \/ Unsent(r.outbox) # {}
     IN tab' = [tab EXCEPT ![t] = IF moved THEN Sync(r) ELSE r]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, online, ls, history, budgets>>

(***************************************************************************)
(* The server and the network.                                             *)
(***************************************************************************)

(* CODE: server/jsonFile.ts:70-83 the oldest queued write ends in a rename, then server/trades.ts:59-62 tells every
   stream and answers. Both read this.copy, which can be ahead of this write. *)
FileWritten ==
  /\ writes # <<>>
  /\ up
  /\ LET w == Head(writes)
         told(x) == IF tab[x].stream = "live"
                    THEN [tab[x] EXCEPT !.notified = copy.version, !.notifiedStore = copy.store]
                    ELSE tab[x]
     IN /\ file' = w.snap
        /\ writes' = Tail(writes)
        /\ buried' = buried \cup (w.removes \cap gone)
        /\ buriedHere' = buriedHere \cup (w.removes \cap gone)
        /\ tab' = [x \in Tabs |-> IF x = w.owner THEN [told(x) EXCEPT !.phase = "posted", !.reply = copy] ELSE told(x)]
  /\ UNCHANGED <<up, copy, storeSeq, online, ls, used, gone, displaced, restorer, lastBy, backup, budgets>>

(* CODE: server/jsonFile.ts:68-70,:84 a failed write rejects and the chain goes on. server/trades.ts:58 throws past the
   stream, and :89-91 answers 500. The change stays in memory. *)
FileWriteFails ==
  /\ writes # <<>>
  /\ up
  /\ writeFails < MaxWriteFails
  /\ writeFails' = writeFails + 1
  /\ writes' = Tail(writes)
  /\ tab' = LET w == Head(writes)
            IN [x \in Tabs |-> IF x = w.owner THEN [tab[x] EXCEPT !.phase = "failed"] ELSE tab[x]]
  /\ UNCHANGED <<up, copy, file, storeSeq, online, ls, history, ops, crashes, wipes, restores, taken, reloads, bad,
                 outages, shown>>

Severed(r) ==
  [r EXCEPT !.phase = IF @ \in {"getting", "posting", "writing"} THEN "failed" ELSE @,
            !.stream = IF @ = "live" THEN "lost" ELSE @,
            !.notified = NONE,
            !.notifiedStore = 0]

(* No code runs: the process ends. Requests it hadn't answered die with their connections, and writes that hadn't
   renamed die with it. The rename is atomic, so trades.json is the old file or the new one. *)
ServerStops ==
  /\ up
  /\ crashes < MaxCrashes
  /\ up' = FALSE
  /\ copy' = NoCopy
  /\ writes' = <<>>
  /\ crashes' = crashes + 1
  /\ tab' = [t \in Tabs |-> Severed(tab[t])]
  /\ UNCHANGED <<file, storeSeq, online, ls, history, ops, wipes, restores, taken, reloads, bad, outages, shown,
                 writeFails>>

(* Trades.json deleted, or unreadable, which server/jsonFile.ts:38-50 moves aside. *)
ServerLosesData ==
  /\ ~up
  /\ wipes < MaxWipes
  /\ file # NoCopy
  /\ file' = NoCopy
  /\ wipes' = wipes + 1
  /\ UNCHANGED <<up, copy, writes, storeSeq, online, ls, tab, history, ops, crashes, restores, taken, reloads, bad,
                 outages, shown, writeFails>>

(* CODE: server/trades.ts:24-28 and :40-44. With no file a new store gets a new id, version 0 and no `removed`. The
   settings-store migration at :45-48 is left out, see the skill's scope. *)
ServerStarts ==
  /\ ~up
  /\ up' = TRUE
  /\ IF file # NoCopy
     THEN /\ copy' = file
          /\ UNCHANGED <<storeSeq, buriedHere>>
     ELSE /\ storeSeq < MaxStores
          /\ storeSeq' = storeSeq + 1
          /\ copy' = [store |-> storeSeq + 1, version |-> 0, trades |-> Empty, removed |-> {}, restored |-> 0]
          /\ buriedHere' = {}
  /\ UNCHANGED <<file, writes, online, ls, tab, used, gone, buried, displaced, restorer, lastBy, backup, budgets>>

DeviceGoesOffline(d) ==
  /\ online[d]
  /\ outages < MaxOutages
  /\ outages' = outages + 1
  /\ online' = [online EXCEPT ![d] = FALSE]
  /\ tab' = [t \in Tabs |-> IF Dev(t) = d THEN Severed(tab[t]) ELSE tab[t]]
  /\ writes' = Orphaned(TabsOf(d))
  /\ UNCHANGED <<up, copy, file, storeSeq, ls, history, ops, crashes, wipes, restores, taken, reloads, bad, shown,
                 writeFails>>

DeviceComesOnline(d) ==
  /\ ~online[d]
  /\ online' = [online EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<up, copy, file, writes, storeSeq, ls, tab, history, budgets>>

Next ==
  \/ \E t \in Tabs :
       \/ OwnerAdds(t) \/ OwnerEdits(t) \/ OwnerDeletes(t) \/ OwnerTakesBackup(t) \/ OwnerRestores(t)
       \/ FinishStart(t) \/ PageReloads(t) \/ TabShown(t) \/ RetryFires(t)
       \/ ServerAnswersGet(t) \/ RequestFails(t) \/ BadReply(t) \/ TabGetsCopy(t)
       \/ ServerAppliesChange(t) \/ TabGetsAnswer(t) \/ StreamConnects(t) \/ StreamEvent(t)
  \/ FileWritten \/ FileWriteFails \/ ServerStops \/ ServerLosesData \/ ServerStarts
  \/ \E d \in Devices : DeviceGoesOffline(d) \/ DeviceComesOnline(d)

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules, in the owner's words.                                        *)
(***************************************************************************)

Holds(i) ==
  \/ ServerHolds(i)
  \/ \E d \in Devices : ls[d].trades[i] > 0 \/ ls[d].outbox[i] > 0 \/ ls[d].pending.trades[i] > 0
                        \/ ls[d].restoring.trades[i] > 0
  \/ \E t \in Tabs : tab[t].trades[i] > 0 \/ tab[t].outbox[i] > 0

(* A trade a device saved is never lost while any device holds it, unless it was deleted on purpose.
   The harm of a break: a real trade disappears from the ledger, its cost basis and its tax statement. *)
NoSavedTradeLost == \A i \in used \ gone : Holds(i)

(* A trade the owner deleted, once the server has acknowledged the removal, doesn't come back.
   The harm: a position the owner closed by deleting it shows again and inflates holdings. *)
NoDeletedTradeReturns == \A i \in buried : ~ServerHolds(i)

(* The same on one store: a store that acknowledged a removal doesn't hold that trade again, whether or not an earlier
   store was lost. A wiped store forgets `removed`, so what was removed before the wipe is only NoDeletedTradeReturns'. *)
NoDeletedTradeReturnsHere == \A i \in buriedHere : ~ServerHolds(i)

Settled ==
  /\ up
  /\ \A d \in Devices : online[d] /\ ls[d].pending.gen = 0 /\ ls[d].restoring.gen = 0
  /\ \A t \in Tabs :
       /\ tab[t].phase = "idle" /\ ~tab[t].armed /\ ~tab[t].queued /\ ~tab[t].startup
       /\ tab[t].notified = NONE /\ tab[t].stream # "lost"

(* Once everything is connected and no timer, event or request is left to run, every device shows the server's trades.
   The harm: two devices show different portfolios with nothing left that would reconcile them. *)
AllConverge ==
  Settled => \A t \in Tabs : tab[t].trades = copy.trades /\ Unsent(tab[t].outbox) = {}

RestoreFinished ==
  /\ restorer # NONE
  /\ up
  /\ ls[restorer].pending.gen = 0 /\ ls[restorer].restoring.gen = 0
  /\ \A t \in TabsOf(restorer) :
       ~tab[t].startup /\ tab[t].phase = "idle" /\ Unsent(tab[t].outbox) = {}

(* When a restore has finished, the server holds nothing the restore replaced.
   The harm: the owner goes back to a known good book and it still carries trades the backup doesn't. *)
RestoreReplaces == RestoreFinished => \A i \in displaced : ~ServerHolds(i)

(* A restore that has nothing left to do leaves nothing armed. The store skips a replace it has applied, but take() shows
   nothing while one is held, so left set it freezes this device.
   The harm: this device stops showing what the server holds, and every round sends the whole backup again. *)
RestoreDisarms ==
  \A d \in Devices :
    (/\ up /\ online[d]
     /\ \A t \in TabsOf(d) :
          /\ tab[t].phase = "idle" /\ ~tab[t].armed /\ ~tab[t].queued /\ ~tab[t].startup /\ tab[t].firstDone
          /\ ~tab[t].noServer /\ Unsent(tab[t].outbox) = {})
    => ls[d].restoring.gen = 0

WithinBounds == copy.version <= MaxVersion
=============================================================================
