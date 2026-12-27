// Headless logic tests for DormLaundry Live. Run: node test_app.js
// No DOM, no dependencies — app.js exports its pure/state logic for Node.
const assert = require('assert');
const app = require('./app.js');
const MIN = 60000;
let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok -', name); }
function fresh(mutate) {
  const s = app.seed();
  s.offset = 0;
  if (mutate) mutate(s);
  app.setState(s);
  return app.getState();
}

t('seed has 8 machines, mixed states, stats', () => {
  const s = fresh();
  assert.strictEqual(s.machines.length, 8);
  assert.ok(s.machines.some(m => m.status === 'done'));
  assert.strictEqual(s.stats.assignments, 0);
});

t('migrate fills stats and defaults on old saved state', () => {
  const old = app.seed(); delete old.stats; delete old.history;
  const m = app.migrate(old);
  assert.strictEqual(m.stats.cutsBlocked, 0);
  assert.deepStrictEqual(m.history, {});
});

t('promote is type-aware: freed dryer skips washer waiter', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    const d = st.machines.find(m => m.id === 'D1');
    d.status = 'available';
  });
  app.promote();
  const d1 = s.machines.find(m => m.id === 'D1');
  assert.strictEqual(d1.status, 'reserved');
  assert.strictEqual(d1.user, 'Jo');           // first dryer-needer
  assert.ok(s.waitlist.some(w => w.name === 'Sam')); // washer waiter keeps place
  assert.strictEqual(s.stats.assignments, 1);
});

t('promote respects FIFO within a type', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.waitlist = [
      { name: 'First', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() - 5 * MIN },
      { name: 'Second', room: '2', cycle: 30, need: 'washer', joinedAt: Date.now() - 1 * MIN },
    ];
  });
  app.promote();
  assert.strictEqual(s.machines.find(m => m.id === 'W1').user, 'First');
  assert.strictEqual(s.stats.waits, 1);
  assert.ok(s.stats.totalWaitMin >= 4);
});

t('etaFor simulates people ahead', () => {
  fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; });
    const w = st.machines.find(m => m.id === 'W1');
    w.status = 'running'; w.endsAt = Date.now() + 10 * MIN;
    st.waitlist = [
      { name: 'A', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() },
      { name: 'B', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() },
    ];
  });
  assert.strictEqual(app.etaFor(0), 10);
  assert.strictEqual(app.etaFor(1), 40); // A takes W1 for 30 after it frees
});

t('etaFor returns null when no matching machine works', () => {
  fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; });
    st.waitlist = [{ name: 'A', room: '', cycle: 30, need: 'dryer', joinedAt: Date.now() }];
  });
  assert.strictEqual(app.etaFor(0), null);
});

t('tick: running -> done, reserved expiry, done auto-release + stats', () => {
  const s = fresh(st => {
    st.waitlist = [];
    const now = Date.now();
    Object.assign(st.machines.find(m => m.id === 'W1'),
      { status: 'running', endsAt: now - MIN, user: 'Ava' });
    Object.assign(st.machines.find(m => m.id === 'W3'),
      { status: 'reserved', endsAt: now - MIN, user: 'Leo' });
    Object.assign(st.machines.find(m => m.id === 'D3'),
      { status: 'done', doneAt: now - 16 * MIN, user: 'Zoe' });
    st.machines.filter(m => !['W1', 'W3', 'D3'].includes(m.id))
      .forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; });
  });
  app.tick();
  assert.strictEqual(s.machines.find(m => m.id === 'W1').status, 'done');
  assert.strictEqual(s.machines.find(m => m.id === 'W3').status, 'available');
  assert.strictEqual(s.machines.find(m => m.id === 'D3').status, 'available');
  assert.strictEqual(s.stats.expiries, 1);
  assert.strictEqual(s.stats.autoReleases, 1);
});

t('pickupState escalates at 5 and 10 minutes', () => {
  const s = fresh();
  const d3 = s.machines.find(m => m.id === 'D3'); // done 7 min ago in seed
  assert.strictEqual(app.pickupState(d3).level, 1);
  d3.doneAt = Date.now() - 11 * MIN;
  assert.strictEqual(app.pickupState(d3).level, 2);
  d3.doneAt = Date.now() - 1 * MIN;
  assert.strictEqual(app.pickupState(d3).level, 0);
});

t('duplicate queue entries are blocked (one slot per person)', () => {
  const s = fresh();
  assert.strictEqual(app.joinQueue('Sam', '999', 30, 'dryer'), 'duplicate');
  assert.strictEqual(app.joinQueue(' sam ', '999', 30, 'dryer'), 'duplicate');
  assert.strictEqual(s.waitlist.filter(w => w.name === 'Sam').length, 1);
  assert.ok(app.duplicateInQueue(s.waitlist, 'JO'));
  assert.ok(!app.duplicateInQueue(s.waitlist, 'New Person'));
});

t('buddyPairs finds washer+dryer and dryer splits', () => {
  const pairs = app.buddyPairs([
    { name: 'A', need: 'washer' }, { name: 'B', need: 'dryer' },
    { name: 'C', need: 'dryer' }, { name: 'D', need: 'dryer' },
    { name: 'E', need: 'either' },
  ]);
  assert.strictEqual(pairs.length, 2);
  assert.strictEqual(pairs[0][2], 'washer+dryer');
  assert.strictEqual(pairs[1][2], 'dryer split');
});

t('heatmap: evening peak beats weekday midday; best time is sane', () => {
  const g = app.seededDemand();
  assert.strictEqual(g.length, 7);
  assert.strictEqual(g[0].length, 16);
  assert.ok(g[0][20 - 6] > g[0][13 - 6]); // Mon 8pm > Mon 1pm
  fresh();
  const best = app.bestTimeToday(app.demandGrid());
  if (best) assert.ok(best.hour >= 6 && best.hour <= 21);
});

t('fairnessSummary formats averages and empty state', () => {
  const rows = Object.fromEntries(app.fairnessSummary(
    { assignments: 4, waits: 2, totalWaitMin: 30, cutsBlocked: 3 }));
  assert.strictEqual(rows['Assigned from queue'], '4');
  assert.strictEqual(rows['Avg queue wait'], '15 min');
  assert.strictEqual(rows['Queue-cuts blocked'], '3');
  const empty = Object.fromEntries(app.fairnessSummary({}));
  assert.strictEqual(empty['Avg queue wait'], '—');
});

t('esc neutralises HTML in names', () => {
  assert.strictEqual(app.esc('<img src=x onerror=1>'),
    '&lt;img src=x onerror=1&gt;');
  assert.strictEqual(app.esc('a"b\'c'), 'a&quot;b&#39;c');
});

t('act pickup frees machine and promotes next in queue', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { if (m.id !== 'D3') { m.status = 'broken'; m.endsAt = null; } });
  });
  app.act('pickup', 'D3', true);
  const d3 = s.machines.find(m => m.id === 'D3');
  assert.strictEqual(d3.status, 'reserved'); // Jo (dryer) promoted onto it
  assert.strictEqual(d3.user, 'Jo');
  assert.strictEqual(s.stats.pickups, 1);
});

t('either waiter takes the less-demanded type, washer waiter still served', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.machines.find(m => m.id === 'D1').status = 'available';
    st.waitlist = [
      { name: 'Priya', room: '315', cycle: 45, need: 'either', joinedAt: Date.now() - 3 * MIN },
      { name: 'Sam', room: '412', cycle: 30, need: 'washer', joinedAt: Date.now() - 1 * MIN },
    ];
  });
  app.promote();
  // Priya (either, ahead in line) takes the dryer nobody else needs;
  // Sam still gets the washer instead of watching it go to Priya.
  assert.strictEqual(s.machines.find(m => m.id === 'D1').user, 'Priya');
  assert.strictEqual(s.machines.find(m => m.id === 'W1').user, 'Sam');
  assert.strictEqual(s.waitlist.length, 0);
});

t('pickMachineFor either tie-breaks toward the type with more free machines', () => {
  const machines = [
    { id: 'W1', type: 'washer', status: 'available' },
    { id: 'D1', type: 'dryer', status: 'available' },
    { id: 'D2', type: 'dryer', status: 'available' },
  ];
  const either = { name: 'E', need: 'either' };
  assert.strictEqual(app.pickMachineFor(either, [either], machines).id, 'D1');
  assert.strictEqual(app.pickMachineFor({ name: 'W', need: 'washer' }, [], machines).id, 'W1');
  assert.strictEqual(app.pickMachineFor(either, [either],
    machines.map(m => ({ ...m, status: 'broken' }))), null);
});

t('reserved machine cannot be started by someone else', () => {
  const s = fresh(); // W3 reserved for Leo in the seed
  assert.strictEqual(app.act('start', 'W3', true, { name: 'Mallory', room: '666' }), false);
  const w3 = s.machines.find(m => m.id === 'W3');
  assert.strictEqual(w3.status, 'reserved');
  assert.strictEqual(w3.user, 'Leo');
  assert.strictEqual(s.stats.cutsBlocked, 1);
  // The owner (any casing) can start it.
  assert.strictEqual(app.act('start', 'W3', true, { name: ' leo ' }), true);
  assert.strictEqual(w3.status, 'running');
  assert.strictEqual(w3.user, 'Leo');
});

t('Start on an available machine cannot cut the queue', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.waitlist = [
      { name: 'Sam', room: '412', cycle: 30, need: 'washer', joinedAt: Date.now() - 2 * MIN },
    ];
  });
  assert.strictEqual(app.act('start', 'W1', true, { name: 'Mallory' }), false);
  const w1 = s.machines.find(m => m.id === 'W1');
  assert.strictEqual(w1.status, 'reserved'); // handed to Sam, not Mallory
  assert.strictEqual(w1.user, 'Sam');
  assert.strictEqual(s.stats.cutsBlocked, 1);
});

t('queue head starting an available machine leaves the waitlist', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.waitlist = [
      { name: 'Sam', room: '412', cycle: 30, need: 'washer', joinedAt: Date.now() - 2 * MIN, buddyWith: 'Jo' },
      { name: 'Jo', room: '208', cycle: 30, need: 'dryer', joinedAt: Date.now() - 1 * MIN, buddyWith: 'Sam' },
    ];
  });
  assert.strictEqual(app.act('start', 'W1', true, { name: 'Sam', room: '412' }), true);
  assert.strictEqual(s.machines.find(m => m.id === 'W1').status, 'running');
  assert.ok(!s.waitlist.some(w => w.name === 'Sam'));
  assert.strictEqual(s.waitlist.find(w => w.name === 'Jo').buddyWith, undefined);
});

