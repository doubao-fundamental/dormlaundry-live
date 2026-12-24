# DormLaundry Live

**Cosmo Hacks 2026 · College/University Division · Solo entry by kskill**

A dorm laundry room queue and machine reservation tool for college students.
No more carrying a laundry basket down three floors to find every machine taken —
and no more queue fights, forgotten clothes, or 8 PM rush-hour roulette.

## Problem
Shared dorm laundry rooms are a daily friction: students walk down with a full
basket, find all machines busy, and either wait around or make repeat trips.
There is no fair queue (whoever hovers wins), finished loads sit forgotten in
machines for an hour, broken machines are discovered only in person, and
everyone piles in at 8 PM because nobody knows when it is actually quiet.

## What it does
- **Live dashboard** of 8 machines (washers + dryers): available / running /
  reserved / done-awaiting-pickup / out of order, per-second countdowns, a
  one-line room status ("Full house · 3 waiting · next machine frees in
  ~2 min") and a next-machine-free stat, so the room reads in seconds.
  The form hint and primary button follow reality: nothing free → Join is
  the move; a machine free → Reserve is.
- **Type-aware fair queue with real ETAs.** First-come, first-served per
  machine type: a freed dryer goes to the first person who needs a dryer, and
  nobody waiting for a washer loses their place to a machine they cannot use.
  Every queue entry shows position, joined time, why they are in that spot
  (by machine type: "#4 overall, 3rd for a washer"), and an estimated wait
  simulated per type from machine free-times and the people ahead —
  a reserved machine counts as occupied for its cycle, not free at expiry.
  When pickups could slip, the ETA shows its pessimistic bound too
  ("est. wait ~3 min (up to ~14 if pickups slip)") instead of one
  over-confident number — the exact stale-ETA complaint incumbent
  laundry apps get in reviews.
  Reserving a machine someone is queued for is blocked — no cutting, period.
  Starting a machine is guarded the same way: a reservation can only be
  started or released by its owner, Start on a free machine cannot jump
  the queue, direct Reserve enforces the same one-slot rule as the queue,
  and every action is state-machine-checked (no freeing a running machine
  with a stale button).
  An "either" waiter takes the machine type fewer people are waiting for,
  so they never grab the washer a washer-only waiter needs while a dryer
  sits idle.
- **Forgotten-clothes flow.** A finished cycle flips to "done — awaiting
  pickup" with escalating reminders (🔔 → ⏰ at 5 min → 🚨 at 10 min) and
  auto-releases to the lost & found shelf after 15 minutes, so one forgotten
  load can never block the room. No-show reservations expire after 10 minutes.
- **Relay pickup (opt-in timeout hand-off).** At booking, the owner may
  tick "if I'm 10+ min late, the next person in line may move my load to
  the shelf". Only that next-in-line person (for that machine type) may
  relay, only after 10 minutes; the move is logged with a photo
  placeholder (a record that a photo belongs there — this single-device
  demo stores no image and uploads nothing) into the audit timeline and
  the dispute report, and the machine is then promoted fairly to the
  queue head. Without opt-in, relay is refused and counted — nobody's
  clothes are ever moved on someone else's say-so. The opt-in survives
  starting the reservation (the form checkbox can only add it, never
  silently revoke a booking-time promise), and if the queue head changes
  the offer follows the current next-in-line. Seed state demos it: Zoe
  opted in, so her late dryer offers a relay to Jo.
- **Peak-demand heatmap + best-time recommendation.** A 7-day × 16-hour
  demand grid (seeded from typical dorm patterns and labelled as a prior,
  not measured data; real starts on your device are layered on top, with
  the recorded count shown)
  with the current hour highlighted, a "quietest slot left today" tip, and
  an explicit go / wait recommendation that combines the demand prior with
  the live queue: "Go now — W2 is free", "Join the queue now, stay in your
  room — est. wait ~18 min", or "Wait ~40 min — do not come down yet" when
  demand is about to drop. A full house never says come down, and a free
  machine somebody is already queued for is never recommended to a walk-in.
- **Laundry buddies.** The queue is scanned for complementary needs
  (washer + dryer hand-offs) and dryer splits (half the cost each), with
  one-click matching that persists on both queue entries.
- **Fairness audit panel + timeline.** Assignments, average queue wait,
  no-show expiries, forgotten-load auto-releases, blocked queue-cuts and
  buddy matches are counted live, each metric explained in plain words with
  a one-line verdict — fairness you can audit, not just trust. Below the
  metrics, a fairness timeline tells the story oldest-first: who joined,
  who tried to cut and was blocked, who got assigned after waiting how
  long, and who is still waiting right now (with their live wait).
  Every audit event is hash-chained (each entry hashes the previous
  one), so editing or deleting a recorded event mid-chain breaks verification (truncating the newest entries would not be detected) —
  the panel shows the chain head and the dispute report carries the
  integrity line (tamper-evidence, honestly not a signature).
  One slot per person: duplicate queue entries are rejected, and holding
  a reservation, a running cycle or a done load awaiting pickup all
  block queueing/reserving/starting a second machine. A typed name that
  is not the owner also cannot finish, pick up or cancel for them
  (blank name = owner acting, single-device honour system) — relay
  pickup with booking-time opt-in is the only exception.
- **Fairness Debt Ledger.** FIFO is fair within one queue, but not across
  a week: the student whose machine broke after a 40-minute wait starts
  every new queue from zero. The ledger remembers each person's minutes
  waited, loads completed, no-shows and recent use over the last 7 days
  (recorded on assignment, cancel, pickup, no-show expiry and start).
  Debt = waited − 10 per completed load / no-show slot − debt spent on
  applied boosts (spending a boost at assignment consumes the debt that
  bought it, so one wait cannot buy priority twice). Debt ≥ 15 earns a
  bounded priority credit on the next join — max +15 min of virtual queue
  time — so a long-suffering student passes people who just arrived, but
  never someone already waiting longer than the credit, and never a
  reservation holder (reserve/start anti-cut guards are unchanged; direct
  Reserve past the queue is still a cut, credit or not). Every boost is
  explained in the public timeline ("Zoe waited 42 min this week —
  priority boosted +11 min, placed #2") and badged on the queue entry.
  Seed state ships Zoe with 42 min waited / debt 32 so the ledger is
  visible immediately; debt decays after 7 days and is never self-claimed.
- **Dispute replay export.** One click (Export .md / Copy report) builds a
  Markdown incident report for an RA: audit timeline with timestamps
  (most recent 100 events), fairness counters, the debt ledger with
  per-person reasons, blocked queue-cuts in that window plus the exact
  total counter, and the current queue/machines. Generated locally,
  nothing uploaded; it only contains names/rooms typed on this page and
  says so at the top, with the self-reported-status caveat.
- **Notifications.** Opt-in browser notifications when *your* machine is
  assigned, your load finishes, and again at 5/10 minutes if your clothes
  are still sitting there — only for the name typed on this device, never
  for a stranger's load (toasts still work without permission). Returning
  to the tab re-syncs timers immediately instead of showing stale status.
- **Wash → dry handoff.** "Picked up + dryer queue" on a finished washer
  puts its owner straight into the dryer queue, fairly at the back — no
  re-typing, no cutting, no stalling with a basket of wet clothes.
- **No account, no payment, no tracking.** Unlike incumbent laundry apps
  there is no prepaid balance to get stuck, no login/QR/Bluetooth step
  between you and a machine, and name/room never leave this browser.
- **▶ Play the 30-second story (judge mode).** A scripted, captioned demo
  in four acts, run through the real queue engine: 1) you join the fair
  queue, 2) Mallory's queue-cut is blocked and machines are assigned fairly
  by type, 3) Ava's wash finishes and she lands at the back of the dryer
  queue, 4) the fairness audit timeline shows the whole story recorded.
  Judges get it in half a minute, no narration needed — and your real data
  (and form inputs) are snapshotted and restored afterwards, controls
  locked until the restore lands, so the story never destroys anything.
  The story steps are unit-tested headless, so the demo cannot break.