t('cancel and promotion clear the partner buddy link (no ghost buddy)', () => {
  const s = fresh(st => {
    st.waitlist = [
      { name: 'Sam', room: '412', cycle: 30, need: 'washer', joinedAt: Date.now(), buddyWith: 'Jo' },
      { name: 'Jo', room: '208', cycle: 30, need: 'dryer', joinedAt: Date.now(), buddyWith: 'Sam' },
    ];
  });
  app.cancel(1); // Jo leaves
  assert.strictEqual(s.waitlist[0].buddyWith, undefined);

  const s2 = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'D1').status = 'available';
    st.waitlist = [
      { name: 'Sam', room: '412', cycle: 30, need: 'washer', joinedAt: Date.now(), buddyWith: 'Jo' },
      { name: 'Jo', room: '208', cycle: 30, need: 'dryer', joinedAt: Date.now(), buddyWith: 'Sam' },
    ];
  });
  app.promote(); // Jo gets D1 and leaves the queue
  assert.strictEqual(s2.machines.find(m => m.id === 'D1').user, 'Jo');
  assert.strictEqual(s2.waitlist.find(w => w.name === 'Sam').buddyWith, undefined);
});

t('re-matching a buddy clears the previous partner', () => {
  const s = fresh(st => {
    st.waitlist = [
      { name: 'A', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() },
      { name: 'B', room: '', cycle: 30, need: 'dryer', joinedAt: Date.now() },
      { name: 'C', room: '', cycle: 30, need: 'dryer', joinedAt: Date.now() },
    ];
  });
  assert.ok(app.matchBuddies('A', 'B'));
  assert.ok(app.matchBuddies('A', 'C'));
  const by = n => s.waitlist.find(w => w.name === n);
  assert.strictEqual(by('A').buddyWith, 'C');
  assert.strictEqual(by('C').buddyWith, 'A');
  assert.strictEqual(by('B').buddyWith, undefined);
  assert.strictEqual(s.stats.buddyMatches, 2);
  assert.ok(!app.matchBuddies('A', 'Nobody'));
});

t('holding a reservation blocks queueing for a second machine', () => {
  const s = fresh(); // Leo holds the W3 reservation in the seed
  assert.strictEqual(app.joinQueue('Leo', '110', 30, 'dryer'), 'duplicate');
  assert.strictEqual(app.joinQueue(' leo ', '110', 30, 'either'), 'duplicate');
  assert.ok(!s.waitlist.some(w => w.name.toLowerCase() === 'leo'));
});

t('queueWhy explains position by machine type, not just overall', () => {
  const wl = [
    { name: 'Sam', need: 'washer' }, { name: 'Jo', need: 'dryer' },
    { name: 'Priya', need: 'either' }, { name: 'You', need: 'washer' },
  ];
  assert.strictEqual(app.queueWhy(wl, 0), 'Next in line for a washer');
  assert.strictEqual(app.queueWhy(wl, 1), 'Next in line for a dryer');
  // You are #4 overall but only Sam + Priya compete for washers.
  assert.ok(app.queueWhy(wl, 3).startsWith('3rd for a washer'));
  assert.ok(app.queueWhy(wl, 2).startsWith('3rd for either machine'));
  assert.strictEqual(app.ord(11), '11th'); assert.strictEqual(app.ord(21), '21st');
  assert.strictEqual(app.ord(23), '23rd');
});

t('etaText and roomStatus read like a product, not a debug print', () => {
  assert.strictEqual(app.etaText(null), 'no matching machine working');
  assert.strictEqual(app.etaText(0), '⏳ est. wait: any moment');
  assert.strictEqual(app.etaText(12), '⏳ est. wait ~12 min');
  const s = fresh();
  assert.ok(app.roomStatus(s).startsWith('🔴 Full house'));
  assert.ok(app.roomStatus(s).includes('3 waiting'));
  assert.strictEqual(app.nextFreeMin(s.machines), 2); // D1 finishes in 2
  s.machines[0].status = 'available';
  assert.strictEqual(app.nextFreeMin(s.machines), 0);
  assert.ok(app.roomStatus(s).includes('1 machine free now'));
  s.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; });
  assert.strictEqual(app.nextFreeMin(s.machines), null);
  assert.ok(app.roomStatus(s).includes('No working machines'));
});

t('reserveMachine: one slot, no cutting, either takes less-demanded type', () => {
  const s = fresh(); // seed: nothing available, Leo holds W3
  assert.strictEqual(app.reserveMachine('New', '1', 30, 'washer'), 'none');
  assert.strictEqual(app.reserveMachine('Leo', '110', 30, 'dryer'), 'duplicate'); // already reserved
  assert.strictEqual(app.reserveMachine('Sam', '412', 30, 'dryer'), 'duplicate'); // already queued
  // Free a washer while Sam queues for one: a walk-in reserve is a cut,
  // and the machine is handed to Sam instead.
  s.machines.find(m => m.id === 'W1').status = 'available';
  assert.strictEqual(app.reserveMachine('Mallory', '666', 30, 'washer'), 'cut');
  assert.strictEqual(s.machines.find(m => m.id === 'W1').user, 'Sam');
  assert.strictEqual(s.stats.cutsBlocked, 1);
  // With the queue cleared, an either-need reserve holds one machine —
  // and a second reserve by the same person is refused.
  const s2 = fresh(st => {
    st.waitlist = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.machines.find(m => m.id === 'D1').status = 'available';
  });
  const got = app.reserveMachine('Alex', '9', 45, 'either');
  assert.ok(['W1', 'D1'].includes(got));
  assert.strictEqual(app.reserveMachine('Alex', '9', 45, 'either'), 'duplicate'); // no second machine
  assert.strictEqual(s2.machines.filter(m => m.user === 'Alex').length, 1);
});

t('act refuses invalid state transitions (no freeing a running machine)', () => {
  const s = fresh();
  assert.strictEqual(app.act('pickup', 'W1', true), false);  // W1 running
  assert.strictEqual(s.machines.find(m => m.id === 'W1').status, 'running');
  assert.strictEqual(app.act('release', 'W1', true), false);
  assert.strictEqual(app.act('repair', 'W1', true), false);  // not broken
  assert.strictEqual(app.act('finish', 'D3', true), false);  // already done
  assert.strictEqual(app.act('start', 'D3', true, { name: 'Zoe' }), false); // done, not startable
  assert.strictEqual(app.act('bogus', 'W1', true), false);
  assert.strictEqual(app.act('start', 'ZZ', true, { name: 'A' }), false);
});

t('releasing someone else reservation is blocked and counted', () => {
  const s = fresh(); // W3 reserved for Leo
  assert.strictEqual(app.act('release', 'W3', true, { name: 'Mallory' }), false);
  assert.strictEqual(s.machines.find(m => m.id === 'W3').user, 'Leo');
  assert.strictEqual(s.stats.cutsBlocked, 1);
  assert.strictEqual(app.act('release', 'W3', true, { name: 'leo' }), true);
  // Released washer goes straight to Sam, head of the washer queue.
  assert.strictEqual(s.machines.find(m => m.id === 'W3').user, 'Sam');
});

t('break mid-cycle clears the owner and logs collect-your-clothes', () => {
  const s = fresh();
  assert.strictEqual(app.act('break', 'W1', true), true); // Ava running
  const w1 = s.machines.find(m => m.id === 'W1');
  assert.strictEqual(w1.status, 'broken');
  assert.strictEqual(w1.user, '');
  assert.ok(s.log.some(l => l.msg.includes('mid-cycle')));
  // Round-2: the displaced running owner is restored to the front of
  // the washer queue (she was already assigned), ahead of Sam.
  assert.strictEqual(s.waitlist[0].name, 'Ava');
  assert.strictEqual(app.act('repair', 'W1', true), true);
  assert.strictEqual(w1.user, 'Ava'); // repaired washer goes back to Ava
});

t('starting a free machine requires a name; joinQueue reports instant assignment', () => {
  const s = fresh(st => {
    st.waitlist = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    st.machines.find(m => m.id === 'W1').status = 'available';
  });
  assert.strictEqual(app.act('start', 'W1', true, { name: '  ' }), false);
  assert.strictEqual(s.machines.find(m => m.id === 'W1').status, 'available');
  assert.strictEqual(app.joinQueue('Alex', '9', 30, 'washer'), 'W1'); // promoted instantly
  assert.strictEqual(s.machines.find(m => m.id === 'W1').user, 'Alex');
  assert.strictEqual(app.joinQueue('Bea', '8', 30, 'washer'), false); // queued, no machine
  assert.ok(s.waitlist.some(w => w.name === 'Bea'));
});

t('etaFor treats a reserved machine as occupied for a cycle, not free at expiry', () => {
  fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    const w = st.machines.find(m => m.id === 'W1');
    w.status = 'reserved'; w.user = 'Leo'; w.cycle = 45; w.endsAt = Date.now() + 6 * MIN;
    st.waitlist = [{ name: 'A', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() }];
  });
  assert.strictEqual(app.etaFor(0), 45); // not 6: Leo will start his cycle
});

t('fairnessVerdict explains empty and active audit panels', () => {
  assert.ok(app.fairnessVerdict({}).includes('Nothing counted yet'));
  const v = app.fairnessVerdict({ assignments: 2, cutsBlocked: 1, pickups: 1 });
  assert.ok(v.includes('2 assignments')); assert.ok(v.includes('1 queue-cut refused'));
  const rows = app.fairnessSummary({});
  assert.ok(rows.every(r => r.length === 3 && r[2].length > 0)); // every metric explained
});



t('migrate sanitizes corrupt saves instead of wedging the room', () => {
  const bad = {
    offset: 'x', loads: -3, history: { '0-20': 2, 'junk': 9, '1-9': 'x' },
    log: [{ t: 1, msg: 'ok' }, { nope: true }, 'junk'],
    stats: { assignments: 'many', cutsBlocked: -1 },
    waitlist: [{ name: '  Sam  ', need: 'bogus', cycle: 9999 }, { name: '' }, null],
    machines: [
      { id: 'W1', type: 'washer', status: 'running', endsAt: null, user: 'Ghost' },
      { id: 'W2', type: 'washer', status: 'teleporting', user: 'Ghost' },
      { id: 'D1', type: 'dryer', status: 'done', doneAt: null, user: 'Zoe' },
      { id: 'D2', type: 'dryer', status: 'available', user: 'Ghost', endsAt: 123 },
      null,
    ],
  };
  const m = app.migrate(JSON.parse(JSON.stringify(bad)));
  assert.strictEqual(m.offset, 0); assert.strictEqual(m.loads, 0);
  assert.deepStrictEqual(m.history, { '0-20': 2 });
  assert.strictEqual(m.log.length, 1);
  assert.strictEqual(m.stats.assignments, 0); assert.strictEqual(m.stats.cutsBlocked, 0);
  assert.strictEqual(m.waitlist.length, 1);
  assert.strictEqual(m.waitlist[0].name, 'Sam');
  assert.strictEqual(m.waitlist[0].need, 'either');
  assert.strictEqual(m.waitlist[0].cycle, 120);
  const by = id => m.machines.find(x => x.id === id);
  assert.strictEqual(by('W1').status, 'available'); // running w/o end time freed
  assert.strictEqual(by('W1').user, '');
  assert.strictEqual(by('W2').status, 'available'); // unknown status
  assert.strictEqual(by('D1').status, 'done'); assert.ok(by('D1').doneAt > 0);
  assert.strictEqual(by('D2').user, ''); assert.strictEqual(by('D2').endsAt, null);
  assert.ok(app.migrate(null).machines.length === 8);
  assert.ok(app.migrate({ machines: [] }).machines.length === 8);
});

t('etaFor: either waiter ahead takes less-demanded type, not earliest', () => {
  fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    const w = st.machines.find(m => m.id === 'W1');
    w.status = 'running'; w.endsAt = Date.now() + 10 * MIN;   // washer frees first
    const d = st.machines.find(m => m.id === 'D1');
    d.status = 'running'; d.endsAt = Date.now() + 20 * MIN;
    st.waitlist = [
      { name: 'Priya', room: '', cycle: 30, need: 'either', joinedAt: Date.now() },
      { name: 'Sam', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() },
    ];
  });
  // Priya (either) must be simulated onto the dryer Sam does not need,
  // so Sam's ETA is the washer's 10 min, not 10+30.
  assert.strictEqual(app.etaFor(1), 10);
  assert.strictEqual(app.etaFor(0), 10);
});

t('nextFreeMin: reserved machine frees after a cycle, not at expiry', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; });
    const w = st.machines.find(m => m.id === 'W3');
    w.status = 'reserved'; w.user = 'Leo'; w.cycle = 45; w.endsAt = Date.now() + 6 * MIN;
  });
  assert.strictEqual(app.nextFreeMin(s.machines), 45);
});

t('notifyFor only alerts the person named on this device', () => {
  assert.ok(app.notifyFor('Alex', 'alex'));
  assert.ok(app.notifyFor(' Alex ', 'Alex'));
  assert.ok(!app.notifyFor('Alex', 'Zoe'));
  assert.ok(!app.notifyFor('', 'Zoe'));
  assert.ok(!app.notifyFor('Alex', ''));
});

t('displayPairs keeps matched pair visible over greedy pairing', () => {
  const wl = [
    { name: 'A', need: 'washer', buddyWith: 'C' },
    { name: 'B', need: 'dryer' },
    { name: 'C', need: 'dryer', buddyWith: 'A' },
    { name: 'D', need: 'dryer' },
  ];
  const pairs = app.displayPairs(wl);
  assert.strictEqual(pairs[0][0].name, 'A');
  assert.strictEqual(pairs[0][1].name, 'C'); // matched, not greedy A+B
  const names = pairs.flatMap(([a, b]) => [a.name, b.name]);
  assert.strictEqual(new Set(names).size, names.length); // nobody twice
});

t('cancelByName removes the named person, not a row index', () => {
  const s = fresh();
  assert.ok(app.cancelByName(' jo '));
  assert.ok(!s.waitlist.some(w => w.name === 'Jo'));
  assert.ok(s.waitlist.some(w => w.name === 'Sam'));
  assert.strictEqual(app.cancelByName('Nobody'), false);
});

t('join/reserve validate at the logic layer', () => {
  const s = fresh(st => { st.waitlist = []; });
  assert.strictEqual(app.joinQueue('   ', '1', 30, 'washer'), 'invalid');
  assert.strictEqual(app.reserveMachine('', '1', 30, 'washer'), 'invalid');
  assert.strictEqual(s.waitlist.length, 0);
  app.joinQueue('  LongNamePerson  ', '123456789012345', 9999, 'bogus');
  const w = s.waitlist.find(x => x.name === 'LongNamePerson');
  assert.ok(w); assert.strictEqual(w.need, 'either'); assert.strictEqual(w.cycle, 120);
  assert.ok(w.room.length <= 12);
});

t('pickupDryer hands washer owner into the dryer queue fairly', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; });
    const w = st.machines.find(m => m.id === 'W1');
    w.status = 'done'; w.doneAt = Date.now() - 2 * MIN; w.user = 'Ava'; w.room = '203';
    const d = st.machines.find(m => m.id === 'D1');
    d.status = 'running'; d.endsAt = Date.now() + 20 * MIN; d.user = 'Mia';
    st.waitlist = [{ name: 'Jo', room: '208', cycle: 30, need: 'dryer', joinedAt: Date.now() - MIN }];
  });
  assert.ok(app.act('pickupDryer', 'W1', true));
  // Ava queues for a dryer BEHIND Jo — the handoff never cuts.
  assert.deepStrictEqual(s.waitlist.map(w => w.name), ['Jo', 'Ava']);
  assert.strictEqual(s.waitlist[1].need, 'dryer');
  assert.strictEqual(s.stats.pickups, 1);
});

t('break from reserved/done states logs who lost what; repair clears report', () => {
  const s = fresh(); // W3 reserved for Leo, D3 done with Zoe's clothes
  assert.ok(app.act('break', 'W3', true, { name: 'Alex' }));
  const w3 = s.machines.find(m => m.id === 'W3');
  assert.strictEqual(w3.status, 'broken'); assert.ok(w3.brokenAt > 0);
  assert.ok(s.log.some(l => l.msg.includes("Leo's reservation is gone")));
  assert.ok(s.log.some(l => l.msg.includes('unverified')));
  assert.ok(app.act('break', 'D3', true));
  assert.ok(s.log.some(l => l.msg.includes("Zoe's clothes inside")));
  assert.ok(app.act('repair', 'W3', true));
  assert.strictEqual(w3.brokenAt, null);
});

t('tick pickup escalation marks reminded level once per threshold', () => {
  const s = fresh(st => {
    st.waitlist = [];
    st.machines.forEach(m => { if (m.id !== 'D3') { m.status = 'broken'; m.endsAt = null; m.doneAt = null; } });
    const d3 = st.machines.find(m => m.id === 'D3');
    d3.status = 'done'; d3.doneAt = Date.now() - 6 * MIN; d3.user = 'Zoe'; d3.remindedLevel = 0;
  });
  app.tick();
  assert.strictEqual(s.machines.find(m => m.id === 'D3').remindedLevel, 1);
  s.machines.find(m => m.id === 'D3').doneAt = Date.now() - 11 * MIN;
  app.tick();
  assert.strictEqual(s.machines.find(m => m.id === 'D3').remindedLevel, 2);
  assert.strictEqual(s.machines.find(m => m.id === 'D3').status, 'done'); // not yet released
});


t('30-second story runs all four acts headless without breaking', () => {
  fresh();
  const steps = app.storySteps();
  const ids = steps.map(s => s.id);
  // Act 1 queue, Act 2 fair assignment (+ cut blocked), Act 3 wash->dry
  // tail, Act 4 audit — all present, captions explain each act.
  for (const id of ['queue', 'cut-blocked', 'assign-dryer', 'wash-to-dry', 'audit'])
    assert.ok(ids.includes(id), 'missing story step ' + id);
  const totalMs = steps.reduce((a, s) => a + s.ms, 0) + 5000; // + restore
  assert.ok(totalMs >= 25000 && totalMs <= 31000, 'story is ~30s, got ' + totalMs);
  const captions = [];
  for (const s of steps) { s.run(); captions.push(s.caption()); }
  assert.ok(captions.join(' ').includes('Act 4'));
  const s = app.getState();
  assert.strictEqual(s.stats.cutsBlocked, 1);          // Mallory blocked
  assert.strictEqual(s.stats.assignments, 3);          // Jo, Sam, Priya in order
  assert.strictEqual(s.stats.pickups, 2);              // Zoe, Ava
  assert.strictEqual(s.stats.expiries, 1);             // Leo no-show
  assert.strictEqual(s.machines.find(m => m.id === 'D3').user, 'Jo');
  assert.strictEqual(s.machines.find(m => m.id === 'W1').user, 'Sam');
  assert.strictEqual(s.machines.find(m => m.id === 'W3').user, 'Priya');
  // Ava's wash finished -> back of the dryer queue; You are next washer.
  assert.deepStrictEqual(s.waitlist.map(w => w.name + ':' + w.need),
    ['You:washer', 'Ava:dryer']);
  const tl = app.fairnessTimeline(s.log, s.waitlist, Date.now() + s.offset);
  assert.ok(tl.some(e => e.kind === 'blocked' && e.text.includes('Mallory')));
  assert.ok(tl.some(e => e.kind === 'assigned' && e.text.includes('Jo') && e.waitMin >= 5));
  assert.ok(tl.some(e => e.kind === 'waiting' && e.text.includes('Ava')));
});