- **Judge scenarios.** Three one-click room states — 🔴 Full house,
  🟢 Machine free, 🔧 Mostly broken — each landing on a different advice
  verdict (join the queue from your room / go now, W2 is free / wait, do
  not come down yet; reporting the last running machine broken flips it
  to do-not-come-down), so every branch is reachable in seconds through
  the same queue engine, no special cases. Loading one replaces the room
  state like Reset (heatmap start-history and the debt ledger are kept;
  Undo scenario restores the previous room), and the buttons lock
  while the 30-second story plays.
- Report broken (from any state, with who/what it displaced logged and
  the report shown as self-reported/unverified with its age) / mark
  repaired, activity log with timestamps, toasts,
  localStorage persistence (old saved state migrates automatically; a demo
  state over 3 hours old reseeds the room instead of greeting you with
  expired timers, while keeping the 7-day debt ledger, history and
  fairness counters), two-step reset so one misclick cannot wipe the room, keyboard
  focus styles (per-second ticking never rebuilds the DOM under your
  focus), reduced-motion support and a narrow-screen layout.

## Honest limitations
This is a single-device demo: state lives in `localStorage`, so two phones
don't share one queue yet, and machine status is self-reported on this
device — not sensor-verified. The UI says so plainly ("believe the machine")
instead of presenting stale status as live truth, which is the single most
common complaint about incumbent dorm-laundry apps. Identity is just a typed
name, so one-slot-per-person and the debt ledger are honour-system against
deliberate impersonation (two students with the same name also share a
ledger row) — the credit cap (+15 min) bounds what impersonation could
ever buy, and every boost is publicly logged with its reason. Notifications only fire
while this page is open in a browser that granted permission. Auto-release
frees the slot in this system only; it does not authorise moving anyone's
clothes — hall policy governs that (relay pickup is the one exception,
and only with the owner's booking-time opt-in; the photo is a placeholder
record, not a stored image). The heatmap covers 6 AM–9 PM and its
seeded prior is labelled as such in the UI. The queue engine, ETA simulation
and fairness rules are the product; a shared backend (or QR check-in per
machine feeding the same state machine) is the next step.

## Tests
```bash
node test_app.js   # 82 headless logic tests, no DOM, no dependencies
```

## Run it
Open `index.html` in any modern browser. No build step, no dependencies,
no network needed. State persists in `localStorage` (key `dormlaundry.v1`);
use "Reset demo data" (click twice to confirm) to restore the seed state,
or just press "▶ Play the 30-second story" at the top.

## Tech
Vanilla HTML/CSS/JavaScript, single page (`index.html` + `app.js`, ~1,690 lines, plus `test_app.js`).
Built during the Cosmo Hacks build window (Dec 19, 2026 – Jan 18, 2027).

## AI disclosure
Core JavaScript drafted with DeepSeek (deepseek-v4.1-flash via MegaSeek) over
multiple iterations, then hardened by the author — queue/ETA simulation, demand model, buddy matching,
pickup-state logic — then reviewed, patched (reserved-machine start flow,
done-machine ETA edge case, demo-story consistency) and tested by the author
(82 headless logic tests in `test_app.js` covering type-aware promotion,
FIFO order, either-need type balancing, reserved-machine start/release and
queue-cut guards, direct-reserve one-slot/no-cut rules, invalid state
transitions, expiry, auto-release, per-type ETA simulation, duplicate-entry
and second-slot blocking, buddy pairing/cleanup/re-matching, queue-position
explanations, room status, heatmap shape, fairness summary/verdict, XSS
escaping, corrupt-save sanitization, either-waiter ETA simulation,
notification targeting, matched-buddy display, cancel-by-name, wash→dry
handoff, broken-report logging, pickup-escalation marking, the full
four-act demo story, fairness-timeline classification, the
go/wait advice rules, fairness-debt calculation/decay, bounded priority
insertion (never past a longer waiter, never stealing a reservation),
ledger recording on assignment/pickup/cancel/no-show, dispute-report
completeness and empty states, corrupt-ledger sanitization, relay-pickup
opt-in carry-through, relay success/refusal guards and relay migration,
relay opt-in surviving reservation start, broken-report queue
restoration, corrupt-save dedupe, relay offer following the queue, and
prototype-pollution-proof ledger names found by a 100,000-operation
adversarial fuzz run, owner-action guards on pickup/finish/cancel,
ledger-preserving reseed after 3 hours, running/done one-slot rules,
debt-credit consumption, 100-event report honesty, scenario undo,
done-machine ETA, name normalisation, audit-log hash-chain tamper detection and ETA pessimistic bounds, plus a DOM smoke test of init/render/click flows).
Page structure, copy and design by the author with AI assistance.

## Adversarial fairness trial

One click in the fairness panel simulates 50 honest students vs 10 queue-cut bots, no-shows and a batch cancel through the real queue engine (deterministic seed, room data restored after). Measured: 35 bot attacks, 0 cuts succeeded, 0 of 122 honest actions blocked (0% false positives), 0 FIFO violations, queue drained 59 min after the attack wave. The test suite asserts these numbers.