t('fairnessTimeline classifies events, parses waits, lists still-waiting', () => {
  const nowMs = Date.now();
  const log = [
    { t: nowMs - 20 * MIN, msg: 'Sam joined the waitlist (washer)' },
    { t: nowMs - 15 * MIN, msg: 'Mallory tried to start W3, reserved for Leo — blocked' },
    { t: nowMs - 8 * MIN, msg: 'Jo auto-assigned to D3 (queue #2, waited 7 min)' },
    { t: nowMs - 5 * MIN, msg: 'W3 reservation expired (Leo) — back to the queue' },
    { t: nowMs - 2 * MIN, msg: 'D3 clothes unclaimed for 15 min — moved to the lost & found shelf, machine freed' },
  ];
  const waitlist = [
    { name: 'Sam', need: 'washer', joinedAt: nowMs - 20 * MIN },
    { name: 'Ava', need: 'dryer', joinedAt: nowMs - 4 * MIN },
  ];
  const tl = app.fairnessTimeline(log, waitlist, nowMs);
  assert.deepStrictEqual(tl.slice(0, 5).map(e => e.kind),
    ['joined', 'blocked', 'assigned', 'expired', 'auto-release']);
  assert.strictEqual(tl[2].waitMin, 7);
  assert.strictEqual(tl[5].kind, 'waiting');
  assert.ok(tl[5].text.includes('Sam has waited 20 min'));
  assert.ok(tl[6].text.includes('Ava has waited 4 min'));
  assert.ok(tl[6].text.includes('#2'));
  // Long logs are capped to the last 12 events, waiting entries still shown.
  const long = Array.from({ length: 30 }, (_, i) =>
    ({ t: nowMs - (30 - i) * MIN, msg: 'P' + i + ' joined the waitlist (washer)' }));
  assert.strictEqual(app.fairnessTimeline(long, [], nowMs).length, 12);
  assert.deepStrictEqual(app.fairnessTimeline([], [], nowMs), []);
});

t('laundryAdvice: free machine says go now, claimed/full never does', () => {
  const mon8pm = new Date(2026, 11, 21, 20, 20).getTime(); // Monday 20:20
  const demand = Array.from({ length: 7 }, () => Array(16).fill(90));
  demand[0][21 - 6] = 60; // demand drops 30 points at 21:00, i.e. in 40 min
  const full = [
    { id: 'W1', type: 'washer', status: 'running' },
    { id: 'D1', type: 'dryer', status: 'running' },
  ];
  // Full house + long ETA -> explicit wait, never "go now".
  const wait = app.laundryAdvice({ machines: full, waitlist: [{ name: 'A', need: 'washer' }],
    demand, nowMs: mon8pm, etaNewJoiner: () => 45 });
  assert.strictEqual(wait.action, 'wait');
  assert.strictEqual(wait.waitMin, 40);
  assert.ok(wait.headline.includes('Wait ~40 min'));
  assert.ok(wait.headline.includes('do not come down'));
  // Full house + short ETA -> join from your room, still not come down.
  const join = app.laundryAdvice({ machines: full, waitlist: [],
    demand, nowMs: mon8pm, etaNewJoiner: () => 12 });
  assert.strictEqual(join.action, 'join-queue');
  assert.ok(join.headline.includes('stay in your room'));
  // Free and unclaimed -> go now, naming the machine.
  const go = app.laundryAdvice({
    machines: [{ id: 'W2', type: 'washer', status: 'available' }, ...full],
    waitlist: [], demand, nowMs: mon8pm, etaNewJoiner: () => 0 });
  assert.strictEqual(go.action, 'go-now');
  assert.ok(go.headline.includes('W2'));
  // Free but someone is queued for that type -> recommending go would be
  // cutting, so it must not say go-now.
  const claimed = app.laundryAdvice({
    machines: [{ id: 'W2', type: 'washer', status: 'available' }, ...full],
    waitlist: [{ name: 'Sam', need: 'washer' }],
    demand, nowMs: mon8pm, etaNewJoiner: () => 30 });
  assert.notStrictEqual(claimed.action, 'go-now');
});

t('laundryAdvice: all broken says avoid; late night uses queue only', () => {
  const broken = [{ id: 'W1', type: 'washer', status: 'broken' }];
  const avoid = app.laundryAdvice({ machines: broken, waitlist: [],
    demand: app.seededDemand(), nowMs: Date.now(), etaNewJoiner: () => null });
  assert.strictEqual(avoid.action, 'avoid');
  assert.ok(avoid.headline.includes('no working machines'));
  const lateNight = new Date(2026, 11, 21, 23, 30).getTime();
  const wait = app.laundryAdvice({
    machines: [{ id: 'W1', type: 'washer', status: 'running' }],
    waitlist: [{ name: 'A', need: 'washer' }, { name: 'B', need: 'washer' }],
    demand: app.seededDemand(), nowMs: lateNight, etaNewJoiner: () => 47 });
  assert.strictEqual(wait.action, 'wait');
  assert.strictEqual(wait.waitMin, 50); // ETA rounded up to nearest 10
  assert.ok(wait.detail.includes('Outside the 6 AM'));
});

t('judge scenarios land on distinct advice branches', () => {
  const adviceFor = s => {
    app.setState(s);
    const st = app.getState();
    const hypo = [...st.waitlist,
      { name: '__you__', room: '', cycle: 30, need: 'either', joinedAt: Date.now() }];
    return app.laundryAdvice({ machines: st.machines, waitlist: st.waitlist,
      demand: app.demandGrid(), nowMs: Date.now(),
      etaNewJoiner: () => app.etaFor(hypo.length - 1, hypo) });
  };
  assert.deepStrictEqual(app.SCENARIOS.map(s => s.id),
    ['full-house', 'free-machine', 'many-broken']);
  // Full house: nobody free, short ETA -> join from your room.
  const full = adviceFor(app.scenarioState('full-house'));
  assert.strictEqual(full.action, 'join-queue');
  assert.ok(full.headline.includes('stay in your room'));
  // Machine free: W2 free and unclaimed (Jo needs a dryer) -> go now.
  const free = adviceFor(app.scenarioState('free-machine'));
  assert.strictEqual(free.action, 'go-now');
  assert.ok(free.headline.includes('W2'));
  // Mostly broken: one washer left, long queue -> wait, never go now.
  const brokenState = app.scenarioState('many-broken');
  assert.strictEqual(brokenState.machines.filter(m => m.status === 'broken').length, 7);
  const broken = adviceFor(brokenState);
  assert.strictEqual(broken.action, 'wait');
  assert.ok(broken.headline.includes('do not come down'));
  // Reporting the last running machine broken flips wait -> avoid,
  // so all four advice branches are reachable from the buttons.
  app.setState(app.scenarioState('many-broken'));
  assert.ok(app.act('break', 'W1', true));
  const s = app.getState();
  assert.strictEqual(app.laundryAdvice({ machines: s.machines,
    waitlist: s.waitlist, demand: app.demandGrid(), nowMs: Date.now(),
    etaNewJoiner: () => null }).action, 'avoid');
});

t('scenarios keep queue logic intact (no special cases)', () => {
  // Free-machine: a walk-in can reserve W2 without cutting Jo (dryer),
  // and one-slot-per-person still applies afterwards.
  app.setState(app.scenarioState('free-machine'));
  assert.strictEqual(app.reserveMachine('Alex', '9', 30, 'either'), 'W2');
  assert.strictEqual(app.reserveMachine('Alex', '9', 30, 'either'), 'duplicate');
  assert.ok(app.getState().waitlist.some(w => w.name === 'Jo'));
  // Full-house: joining queues behind Sam/Jo/Priya, duplicates refused.
  app.setState(app.scenarioState('full-house'));
  assert.strictEqual(app.joinQueue('You', '4B-12', 30, 'washer'), false);
  assert.strictEqual(app.getState().waitlist.length, 4);
  assert.strictEqual(app.joinQueue('Sam', '1', 30, 'washer'), 'duplicate');
  // Mostly-broken: ETA simulation still runs off the one working washer.
  app.setState(app.scenarioState('many-broken'));
  assert.ok(app.etaFor(0) >= 50);
  assert.strictEqual(app.nextFreeMin(app.getState().machines), 50);
});

t('applyScenario switches state, keeps heatmap history, rejects unknown', () => {
  const s = fresh(st => { st.history = { '0-20': 3 }; st.loads = 7; });
  assert.ok(app.applyScenario('free-machine'));
  const after = app.getState();
  assert.deepStrictEqual(after.history, { '0-20': 3 }); // history kept
  assert.strictEqual(after.loads, 7);
  assert.strictEqual(after.machines.find(m => m.id === 'W2').status, 'available');
  assert.ok(app.applyScenario('many-broken'));
  assert.strictEqual(app.getState().machines.filter(m => m.status === 'broken').length, 7);
  assert.strictEqual(app.applyScenario('nope'), false);
  assert.strictEqual(app.scenarioState('nope'), null);
  // Switching back to full-house restores the seed queue.
  assert.ok(app.applyScenario('full-house'));
  assert.deepStrictEqual(app.getState().waitlist.map(w => w.name),
    ['Sam', 'Jo', 'Priya']);
});


t('adversarial trial: 50 students vs 10 bots, fairness holds', () => {
  const before = JSON.stringify(app.getState().waitlist);
  const R = app.runFairnessTrial();
  assert.strictEqual(R.students, 50);
  assert.strictEqual(R.bots, 10);
  assert.ok(R.botAttempts >= 30, 'bots actually attacked: ' + R.botAttempts);
  assert.strictEqual(R.botCutSuccess, 0);
  assert.strictEqual(R.botBlocked, R.botAttempts);
  assert.strictEqual(R.honestBlocked, 0); // zero false positives
  assert.strictEqual(R.falsePositiveRate, 0);
  assert.strictEqual(R.fifoViolations, 0);
  assert.ok(R.noShows >= 4 && R.batchCancelled >= 5);
  assert.ok(R.served >= 35);
  assert.strictEqual(R.finalWaitlist, 0); // queue drained on its own
  assert.ok(R.recoveredAtMin !== null && R.recoveredAtMin < 120);
  assert.ok(R.events.length > 100); // full audit trail captured
  assert.strictEqual(JSON.stringify(app.getState().waitlist), before); // restored
});

t('adversarial trial is deterministic and report renders', () => {
  const a = app.runFairnessTrial(), b = app.runFairnessTrial();
  assert.strictEqual(a.botAttempts, b.botAttempts);
  assert.strictEqual(a.served, b.served);
  assert.strictEqual(a.avgWaitMin, b.avgWaitMin);
  const html = app.trialReportHTML(a);
  assert.ok(html.includes('Adversarial trial'));
  assert.ok(html.includes('Cuts that succeeded'));
  assert.ok(html.includes('false positives'));
});


t('fairness debt ledger: seed rows, debt formula, reasons, order', () => {
  const s = fresh();
  const rows = app.fairnessLedger(s, Date.now());
  const zoe = rows[0];
  assert.strictEqual(zoe.name, 'Zoe');            // highest debt first
  assert.strictEqual(zoe.waitedMin, 42);
  assert.strictEqual(zoe.completed, 1);
  assert.strictEqual(zoe.debt, 32);               // 42 - 10*1
  assert.strictEqual(zoe.creditMin, 15);          // min(15, floor(32/2))
  assert.ok(zoe.reason.includes('Zoe waited 42 min this week'));
  assert.ok(zoe.reason.includes('priority boosted +15 min'));
  const sam = rows.find(r => r.name === 'Sam');
  assert.strictEqual(sam.waitedMin, 21);          // 18 past + 3 live queue wait
  assert.strictEqual(sam.debt, 11);
  assert.strictEqual(sam.creditMin, 0);           // below the 15 threshold
  assert.strictEqual(sam.queued, true);
  assert.ok(rows.find(r => r.name === 'Priya').recentUses === 0);
});

t('fairness debt decays after 7 days and never goes negative', () => {
  const nowMs = Date.now();
  const s = fresh(st => {
    st.waitlist = [];
    st.ledger = {
      old: { name: 'Old', waits: [{ t: nowMs - 8 * 24 * 60 * MIN, min: 90 }],
        completions: [], noShows: [], uses: [], lastUsedAt: null },
      busy: { name: 'Busy', waits: [{ t: nowMs - MIN, min: 5 }],
        completions: [nowMs - MIN, nowMs - MIN, nowMs - MIN],
        noShows: [nowMs - MIN], uses: [nowMs - MIN], lastUsedAt: nowMs - MIN },
    };
  });
  const rows = app.fairnessLedger(s, nowMs);
  assert.strictEqual(rows.find(r => r.name === 'Old').debt, 0);  // last week is gone
  const busy = rows.find(r => r.name === 'Busy');
  assert.strictEqual(busy.debt, 0);               // floored, not negative
  assert.strictEqual(busy.completed, 3);
  assert.strictEqual(busy.noShows, 1);
  assert.strictEqual(busy.recentUses, 1);
  assert.strictEqual(app.priorityCredit('Busy', s, nowMs), 0);
});

t('long waiter gets bounded priority on join, publicly explained', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    const t0 = Date.now();
    st.waitlist = [
      { name: 'LongWait', room: '1', cycle: 30, need: 'washer', joinedAt: t0 - 20 * MIN },
      { name: 'Recent', room: '2', cycle: 30, need: 'washer', joinedAt: t0 - 5 * MIN },
      { name: 'JustCame', room: '3', cycle: 30, need: 'washer', joinedAt: t0 - 1 * MIN },
    ];
    st.ledger = { zoe: { name: 'Zoe', waits: [{ t: t0 - 24 * 60 * MIN, min: 42 }],
      completions: [t0 - 23 * 60 * MIN], noShows: [], uses: [], lastUsedAt: null } };
    st.log = [];
  });
  assert.strictEqual(app.joinQueue('Zoe', '402', 30, 'washer'), false);
  // +15 min virtual arrival: passes Recent/JustCame, never LongWait (20 min).
  assert.deepStrictEqual(s.waitlist.map(w => w.name),
    ['LongWait', 'Zoe', 'Recent', 'JustCame']);
  assert.strictEqual(s.waitlist[1].boostMin, 15);
  assert.ok(app.queueWhy(s.waitlist, 1).includes('fairness-debt credit'));
  const boost = s.log.find(l => /priority boosted/.test(l.msg));
  assert.ok(boost && boost.msg.includes('Zoe waited 42 min this week'));
  assert.ok(boost.msg.includes('placed #2'));
  const tl = app.fairnessTimeline(s.log, s.waitlist, Date.now());
  assert.strictEqual(tl.find(e => /priority boosted/.test(e.text)).kind, 'debt');
  // One slot per person still applies to boosted students.
  assert.strictEqual(app.joinQueue('Zoe', '402', 30, 'dryer'), 'duplicate');
});

t('debt boost is capped and below-threshold debt does not jump', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    const t0 = Date.now();
    st.waitlist = [{ name: 'Ahead', room: '1', cycle: 30, need: 'washer', joinedAt: t0 - 16 * MIN }];
    st.ledger = {
      huge: { name: 'Huge', waits: [{ t: t0 - MIN, min: 500 }], completions: [], noShows: [], uses: [], lastUsedAt: null },
      small: { name: 'Small', waits: [{ t: t0 - MIN, min: 14 }], completions: [], noShows: [], uses: [], lastUsedAt: null },
    };
    st.log = [];
  });
  assert.strictEqual(app.priorityCredit('Huge'), 15);   // cap, not 250
  app.joinQueue('Huge', '9', 30, 'washer');
  assert.deepStrictEqual(s.waitlist.map(w => w.name), ['Ahead', 'Huge']); // 16 > 15
  app.joinQueue('Small', '8', 30, 'washer');            // debt 14 < threshold
  assert.deepStrictEqual(s.waitlist.map(w => w.name), ['Ahead', 'Huge', 'Small']);
  assert.ok(!s.waitlist[2].boostMin);
});

t('debt boost never steals a reservation or cuts a claimed machine', () => {
  const s = fresh(); // W3 reserved for Leo, Sam/Jo/Priya queued, Zoe debt 32
  assert.strictEqual(app.act('start', 'W3', true, { name: 'Zoe', room: '402' }), false);
  assert.strictEqual(s.stats.cutsBlocked, 1);
  assert.strictEqual(s.machines.find(m => m.id === 'W3').user, 'Leo');
  // Direct reserve past the queue is still refused, credit or not.
  // (Round-2 one-slot: Zoe still owns done D3, so this is 'duplicate'
  // before it is even a cut; a non-owner would get 'cut'.)
  const w2 = s.machines.find(m => m.id === 'W2');
  w2.status = 'available'; w2.endsAt = null; w2.user = '';
  assert.strictEqual(app.reserveMachine('Zoe', '402', 30, 'washer'), 'duplicate');
  assert.strictEqual(app.reserveMachine('Mallory', '666', 30, 'washer'), 'cut');
});

t('ledger records assignment waits, pickups, cancels and no-shows', () => {
  const s = fresh(st => {
    st.ledger = {}; st.log = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.waitlist = [{ name: 'Ana', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() - 25 * MIN }];
  });
  app.promote(); // Ana assigned after 25 min
  let row = app.debtFor('Ana');
  assert.strictEqual(row.waitedMin, 25);
  assert.strictEqual(row.debt, 25);
  assert.strictEqual(row.creditMin, 12);
  // Starting records recent use; finishing + pickup records a completion.
  assert.ok(app.act('start', 'W1', true, { name: 'Ana', room: '1' }));
  assert.ok(app.act('finish', 'W1', true));
  assert.ok(app.act('pickup', 'W1', true));
  row = app.debtFor('Ana');
  assert.strictEqual(row.completed, 1);
  assert.strictEqual(row.recentUses, 1);
  assert.strictEqual(row.debt, 15); // 25 - 10
  // Cancelling after a wait banks that wait as debt.
  app.joinQueue('Ben', '2', 30, 'washer'); // W1 free again -> instant assign
  const s2 = app.getState();
  assert.strictEqual(s2.machines.find(m => m.id === 'W1').user, 'Ben');
  s2.offset = 12 * MIN; app.tick();        // Ben no-shows, reservation expires
  assert.strictEqual(app.debtFor('Ben').noShows, 1);
  fresh(st => {
    st.ledger = {}; st.log = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    st.waitlist = [{ name: 'Cat', room: '3', cycle: 30, need: 'dryer', joinedAt: Date.now() - 18 * MIN }];
  });
  assert.ok(app.cancelByName('Cat'));
  assert.strictEqual(app.debtFor('Cat').waitedMin, 18);
  assert.strictEqual(app.debtFor('Cat').creditMin, 9);
});

t('dispute report contains timeline, ledger, blocked cuts, timestamp', () => {
  const s = fresh();
  app.act('start', 'W3', true, { name: 'Mallory', room: '666' }); // blocked cut
  const nowMs = Date.now();
  const rep = app.buildDisputeReport(s, nowMs);
  assert.ok(rep.startsWith('# DormLaundry Live — dispute replay report'));
  assert.ok(rep.includes('Generated: ' + new Date(nowMs).toISOString()));
  assert.ok(rep.includes('only contains names/rooms typed on this page'));
  assert.ok(rep.includes('Nothing was uploaded'));
  assert.ok(rep.includes('self-reported on this one device'));
  assert.ok(rep.includes('## Fairness Debt Ledger'));
  assert.ok(rep.includes('| Zoe | 42 min | 1 |'));
  assert.ok(rep.includes('Zoe waited 42 min this week'));
  assert.ok(rep.includes('## Blocked queue-cuts'));
  assert.ok(rep.includes('Mallory tried to start W3, reserved for Leo — blocked'));
  assert.ok(rep.includes('## Audit timeline (most recent 100 events, oldest first)'));
  assert.ok(rep.includes('Sam joined the waitlist (washer)'));
  assert.ok(rep.includes('## Queue right now'));
  assert.ok(rep.includes('Queue-cuts blocked: **1**'));
  assert.ok(!rep.includes('undefined') && !rep.includes('NaN'));
  assert.ok(/^dormlaundry-dispute-report-.*\.md$/.test(app.reportFilename(nowMs)));
});

t('dispute report and ledger handle the empty state', () => {
  const s = fresh(st => {
    st.ledger = {}; st.log = []; st.waitlist = []; st.stats = app.defaultStats();
    st.machines.forEach(m => { m.status = 'available'; m.user = ''; m.room = ''; m.endsAt = null; m.doneAt = null; });
  });
  assert.deepStrictEqual(app.fairnessLedger(s, Date.now()), []);
  const rep = app.buildDisputeReport(s, Date.now());
  assert.ok(rep.includes('No fairness debt yet'));
  assert.ok(rep.includes('None in the most recent 100 events'));
  assert.ok(rep.includes('No one is waiting right now'));
  assert.ok(rep.includes('No fairness events yet'));
  assert.ok(rep.includes('only contains names/rooms typed on this page'));
  assert.ok(!rep.includes('undefined') && !rep.includes('NaN'));
});

t('migrate sanitizes corrupt ledger and keeps boost fields', () => {
  const bad = app.seed();
  bad.ledger = {
    zoe: { name: 'Zoe', waits: [{ t: Date.now(), min: 999999 }, { t: 'x', min: 5 }, null],
      completions: [Date.now(), 'x'], noShows: 'nope', uses: [], lastUsedAt: 'x' },
    junk: { name: '', waits: [] },
    alsojunk: 'hello',
  };
  // Ana, not Zoe: Zoe owns done D3 in the seed, and round-2 migrate
  // drops queue entries that would give an owner a second slot.
  bad.waitlist = [{ name: 'Ana', room: '402', cycle: 30, need: 'washer',
    joinedAt: Date.now(), boostMin: 99 }];
  const m = app.migrate(bad);
  assert.deepStrictEqual(Object.keys(m.ledger), ['zoe']);
  assert.strictEqual(m.ledger.zoe.waits.length, 1);
  assert.strictEqual(m.ledger.zoe.waits[0].min, 10080); // clamped
  assert.strictEqual(m.ledger.zoe.completions.length, 1);
  assert.deepStrictEqual(m.ledger.zoe.noShows, []);
  assert.strictEqual(m.ledger.zoe.lastUsedAt, null);
  assert.strictEqual(m.waitlist[0].boostMin, 15);       // clamped to cap
  // Report escapes markdown-breaking names instead of corrupting tables.
  const s = fresh(st => { st.waitlist = [{ name: 'A|B', room: '', cycle: 30, need: 'washer', joinedAt: Date.now() }]; });
  assert.ok(app.buildDisputeReport(s, Date.now()).includes('A\\|B'));
});

t('adversarial trial leaves no ledger residue in the restored room', () => {
  fresh();
  const before = JSON.stringify(app.getState().ledger);
  const R = app.runFairnessTrial();
  assert.strictEqual(R.fifoViolations, 0);
  assert.strictEqual(R.botCutSuccess, 0);
  assert.strictEqual(JSON.stringify(app.getState().ledger), before);
});


t('relay opt-in carries queue -> reservation -> running -> done', () => {
  const s = fresh(st => {
    st.waitlist = []; st.log = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    Object.assign(st.machines.find(m => m.id === 'W1'), { status: 'available', user: '' });
  });
  // Direct reserve with opt-in, then start: flag survives to done.
  assert.strictEqual(app.reserveMachine('Ana', '1', 30, 'washer', { relayOk: true }), 'W1');
  assert.strictEqual(s.machines.find(m => m.id === 'W1').relayOk, true);
  assert.ok(app.act('start', 'W1', true, { name: 'Ana', room: '1' }));
  assert.ok(app.act('finish', 'W1', true));
  assert.strictEqual(app.relayState(s.machines.find(m => m.id === 'W1')).optedIn, true);
  // Queue path: opted-in waiter promoted keeps the flag; non-opted does not.
  fresh(st => {
    st.waitlist = []; st.log = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
  });
  app.joinQueue('Ben', '2', 30, 'washer', { relayOk: true });
  assert.strictEqual(app.getState().waitlist[0].relayOk, true);
  const w1 = app.getState().machines.find(m => m.id === 'W1');
  w1.status = 'available'; app.promote();
  assert.strictEqual(w1.user, 'Ben'); assert.strictEqual(w1.relayOk, true);
});

t('relay pickup: opted-in + 10min late + next in line succeeds, logged with photo placeholder', () => {
  const s = fresh(); // Zoe D3 done, relayOk in seed; Jo next for dryer
  const d3 = s.machines.find(m => m.id === 'D3');
  d3.doneAt = Date.now() - 11 * MIN;
  app.tick(); // offers relay
  assert.strictEqual(d3.relay.to, 'Jo');
  assert.ok(s.log.some(l => /Relay offered on D3/.test(l.msg)));
  assert.ok(app.act('relayPickup', 'D3', true, { name: 'Jo' }));
  assert.strictEqual(s.stats.relays, 1);
  assert.strictEqual(s.relayLog.length, 1);
  assert.strictEqual(s.relayLog[0].owner, 'Zoe');
  assert.strictEqual(s.relayLog[0].by, 'Jo');
  assert.ok(/photo placeholder/.test(s.relayLog[0].photo));
  assert.ok(s.log.some(l => /Relay pickup: Jo moved Zoe/.test(l.msg)));
  // Machine freed fairly: Jo (next in line) is promoted onto it.
  assert.strictEqual(d3.status, 'reserved'); assert.strictEqual(d3.user, 'Jo');
  const rep = app.buildDisputeReport(s, Date.now());
  assert.ok(rep.includes('## Relay pickups'));
  assert.ok(rep.includes("Jo moved Zoe's load from D3"));
  assert.ok(app.fairnessTimeline(s.log, s.waitlist, Date.now()).some(e => e.kind === 'relay'));
});

t('relay pickup refused without opt-in, too early, or by non-next person', () => {
  const s = fresh();
  const d3 = s.machines.find(m => m.id === 'D3');
  d3.doneAt = Date.now() - 11 * MIN; d3.relayOk = false; d3.relay = null;
  assert.strictEqual(app.act('relayPickup', 'D3', true, { name: 'Jo' }), false);
  assert.strictEqual(d3.status, 'done'); assert.strictEqual(d3.user, 'Zoe');
  d3.relayOk = true; d3.doneAt = Date.now() - 6 * MIN; // too early
  assert.strictEqual(app.act('relayPickup', 'D3', true, { name: 'Jo' }), false);
  d3.doneAt = Date.now() - 11 * MIN; // Sam needs a washer: not next for dryer
  assert.strictEqual(app.act('relayPickup', 'D3', true, { name: 'Sam' }), false);
  assert.strictEqual(s.stats.relayBlocked, 3);
  assert.strictEqual(s.stats.relays, 0);
  assert.strictEqual(s.relayLog.length, 0);
});

t('migrate sanitizes relay fields and old saves default to no opt-in', () => {
  const bad = app.seed();
  bad.relayLog = [{ t: Date.now(), machine: 'D3', owner: 'Zoe', by: 'Jo', photo: 'x' },
    { t: 'no', owner: 'A', by: 'B' }, null];
  bad.waitlist = [{ name: 'Ana', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now(), relayOk: 'yes' }];
  const m = app.migrate(bad);
  assert.strictEqual(m.relayLog.length, 1);
  assert.strictEqual(m.waitlist[0].relayOk, undefined); // only literal true opts in
  assert.strictEqual(m.stats.relays, 0);
  const old = app.seed(); delete old.relayLog;
  old.machines.forEach(x => { delete x.relayOk; delete x.relay; });
  const m2 = app.migrate(old);
  assert.deepStrictEqual(m2.relayLog, []);
  assert.ok(m2.machines.every(x => x.relayOk === false));
});


t('start never revokes booking-time relay opt-in (checkbox only adds)', () => {
  const s = fresh(st => {
    st.waitlist = []; st.log = [];
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    Object.assign(st.machines.find(m => m.id === 'W1'), { status: 'available', user: '' });
  });
  assert.strictEqual(app.reserveMachine('Ana', '1', 30, 'washer', { relayOk: true }), 'W1');
  // Actor explicitly passing relayOk:false (unticked form) must not revoke.
  assert.ok(app.act('start', 'W1', true, { name: 'Ana', room: '1', relayOk: false }));
  assert.strictEqual(s.machines.find(m => m.id === 'W1').relayOk, true);
});

t('broken report on reserved machine restores owner to front of queue', () => {
  const s = fresh(); // W3 reserved for Leo; Sam/Priya/You queue behind
  const before = s.waitlist.map(w => w.name);
  assert.ok(app.act('break', 'W3', true, { name: 'Alex' }));
  const leoQueued = s.waitlist[0] && s.waitlist[0].name === 'Leo';
  const leoReserved = s.machines.some(m => m.status === 'reserved' && m.user === 'Leo');
  assert.ok(leoQueued || leoReserved, 'Leo keeps a slot, not sent to the back');
  if (leoQueued) {
    assert.strictEqual(s.waitlist[0].need, 'washer');
    assert.deepStrictEqual(s.waitlist.slice(1).map(w => w.name), before);
  }
  assert.ok(s.log.some(l => /restored to the front/.test(l.msg)));
  // One slot only: Leo cannot also join again.
  assert.strictEqual(app.joinQueue('Leo', 'x', 30, 'washer'), 'duplicate');
});

t('migrate dedupes waitlist names and machine ids from corrupt saves', () => {
  const bad = app.seed();
  bad.waitlist = [
    { name: 'Ana', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() },
    { name: ' ana ', room: '9', cycle: 30, need: 'dryer', joinedAt: Date.now() },
    { name: 'Bea', room: '2', cycle: 30, need: 'dryer', joinedAt: Date.now() }]; // Bea, not Ben (Ben owns running W2; one-slot migrate would drop him)
  bad.machines.push({ ...bad.machines[0] });
  const m = app.migrate(bad);
  assert.deepStrictEqual(m.waitlist.map(w => w.name), ['Ana', 'Bea']);
  assert.strictEqual(new Set(m.machines.map(x => x.id)).size, m.machines.length);
});

t('relay offer follows next-in-line when the queue changes', () => {
  const s = fresh(); // Zoe D3 done opted-in; Jo next for dryer, then Ava? seed queue
  const d3 = s.machines.find(m => m.id === 'D3');
  d3.doneAt = Date.now() - 11 * MIN;
  app.tick();
  assert.strictEqual(d3.relay.to, 'Jo');
  app.cancelByName('Jo');
  // Next eligible for a dryer becomes whoever is now first either/dryer.
  s.waitlist.unshift({ name: 'Kim', room: '3', cycle: 45, need: 'dryer', joinedAt: Date.now() });
  app.tick();
  assert.strictEqual(d3.relay.to, 'Kim');
  assert.ok(app.act('relayPickup', 'D3', true, { name: 'Kim' }));
});



t('ledger survives __proto__/constructor names (fuzz-found tick wedge)', () => {
  for (const n of ['__proto__', 'constructor', 'toString']) {
    const s = fresh();
    app.joinQueue(n, '1', 30, 'washer');
    s.offset = (s.offset || 0) + 60 * MIN;
    app.tick(); // promote -> recordWait must not throw
    assert.ok(Object.keys(s.ledger).includes(n.toLowerCase()), n + ' is a ledger row');
    assert.strictEqual({}.waits, undefined);
  }
});


/* ---- Round-2 deep-dive regressions ---- */

t('pickup/finish/cancel by a typed non-owner are refused and counted', () => {
  const s = fresh(); // D3 done (Zoe), W1 running (Ava), Sam queued
  assert.strictEqual(app.act('pickup', 'D3', true, { name: 'Mallory' }), false);
  assert.strictEqual(s.machines.find(m => m.id === 'D3').status, 'done');
  assert.strictEqual(app.act('pickupDryer', 'D3', true, { name: 'Mallory' }), false);
  assert.strictEqual(app.act('finish', 'W1', true, { name: 'Mallory' }), false);
  assert.strictEqual(s.machines.find(m => m.id === 'W1').status, 'running');
  assert.strictEqual(app.cancelByName('Sam', { name: 'Mallory' }), false);
  assert.ok(s.waitlist.some(w => w.name === 'Sam'));
  assert.strictEqual(s.stats.cutsBlocked, 4);
  assert.ok(s.log.some(l => /tried to pick up D3/.test(l.msg) && /blocked/.test(l.msg)));
  // Owner and blank-name (honour-system) paths still work.
  assert.strictEqual(app.act('finish', 'W1', true, { name: 'ava' }), true);
  assert.strictEqual(app.act('pickup', 'D3', true), true);
  assert.strictEqual(app.cancelByName('Sam', { name: 'Sam' }), true);
});

t('load reseed after 3h keeps the 7-day ledger, history and counters', () => {
  const old = app.seed();
  old.savedAt = Date.now() - 4 * 60 * MIN;
  old.history = { '0-20': 5 }; old.loads = 9;
  old.stats.cutsBlocked = 7;
  old.ledger = { ana: { name: 'Ana', waits: [{ t: Date.now() - 24 * 60 * MIN, min: 40 }],
    completions: [], noShows: [], uses: [], spent: [], lastUsedAt: null } };
  old.waitlist = [{ name: 'Ghost', room: '1', cycle: 30, need: 'washer', joinedAt: old.savedAt }];
  const s = app.loadFrom(JSON.stringify(old), Date.now());
  assert.ok(s.ledger.ana, 'ledger survives reseed');
  assert.deepStrictEqual(s.history, { '0-20': 5 });
  assert.strictEqual(s.loads, 9);
  assert.strictEqual(s.stats.cutsBlocked, 7);
  assert.ok(!s.waitlist.some(w => w.name === 'Ghost')); // room reseeded
  assert.ok(s.log.some(l => /ledger.*kept/.test(l.msg)));
  // Fresh save is migrated as-is, legacy save without savedAt too.
  const freshSave = app.seed(); freshSave.savedAt = Date.now();
  assert.strictEqual(app.loadFrom(JSON.stringify(freshSave), Date.now()).waitlist.length, 3);
  const legacy = app.seed(); delete legacy.savedAt;
  assert.strictEqual(app.loadFrom(JSON.stringify(legacy), Date.now()).waitlist.length, 3);
});

t('one slot: running/done owners cannot queue, reserve or start a second', () => {
  const s = fresh(); // Ava running W1, Zoe done D3
  assert.strictEqual(app.joinQueue('Ava', '203', 30, 'dryer'), 'duplicate');
  assert.strictEqual(app.joinQueue('Zoe', '402', 30, 'washer'), 'duplicate');
  const w4 = s.machines.find(m => m.id === 'W4');
  w4.status = 'available'; w4.brokenAt = null;
  s.waitlist = [];
  assert.strictEqual(app.reserveMachine('Ava', '203', 30, 'washer'), 'duplicate');
  assert.strictEqual(app.act('start', 'W4', true, { name: 'Ava', room: '203' }), false);
  assert.strictEqual(w4.status, 'available');
  // Wash->dry handoff still works: pickup clears the slot first.
  const w1 = s.machines.find(m => m.id === 'W1');
  w1.status = 'done'; w1.doneAt = Date.now() - MIN; w1.endsAt = null;
  assert.strictEqual(app.act('pickupDryer', 'W1', true, { name: 'Ava' }), true);
  assert.ok(s.waitlist.some(w => w.name === 'Ava' && w.need === 'dryer')
    || s.machines.some(m => m.user === 'Ava' && m.type === 'dryer'));
});

t('debt credit is consumed at assignment, not reusable next join', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    st.waitlist = []; st.log = [];
    st.ledger = { zoe: { name: 'Zoe', waits: [{ t: Date.now() - 24 * 60 * MIN, min: 42 }],
      completions: [Date.now() - 23 * 60 * MIN], noShows: [], uses: [], spent: [], lastUsedAt: null } };
  });
  assert.strictEqual(app.priorityCredit('Zoe'), 15); // debt 32
  app.joinQueue('Zoe', '402', 30, 'washer');
  assert.strictEqual(s.waitlist[0].boostMin, 15);
  assert.strictEqual(app.priorityCredit('Zoe'), 15); // not spent until assigned
  const w1 = s.machines.find(m => m.id === 'W1');
  w1.status = 'available'; app.promote();
  assert.strictEqual(w1.user, 'Zoe');
  const row = app.debtFor('Zoe');
  assert.strictEqual(row.spentMin, 30);              // 2 x boost consumed
  assert.strictEqual(row.creditMin, 0);              // no double-dip
  assert.ok(s.log.some(l => /Fairness credit spent/.test(l.msg)));
  // Cancelling a boosted queue place spends nothing.
  const s2 = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    st.waitlist = []; st.log = [];
    st.ledger = { ana: { name: 'Ana', waits: [{ t: Date.now() - MIN, min: 40 }],
      completions: [], noShows: [], uses: [], spent: [], lastUsedAt: null } };
  });
  app.joinQueue('Ana', '1', 30, 'washer');
  assert.ok(app.cancelByName('Ana'));
  assert.strictEqual(app.debtFor('Ana').spentMin, 0);
});

t('dispute report is honest about the 100-event log cap', () => {
  const s = fresh(st => {
    st.stats.cutsBlocked = 3;
    st.log = [{ t: Date.now(), msg: 'Mallory tried to start W3 — blocked' }];
  });
  const rep = app.buildDisputeReport(s, Date.now());
  assert.ok(rep.includes('## Blocked queue-cuts (most recent 100 events)'));
  assert.ok(rep.includes('2 earlier blocked attempts aged out'));
  assert.ok(rep.includes('3 total, is exact'));
  assert.ok(!rep.includes('every blocked queue-cut'));
});

t('scenario load can be undone back to the previous room', () => {
  const s = fresh(st => {
    st.waitlist = [{ name: 'Mine', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() }];
  });
  assert.ok(app.applyScenario('many-broken'));
  assert.ok(!app.getState().waitlist.some(w => w.name === 'Mine'));
  assert.ok(app.undoScenario());
  assert.ok(app.getState().waitlist.some(w => w.name === 'Mine'));
  assert.strictEqual(app.undoScenario(), false); // one step only
});

t('done-machine ETA follows the auto-release clock', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    const d = st.machines.find(m => m.id === 'D1');
    d.status = 'done'; d.user = 'Mia'; d.doneAt = Date.now() - 14 * MIN;
    st.waitlist = [{ name: 'A', room: '', cycle: 30, need: 'dryer', joinedAt: Date.now() }];
  });
  assert.strictEqual(app.etaFor(0), 1);        // auto-release in ~1 min
  assert.strictEqual(app.nextFreeMin(s.machines), 1);
  s.machines.find(m => m.id === 'D1').doneAt = Date.now() - MIN;
  assert.strictEqual(app.etaFor(0), 3);        // typical pickup, not 5
});

t('normName folds zero-width, full-width and double spaces', () => {
  assert.strictEqual(app.normName('Al\u200bex'), 'alex');
  assert.strictEqual(app.normName('Mary  Ann'), app.normName('Mary Ann'));
  assert.strictEqual(app.normName('Ａｌｅｘ'), 'alex');
  const s = fresh();
  assert.strictEqual(app.joinQueue('S\u200bam', '999', 30, 'dryer'), 'duplicate');
});

t('audit log hash-chain verifies and detects edits', () => {
  const s = fresh();
  assert.ok(app.verifyLogChain(s.log, s.logAnchor).ok);
  app.addLog('test event one'); app.addLog('test event two');
  const st = app.getState();
  const v = app.verifyLogChain(st.log, st.logAnchor);
  assert.ok(v.ok); assert.strictEqual(v.checked, st.log.length);
  const tampered = st.log.map(l => ({ ...l }));
  tampered[1].msg = 'rewritten history';
  const bad = app.verifyLogChain(tampered, st.logAnchor);
  assert.strictEqual(bad.ok, false); assert.strictEqual(bad.brokenAt, 1);
  const deleted = st.log.filter((_, i) => i !== 1);
  assert.strictEqual(app.verifyLogChain(deleted, st.logAnchor).ok, false);
});

t('hash-chain survives the 100-event cap via anchor', () => {
  fresh();
  for (let i = 0; i < 130; i++) app.addLog('event ' + i);
  const st = app.getState();
  assert.strictEqual(st.log.length, 100);
  assert.ok(st.logAnchor);
  assert.ok(app.verifyLogChain(st.log, st.logAnchor).ok);
});

t('migrate upgrades legacy log but preserves tamper evidence', () => {
  const legacy = app.seed();
  legacy.log = [{ t: 1, msg: 'old one' }, { t: 2, msg: 'old two' }];
  const m = app.migrate(JSON.parse(JSON.stringify(legacy)));
  assert.ok(m.log.every(l => /^[0-9a-f]{8}$/.test(l.h)));
  assert.ok(app.verifyLogChain(m.log, m.logAnchor).ok);
  m.log[0].msg = 'edited after the fact';
  const m2 = app.migrate(JSON.parse(JSON.stringify(m)));
  assert.strictEqual(app.verifyLogChain(m2.log, m2.logAnchor).ok, false);
});

t('dispute report carries hash-chain integrity line', () => {
  const s = fresh();
  const rep = app.buildDisputeReport(s, Date.now());
  assert.ok(rep.includes('hash-chain ✓ verified'));
  assert.ok(rep.includes('tamper-evidence, not a signature'));
  const s2 = JSON.parse(JSON.stringify(s));
  s2.log[0].msg = 'forged';
  assert.ok(app.buildDisputeReport(s2, Date.now()).includes('hash-chain BROKEN'));
});

t('etaRange shows pessimistic bound when pickups slip', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.user = ''; });
    const d = st.machines.find(m => m.id === 'D1');
    d.status = 'done'; d.user = 'Mia'; d.doneAt = Date.now() - MIN;
    st.waitlist = [{ name: 'A', room: '', cycle: 30, need: 'dryer', joinedAt: Date.now() }];
  });
  const r = app.etaRange(0);
  assert.strictEqual(r.expected, 3);       // typical pickup
  assert.strictEqual(r.pessimistic, 14);   // sits to 15-min auto-release
  assert.ok(app.etaRangeText(r).includes('up to ~14 if pickups slip'));
  assert.strictEqual(app.etaRangeText({ expected: 5, pessimistic: 6 }),
    app.etaText(5));                       // tight range stays one number
  assert.strictEqual(app.etaRangeText(null), 'no matching machine working');
});

t('queued waiter cannot start an available machine of another type (one slot)', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
    st.machines.find(m => m.id === 'W1').status = 'available';
    st.waitlist = [{ name: 'Cat', room: '1', cycle: 30, need: 'dryer', joinedAt: Date.now() - MIN }];
  });
  assert.strictEqual(app.act('start', 'W1', true, { name: 'Cat', room: '1' }), false);
  const w1 = s.machines.find(m => m.id === 'W1');
  assert.strictEqual(w1.status, 'available');
  assert.ok(s.waitlist.some(w => w.name === 'Cat'));
  // When a dryer frees, Cat gets that dryer; never a running washer plus a dryer.
  s.machines.find(m => m.id === 'D1').status = 'available';
  app.promote();
  assert.strictEqual(s.machines.find(m => m.id === 'D1').user, 'Cat');
  assert.ok(!s.waitlist.some(w => w.name === 'Cat'));
  const owned = s.machines.filter(m => ['reserved', 'running', 'done'].includes(m.status) && app.normName(m.user) === 'cat');
  assert.strictEqual(owned.length, 1);
});

t('migrate enforces one slot per person across machines from corrupt saves', () => {
  const bad = app.seed();
  bad.waitlist = [];
  bad.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
  Object.assign(bad.machines.find(m => m.id === 'W1'), { status: 'running', endsAt: Date.now() + 10 * MIN, user: 'Ana', room: '1', cycle: 30 });
  Object.assign(bad.machines.find(m => m.id === 'D1'), { status: 'reserved', endsAt: Date.now() + 5 * MIN, user: ' ana ', room: '9', cycle: 30 });
  const m = app.migrate(bad);
  const owned = m.machines.filter(x => ['reserved', 'running', 'done'].includes(x.status) && app.normName(x.user) === 'ana');
  assert.strictEqual(owned.length, 1);
  assert.strictEqual(owned[0].id, 'W1');
  assert.strictEqual(m.machines.find(x => x.id === 'D1').status, 'available');
  assert.strictEqual(m.machines.find(x => x.id === 'D1').user, '');
});

t('hash-chain detects edited events whose h field was stripped', () => {
  fresh();
  app.addLog('alpha event'); app.addLog('beta event'); app.addLog('gamma event');
  const st = app.getState();
  const a = JSON.parse(JSON.stringify(st));
  a.log[a.log.length - 1].msg = 'edited last event';
  delete a.log[a.log.length - 1].h;
  assert.strictEqual(app.verifyLogChain(a.log, a.logAnchor).ok, false);
  const am = app.migrate(a);
  assert.strictEqual(app.verifyLogChain(am.log, am.logAnchor).ok, false);
  const b = JSON.parse(JSON.stringify(st));
  b.log[2].msg = 'edited mid event';
  for (let i = 2; i < b.log.length; i++) delete b.log[i].h;
  assert.strictEqual(app.verifyLogChain(b.log, b.logAnchor).ok, false);
  const bm = app.migrate(b);
  assert.strictEqual(app.verifyLogChain(bm.log, bm.logAnchor).ok, false);
  // Legitimate 3h reseed still produces a verifiable chain.
  const old = app.seed(); old.savedAt = Date.now() - 4 * 60 * MIN;
  const rs = app.loadFrom(JSON.stringify(old), Date.now());
  assert.ok(app.verifyLogChain(rs.log, rs.logAnchor).ok);
});

t('malformed save with non-primitive field cannot brick loadFrom', () => {
  const bad = app.seed();
  bad.machines[0].id = { toString: null };
  bad.waitlist[0].name = { toString: null };
  bad.logAnchor = { toString: null };
  const raw = JSON.stringify(bad);
  let s = null;
  assert.doesNotThrow(() => { s = app.loadFrom(raw, Date.now()); });
  assert.strictEqual(s.machines.length, 8);
  assert.ok(app.verifyLogChain(s.log, s.logAnchor).ok);
});

t('expired reservation cannot be started or released before tick without expiry release', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
    Object.assign(st.machines.find(m => m.id === 'W3'), { status: 'reserved', user: 'Leo', room: '110', endsAt: Date.now() - MIN, cycle: 30 });
    st.waitlist = [{ name: 'Ana', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() - 5 * MIN }];
  });
  assert.strictEqual(app.act('start', 'W3', true, { name: 'Leo', room: '110' }), false);
  const w3 = s.machines.find(m => m.id === 'W3');
  assert.strictEqual(s.stats.expiries, 1);
  assert.strictEqual(app.debtFor('Leo').noShows, 1);
  assert.strictEqual(w3.status, 'reserved');
  assert.strictEqual(w3.user, 'Ana');
  const s2 = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
    Object.assign(st.machines.find(m => m.id === 'D2'), { status: 'reserved', user: 'Noah', room: '2', endsAt: Date.now() - MIN, cycle: 30 });
    st.waitlist = [];
  });
  assert.strictEqual(app.act('release', 'D2', { name: 'Noah' }), false);
  assert.strictEqual(s2.stats.expiries, 1);
  assert.strictEqual(app.debtFor('Noah').noShows, 1);
  assert.strictEqual(s2.machines.find(m => m.id === 'D2').status, 'available');
});

t('ETA treats an already-expired reservation as free now, not a full cycle', () => {
  const s = fresh(st => {
    st.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
    Object.assign(st.machines.find(m => m.id === 'W1'), { status: 'reserved', user: 'Leo', room: '1', endsAt: Date.now() - MIN, cycle: 45 });
    st.waitlist = [{ name: 'Ana', room: '1', cycle: 30, need: 'washer', joinedAt: Date.now() }];
  });
  assert.strictEqual(app.etaFor(0), 0);
  const r = app.etaRange(0);
  assert.strictEqual(r.expected, 0);
  assert.strictEqual(r.pessimistic, 0);
  assert.ok(app.nextFreeMin(s.machines) <= 1);
});

t('invisible bidi/format marks cannot bypass one-slot duplicate checks', () => {
  fresh();
  assert.strictEqual(app.normName(' S\u200eam '), 'sam');
  assert.strictEqual(app.normName('A\u2066va'), 'ava');
  assert.strictEqual(app.joinQueue('Sam\u200e', '9', 30, 'washer'), 'duplicate');
  assert.strictEqual(app.joinQueue('Ava\u2066', '9', 30, 'dryer'), 'duplicate');
});

t('dispute report escapes lone CR line endings in fields', () => {
  const s = fresh(st => {
    const w3 = st.machines.find(m => m.id === 'W3');
    w3.room = '12\r- forged';
  });
  const rep = app.buildDisputeReport(s, Date.now());
  assert.strictEqual(rep.includes('\r'), false);
});

t('dispute report survives extreme finite timestamps without Invalid time value', () => {
  const s = app.seed();
  s.logAnchor = null;
  s.log = [{ t: 1e300, msg: 'weird future event' }];
  s.ledger.zoe.lastUsedAt = 1e300;
  s.relayLog = [{ t: 1e300, machine: 'D3', owner: 'Zoe', by: 'Jo', photo: 'x' }];
  app.setState(s);
  const st = app.getState();
  assert.ok(app.verifyLogChain(st.log, st.logAnchor).ok);
  assert.doesNotThrow(() => app.buildDisputeReport(st, Date.now()));
});

t('migrate bounds corrupt future machine timers so room cannot wedge', () => {
  const base = app.seed();
  base.waitlist = [];
  base.machines.forEach(m => { m.status = 'broken'; m.endsAt = null; m.doneAt = null; m.user = ''; m.room = ''; });
  const T = Date.now();
  Object.assign(base.machines.find(m => m.id === 'W1'), { status: 'running', endsAt: T + 1e15, user: 'Ava', room: '1', cycle: 30 });
  Object.assign(base.machines.find(m => m.id === 'W3'), { status: 'reserved', endsAt: T + 1e15, user: 'Leo', room: '3', cycle: 30 });
  Object.assign(base.machines.find(m => m.id === 'D1'), { status: 'done', doneAt: T + 1e15, user: 'Mia', room: '2' });
  const m = app.migrate(base);
  const w1 = m.machines.find(x => x.id === 'W1');
  const w3 = m.machines.find(x => x.id === 'W3');
  const d1 = m.machines.find(x => x.id === 'D1');
  assert.ok(w1.endsAt <= T + 36 * MIN);
  assert.ok(w3.endsAt <= T + 11 * MIN);
  assert.ok(d1.doneAt <= T + 1000);
  app.setState(m);
  const st = app.getState();
  st.offset = 2 * 60 * MIN;
  app.tick();
  assert.strictEqual(st.machines.find(x => x.id === 'W1').status, 'available');
  assert.strictEqual(st.machines.find(x => x.id === 'W3').status, 'available');
  assert.strictEqual(st.machines.find(x => x.id === 'D1').status, 'available');
});

t('loadFrom treats a future savedAt clock rollback as stale and reseeds room keeping ledger', () => {
  const T = Date.now();
  const old = app.seed();
  old.savedAt = T + 24 * 60 * MIN;
  old.waitlist = [{ name: 'Ghost', room: '1', cycle: 30, need: 'washer', joinedAt: T }];
  old.ledger = { ana: { name: 'Ana', waits: [{ t: T - MIN, min: 5 }], completions: [], noShows: [], uses: [], spent: [], lastUsedAt: T - MIN } };
  old.stats.cutsBlocked = 7;
  const s = app.loadFrom(JSON.stringify(old), T);
  assert.ok(!s.waitlist.some(w => w.name === 'Ghost'));
  assert.ok(s.ledger.ana);
  assert.strictEqual(s.stats.cutsBlocked, 7);
  assert.ok(app.verifyLogChain(s.log, s.logAnchor).ok);
});

console.log(`\n${passed} tests passed`);
