// Rules tests for js/route-memory.js (recording, saved routes, comparison, sharing).
// GPS readings here are SIMULATED: generated along a real road route saved from Valhalla
// (fixtures/mg-road-cubbon-park.json), with noise, bad readings and gaps added on purpose.
// Real GPS on a phone is covered by DEVICE_TEST_CHECKLIST.md, not by these tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const RS = require(path.join(__dirname, '..', '..', 'www', 'js', 'route-memory.js'));
const FIX = require('./fixtures/mg-road-cubbon-park.json');

const ROAD = RS.decode(FIX.routes[0].shape);        // real road geometry, 2.8 km
const ROAD_M = RS.pathLength(ROAD);
const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

// a deterministic "random" so the tests always behave the same
function rng(seed){ let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// simulated readings: one a second at speedMps along the road, with GPS noise
function drive({ speedMps = 6, noiseM = 4, acc = 8, seed = 1, from = 0, to = 1 } = {}){
  const r = rng(seed), out = [];
  const total = ROAD_M * (to - from);
  const n = Math.ceil(total / speedMps);
  for (let i = 0; i <= n; i++){
    const p = pointAt(ROAD, from + (to - from) * Math.min(1, i / n));
    const dLat = (r() - 0.5) * 2 * noiseM / 111320, dLng = (r() - 0.5) * 2 * noiseM / (111320 * Math.cos(p.lat * Math.PI / 180));
    out.push({ lat: p.lat + dLat, lng: p.lng + dLng, accuracy: acc, time: T0 + i * 1000 });
  }
  return out;
}
function pointAt(pts, f){
  const want = f * RS.pathLength(pts);
  let along = 0;
  for (let i = 1; i < pts.length; i++){
    const d = RS.dist(pts[i - 1], pts[i]);
    if (along + d >= want){ const t = d ? (want - along) / d : 0; return { lat: pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t, lng: pts[i - 1].lng + (pts[i].lng - pts[i - 1].lng) * t }; }
    along += d;
  }
  return pts[pts.length - 1];
}
// how far is p from the road (metres)?
const offRoad = p => RS.nearest(ROAD, p).offM;
function record(fixes, hooks = {}){
  const rec = RS.createRecorder(RS.config(), fixes[0].time);
  const results = [];
  fixes.forEach((f, i) => { if (hooks[i]) hooks[i](rec, f.time); results.push(RS.addFix(rec, f)); });
  return { rec, results, sum: RS.stop(rec, fixes[fixes.length - 1].time + 1000) };
}

// ---------------------------------------------------------------- recording
test('records the real path: stays on the road, distance and time match the drive', () => {
  const fixes = drive();
  const { sum } = record(fixes);
  assert.equal(sum.pieces.length, 1);
  const pts = sum.pieces[0].points;
  assert.ok(pts.length >= 10 && pts.length < fixes.length / 10, 'simplified, but with the shape kept: ' + pts.length);
  assert.ok(Math.max(...pts.map(offRoad)) < 10, 'every kept point is within 10 m of the road');
  assert.ok(Math.abs(sum.gpsM - ROAD_M) / ROAD_M < 0.06, `distance ${Math.round(sum.gpsM)} vs road ${Math.round(ROAD_M)}`);
  assert.equal(sum.travelSec, Math.round((fixes[fixes.length - 1].time - fixes[0].time) / 1000));
  assert.equal(sum.gaps.length, 0);
});

test('drops inaccurate readings and impossible jumps', () => {
  const fixes = drive({ seed: 2 });
  fixes[50] = Object.assign({}, fixes[50], { accuracy: 120 });                         // weak signal
  fixes[80] = Object.assign({}, fixes[80], { lat: fixes[80].lat + 0.01 });              // 1.1 km jump in 1 s
  fixes[81] = Object.assign({}, fixes[81], { time: fixes[79].time });                   // out of order
  const { results, sum } = record(fixes);
  assert.equal(results[50], 'inaccurate');
  assert.equal(results[80], 'jump');
  assert.equal(results[81], 'stale');
  assert.ok(Math.max(...sum.pieces[0].points.map(offRoad)) < 10, 'the jump is not in the path');
  assert.equal(sum.stats.inaccurate, 1);
});

test('standing still: GPS wobble adds no points or distance, but the time counts', () => {
  const r = rng(3), base = ROAD[10], fixes = [];
  for (let i = 0; i < 120; i++) fixes.push({ lat: base.lat + (r() - 0.5) * 2e-5, lng: base.lng + (r() - 0.5) * 2e-5, accuracy: 10, time: T0 + i * 1000 });
  fixes.push({ lat: ROAD[30].lat, lng: ROAD[30].lng, accuracy: 6, time: T0 + 200 * 1000 });   // then drives on
  const { sum, rec } = record(fixes);
  assert.ok(rec.stats.still > 100);
  assert.ok(sum.gpsM < 400, 'no wobble distance: ' + Math.round(sum.gpsM));
});

test('a signal gap splits the recording; it is never joined by a straight line', () => {
  const fixes = drive({ seed: 4 }).filter((f, i) => i < 150 || i > 230);   // ~80 s without signal
  const { sum } = record(fixes);
  assert.equal(sum.pieces.length, 2);
  assert.equal(sum.gaps.length, 1);
  assert.equal(sum.gaps[0].reason, 'signal');
  const unfilled = RS.assemble(sum, [null]);
  assert.equal(unfilled.complete, false);
  assert.equal(unfilled.path, null, 'no path with a straight jump');
  assert.equal(unfilled.parts.find(p => p.src === 'none').points.length, 2, 'the gap is drawn as unknown (dotted)');
  assert.deepEqual(RS.canSave(sum, null, unfilled), { ok: false, reason: 'gap' });
  // filled with the road between the two ends (as the app does with Valhalla): complete
  const g = sum.gaps[0];
  const a = RS.nearest(ROAD, g.from).index, b = RS.nearest(ROAD, g.to).index;
  const filled = RS.assemble(sum, [ROAD.slice(a, b + 1)]);
  assert.equal(filled.complete, true);
  assert.ok(filled.mapM > 300 && filled.gpsM < ROAD_M, 'the gap part is counted as map route');
  assert.ok(Math.abs(filled.distanceM - ROAD_M) / ROAD_M < 0.08);
  assert.ok(RS.canSave(sum, null, filled).ok);
  // travel time includes the gap (the vehicle kept moving)
  assert.equal(sum.travelSec, Math.round((fixes[fixes.length - 1].time - fixes[0].time) / 1000));
});

test('pause and resume: paused time is not counted; the paused part is a gap', () => {
  const fixes = drive({ seed: 5 });
  const pauseAt = 200, resumeAt = 300;
  const rec = RS.createRecorder(RS.config(), fixes[0].time);
  fixes.forEach((f, i) => {
    if (i === pauseAt) assert.equal(RS.pause(rec, f.time), true);
    if (i === resumeAt) assert.equal(RS.resume(rec, f.time), true);
    const r = RS.addFix(rec, f);
    if (i > pauseAt && i < resumeAt) assert.equal(r, 'not-recording');
  });
  const sum = RS.stop(rec, fixes[fixes.length - 1].time);
  assert.equal(sum.pieces.length, 2);
  assert.equal(sum.gaps[0].reason, 'paused');
  assert.ok(sum.pausedSec >= 100 && sum.pausedSec <= 101, 'paused ' + sum.pausedSec + ' s (by the clock, or the GPS times around the pause)');
  const total = (fixes[fixes.length - 1].time - fixes[0].time) / 1000;
  assert.ok(sum.travelSec <= total - 99, `travel ${sum.travelSec} of ${total}`);
  assert.equal(RS.pause(rec, 0), false, 'a stopped recording can’t be paused');
});

test('the app going to the background leaves a gap (foreground-only recording)', () => {
  const fixes = drive({ seed: 6 });
  const { sum } = record(fixes.filter((f, i) => i < 100 || i > 160), { 100: rec => RS.interrupt(rec, 'background') });
  assert.equal(sum.gaps.length, 1);
  assert.equal(sum.gaps[0].reason, 'background');
});

test('too short or empty recordings can’t be saved', () => {
  const { sum } = record(drive({ to: 0.02 }));
  assert.deepEqual(RS.canSave(sum), { ok: false, reason: 'too-short' });
  const rec = RS.createRecorder(RS.config(), T0);
  RS.addFix(rec, { lat: 12.97, lng: 77.6, accuracy: 200, time: T0 });
  assert.deepEqual(RS.canSave(RS.stop(rec, T0 + 5000)), { ok: false, reason: 'no-points' });
});

test('polyline encode/decode keeps every point to 6 decimals', () => {
  const back = RS.decode(RS.encode(ROAD));
  assert.equal(back.length, ROAD.length);
  back.forEach((p, i) => { assert.ok(Math.abs(p.lat - ROAD[i].lat) < 1e-6 && Math.abs(p.lng - ROAD[i].lng) < 1e-6); });
  assert.equal(RS.encode(ROAD), FIX.routes[0].shape, 'same encoding as Valhalla');
});

// ---------------------------------------------------------------- saved routes
const saved = (extra = {}) => Object.assign({
  id: 'r1', name: 'Shortcut', origin: 'recorded', from: { label: 'MG Road', lat: ROAD[0].lat, lng: ROAD[0].lng },
  to: { label: 'Cubbon Park', lat: ROAD[ROAD.length - 1].lat, lng: ROAD[ROAD.length - 1].lng },
  poly: RS.encode(ROAD), distanceM: Math.round(ROAD_M), recordedAt: T0, vehicle: 'car',
  trips: [{ at: T0, travelSec: 560 }], check: null, shares: [],
}, extra);

test('matches a future trip only when both ends are close', () => {
  const r = saved();
  assert.ok(RS.matchTrip(r, ROAD[0], ROAD[ROAD.length - 1]));
  const near = { lat: ROAD[0].lat + 0.0015, lng: ROAD[0].lng };   // ~170 m away
  assert.equal(RS.matchTrip(r, near, ROAD[ROAD.length - 1]).startOff > 100, true);
  const far = { lat: ROAD[0].lat + 0.01, lng: ROAD[0].lng };       // ~1.1 km away
  assert.equal(RS.matchTrip(r, far, ROAD[ROAD.length - 1]), null);
  assert.equal(RS.matchTrip(r, ROAD[ROAD.length - 1], ROAD[0]), null, 'the opposite direction is a different trip');
});

test('statuses: personal → repeated after 3 trips; unavailable; shared; community is never automatic', () => {
  assert.equal(RS.status(saved(), T0), 'personal');
  const trips = [0, 1, 2].map(d => ({ at: T0 + d * 864e5, travelSec: 560 + d * 10 }));
  assert.equal(RS.status(saved({ trips }), T0 + 3 * 864e5), 'repeated');
  assert.equal(RS.status(saved({ trips }), T0 + 400 * 864e5), 'personal', 'old trips stop counting');
  assert.equal(RS.status(saved({ trips: new Array(50).fill({ at: T0, travelSec: 500 }) }), T0), 'repeated', 'many trips never make it "community verified"');
  assert.equal(RS.status(saved({ unavailableUntil: T0 + 864e5 }), T0), 'unavailable');
  assert.equal(RS.status(saved({ unavailableUntil: T0 - 1 }), T0), 'personal', 'unavailable ends');
  assert.equal(RS.status(saved({ origin: 'shared' }), T0), 'shared');
  assert.equal(RS.observedSec(saved({ trips })), 570, 'typical (median) observed time');
});

test('road check from map matching: matched, one-way mismatch, road notes', () => {
  const ok = RS.roadCheck(2830, { length: 2.83, time: 599 }, [{ road_class: 'secondary', use: 'road', length: 2.83, lane_count: 2 }], T0);
  assert.equal(ok.status, 'matched');
  assert.equal(ok.estSec, 599);
  assert.deepEqual(ok.warnings, []);
  // the real answer when this path is driven the wrong way: Valhalla matched only 0.74 of 2.83 km (MG Road is one-way)
  const wrongWay = RS.roadCheck(2830, { length: 0.74, time: 153 }, [], T0);
  assert.equal(wrongWay.status, 'failed');
  assert.ok(wrongWay.warnings.includes('mismatch'));
  const notes = RS.roadCheck(1000, { length: 1.0, time: 200 }, [
    { road_class: 'residential', use: 'alley', length: 0.2 }, { road_class: 'service_other', unpaved: true, length: 0.1 },
    { road_class: 'residential', destination_only: true, length: 0.1 }, { use: 'footway', length: 0.05 }], T0);
  ['narrow', 'unpaved', 'private', 'not-for-cars'].forEach(w => assert.ok(notes.warnings.includes(w), w));
  assert.equal(RS.roadCheck(1000, null, [], T0).status, 'failed');
});

test('comparison with the map’s routes: facts and warnings, never "best because shorter"', () => {
  const mapRoutes = [{ name: 'Via MG Road', meters: 3400, sec: 720 }, { name: 'Via Kasturba Road', meters: 3100, sec: 800 }];
  const good = saved({ check: RS.roadCheck(Math.round(ROAD_M), { length: ROAD_M / 1000, time: 600 }, [], T0) });
  const c1 = RS.compare(good, mapRoutes, { vehicle: 'cab' }, T0);
  assert.equal(c1.savingSec, 120, 'vs the fastest map route (720 s), using the map estimate for this path');
  assert.equal(c1.vs, 'Via MG Road');
  assert.equal(c1.observedSec, 560);
  assert.equal(c1.suitable, true);
  // shorter, but it doesn't match the road map: suitable only with a clear warning
  const risky = saved({ check: RS.roadCheck(Math.round(ROAD_M), { length: 0.7, time: 150 }, [], T0) });
  const c2 = RS.compare(risky, mapRoutes, { vehicle: 'cab' }, T0);
  assert.equal(c2.suitable, false);
  assert.match(c2.verdict, /Not recommended/);
  // recorded on a two-wheeler, now going by car
  const bike = saved({ vehicle: 'two-wheeler', check: good.check });
  assert.ok(RS.compare(bike, mapRoutes, { vehicle: 'sedan' }, T0).warnings.includes('vehicle'));
  assert.ok(!RS.compare(saved({ check: good.check }), mapRoutes, { vehicle: 'bike' }, T0).warnings.includes('vehicle'), 'a car route suits a bike');
  // unchecked and old
  assert.ok(RS.compare(saved(), mapRoutes, {}, T0).warnings.includes('unchecked'));
  assert.ok(RS.compare(good, mapRoutes, {}, T0 + 100 * 864e5).warnings.includes('stale'));
  // marked unavailable: not suitable
  assert.equal(RS.compare(saved({ check: good.check, unavailableUntil: T0 + 1e9 }), mapRoutes, {}, T0).suitable, false);
});

test('the rest of a route from where the ride is now', () => {
  const here = pointAt(ROAD, 0.5);
  const rest = RS.remainder(ROAD, here);
  assert.ok(rest.offM < 25);
  assert.ok(Math.abs(rest.meters - ROAD_M / 2) < 60, rest.meters + ' vs ' + ROAD_M / 2);
});

// ---------------------------------------------------------------- sharing
test('share payload: only the route; name only if chosen; ends hidden by default', () => {
  const r = saved({ check: RS.roadCheck(Math.round(ROAD_M), { length: ROAD_M / 1000, time: 600 }, [], T0) });
  const p = RS.sharePayload(r, {}, T0);
  assert.equal(p.ownerName, null);
  assert.equal(p.endsHidden, true);
  const back = RS.decode(p.poly);
  assert.ok(RS.dist(back[0], ROAD[0]) > 120 && RS.dist(back[back.length - 1], ROAD[ROAD.length - 1]) > 120, 'start and end trimmed ~150 m');
  assert.ok(Math.abs(p.distanceM - (ROAD_M - 300)) < 30);
  const json = JSON.stringify(p);
  assert.ok(!/"t"|time":1|trips|shares|id"|owner"/.test(json), 'no timestamps, trip history, ids or share keys');
  assert.equal(p.recordedMonth, '2026-12', 'month only');
  assert.equal(RS.sharePayload(r, { includeName: true, ownerName: 'Asha <b>' }, T0).ownerName, 'Asha b');
  assert.equal(RS.decode(RS.sharePayload(r, { hideEnds: false }, T0).poly).length, ROAD.length, 'full route when chosen');
  assert.equal(RS.sharePayload(r, { expiryDays: 999 }, T0).expiryDays, 7);
  assert.equal(RS.sharePayload(saved({ trips: new Array(5).fill({ at: T0, travelSec: 500 }) }), {}, T0).status, 'repeated');
});

test('share message: the details, the link, and "not verified" when not checked', () => {
  const p = RS.sharePayload(saved(), { includeName: true, ownerName: 'Asha' }, T0);
  const text = RS.shareText(p, 'https://example.test/route#ABCDEFGHIJKLMNOPQRSTUV');
  ['Route: Shortcut', 'From: MG Road', 'To: Cubbon Park', 'Distance: ', 'Recorded travel time: 9 min', 'Status: Personally recorded · not verified', 'Shared by: Asha', 'View this route: https://example.test/route#ABCDEFGHIJKLMNOPQRSTUV']
    .forEach(s => assert.ok(text.includes(s), s + ' in:\n' + text));
  const checked = RS.sharePayload(saved({ check: { status: 'matched', at: T0, estSec: 600, warnings: [] } }), {}, T0);
  assert.ok(RS.shareText(checked, 'x').includes('matches the road map'));
});

test('noisier GPS (±8 m, 15 m accuracy): still on the road, distance within 6%', () => {
  const { sum } = record(drive({ noiseM: 8, acc: 15, seed: 7 }));
  const pts = sum.pieces[0].points;
  assert.ok(Math.max(...pts.map(offRoad)) < 15, 'within 15 m of the road');
  assert.ok(Math.abs(sum.gpsM - ROAD_M) / ROAD_M < 0.06, `distance ${Math.round(sum.gpsM)} vs road ${Math.round(ROAD_M)}`);
});

test('report reasons: the app, the web planner and the share page offer exactly what the Worker accepts', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', '..', 'worker', 'src', 'shares.js'), 'utf8');
  const worker = JSON.parse(/const REASONS = new Set\((\[[^\]]*\])\)/.exec(src)[1].replace(/'/g, '"'));
  assert.deepEqual(RS.REPORT_REASONS.map(r => r[0]).sort(), worker.slice().sort());
  assert.ok(RS.REPORT_REASONS.some(([k, l]) => k === 'blocked' && /can’t get through/.test(l)));
});

test('recorded and estimated travel times are kept apart and labelled differently', () => {
  const mine = saved({ trips: [{ at: T0, travelSec: 600 }, { at: T0 + 864e5, travelSec: 660 }] });
  assert.equal(RS.timeKind(mine), 'you');
  assert.equal(RS.timeText(mine), 'You took 11 min (typical of 2 trips)');

  const est = saved({ testData: true, trips: [{ at: T0, travelSec: 2710, estimated: true }] });
  assert.equal(RS.observedSec(est), null, 'an estimate is never a recorded time');
  assert.equal(RS.estimatedSec(est), 2710);
  assert.equal(RS.timeKind(est), 'estimated');
  assert.equal(RS.timeText(est), 'Estimated travel time: 45 min (test route)');
  assert.equal(RS.timeText(Object.assign({}, est, { testData: false })), 'Estimated travel time: 45 min');
  const many = saved({ trips: new Array(5).fill({ at: T0, travelSec: 500, estimated: true }) });
  assert.equal(RS.status(many, T0), 'personal', 'estimates never count as repeated trips');

  const fromSender = saved({ origin: 'shared', trips: [{ at: T0, travelSec: 560, by: 'sender' }] });
  assert.equal(RS.timeKind(fromSender), 'sender');
  assert.equal(RS.timeText(fromSender), 'Recorded travel time (by the sender): 9 min');
  assert.ok(!/You took/.test(RS.timeText(fromSender)), 'the recipient did not take this trip');

  const c = RS.compare(est, [{ name: 'Via X', meters: 8100, sec: 1680 }], { vehicle: 'auto' }, T0);
  assert.equal(c.observedSec, null);
  assert.equal(c.timeText, 'Estimated travel time: 45 min (test route)');
  assert.equal(c.savingSec, 1680 - 2710, 'compared on the estimate');

  const p = RS.sharePayload(Object.assign({}, est, { testData: false }), {}, T0);   // an estimate that isn't test data (test routes aren't shared)
  assert.equal(p.travelSec, null, 'an estimate is not sent as a recorded time');
  assert.equal(p.estSec, 2710);
  assert.match(RS.shareText(p), /Estimated travel time: 45 min/);
  assert.doesNotMatch(RS.shareText(p), /Recorded travel time/);
  assert.match(RS.shareText(RS.sharePayload(mine, {}, T0)), /Recorded travel time: 11 min/);
});

test('test routes are labelled "Test route (not recorded)" and genuine recordings keep "Personally recorded"', () => {
  const test = saved({ testData: true, trips: [{ at: T0, travelSec: 599, estimated: true }] });
  assert.equal(RS.status(test, T0), 'test');
  assert.equal(RS.STATUS.test.label, 'Test route (not recorded)');
  // genuine routes never get the test label
  assert.equal(RS.status(saved(), T0), 'personal', 'a GPS recording stays "Personally recorded"');
  assert.equal(RS.STATUS.personal.label, 'Personally recorded');
  assert.equal(RS.status(saved({ trips: [0, 1, 2].map(d => ({ at: T0 + d * 864e5, travelSec: 560 })) }), T0 + 3 * 864e5), 'repeated');
  assert.equal(RS.status(saved({ origin: 'shared', trips: [{ at: T0, travelSec: 560, by: 'sender' }] }), T0), 'shared', 'a shared copy stays "Shared with you"');
  for (const notTest of [undefined, false, 'true', 1, null]) assert.notEqual(RS.status(saved({ testData: notTest }), T0), 'test', 'only testData === true marks test data: ' + notTest);
  assert.equal(RS.status(saved({ origin: 'shared', testData: true }), T0), 'shared', 'a shared copy is never relabelled as a test route');
  assert.equal(RS.status(Object.assign({}, test, { unavailableUntil: T0 + 864e5 }), T0), 'unavailable', '"Not passable now" still shows on a test route');
  // the test label is used by test data only
  assert.deepEqual(Object.entries(RS.STATUS).filter(([, v]) => /test/i.test(v.label)).map(([k]) => k), ['test']);
  // test routes are never shared (a link would show them as somebody's recording)
  assert.equal(RS.canShare(test), false);
  assert.equal(RS.canShare(saved()), true);
  assert.equal(RS.canShare(saved({ origin: 'shared' })), false);
  assert.throws(() => RS.sharePayload(test, {}, T0), /test routes are not shared/);
  assert.equal(RS.sharePayload(saved(), {}, T0).status, 'personal');
});

// ---------------------------------------------------------------- demo routes (sample data included with the app)
const DEMOS = require(path.join(__dirname, '..', '..', 'www', 'js', 'demo-routes.js'));
const demoOf = (src, extra = {}) => Object.assign({
  id: src.id, origin: 'demo', demo: true, name: src.name, description: src.description, from: src.from, to: src.to, poly: src.poly,
  distanceM: src.distanceM, vehicle: src.vehicle, addedAt: T0, trips: [{ at: T0, travelSec: src.estSec, estimated: true }], check: null, shares: [],
}, extra);

test('demo routes: 3 real road routes with a name, ends, distance, estimate and description; no recorded time', () => {
  assert.equal(DEMOS.length, 3);
  assert.equal(new Set(DEMOS.map(d => d.id)).size, 3);
  for (const d of DEMOS){
    assert.match(d.id, /^demo-/);
    assert.ok(d.name.length > 5 && d.name.length <= 60 && d.description.length > 20, d.id);
    assert.ok(d.from.label && d.to.label, d.id);
    assert.ok(['two-wheeler', 'three-wheeler', 'car'].includes(d.vehicle), d.id);
    assert.ok(Number.isInteger(d.estSec) && d.estSec > 60, d.id);
    assert.equal(d.travelSec, undefined, 'no recorded time: there is no genuine recorded sample');
    const path = RS.decode(d.poly);
    assert.ok(path.length > 20, d.id);
    assert.ok(path.every(p => p.lat > 12.8 && p.lat < 13.1 && p.lng > 77.4 && p.lng < 77.8), 'in Bengaluru: ' + d.id);
    assert.ok(Math.abs(RS.pathLength(path) - d.distanceM) / d.distanceM < 0.05, 'distance matches the path: ' + d.id);
    assert.ok(RS.dist(path[0], d.from) < 5 && RS.dist(path[path.length - 1], d.to) < 5, 'ends at the path ends: ' + d.id);
  }
});

test('demo routes are always labelled "DEMO ROUTE – NOT PERSONALLY RECORDED", never as a recording', () => {
  const r = demoOf(DEMOS[0]);
  assert.equal(RS.STATUS.demo.label, 'DEMO ROUTE – NOT PERSONALLY RECORDED');
  assert.equal(RS.status(r, T0), 'demo');
  assert.equal(RS.status(Object.assign({}, r, { unavailableUntil: T0 + 864e5 }), T0), 'demo', 'still a demo when marked not passable');
  assert.ok(RS.warningsFor(Object.assign({}, r, { unavailableUntil: T0 + 864e5 }), null, T0).includes('unavailable'), '…and the not-passable note still applies');
  assert.equal(RS.compare(Object.assign({}, r, { unavailableUntil: T0 + 864e5 }), [], null, T0).suitable, false);
  assert.equal(RS.timeKind(r), 'estimated');
  assert.equal(RS.timeText(r), 'Estimated travel time: ' + RS.mins(DEMOS[0].estSec) + ' (demo route)');
  assert.equal(RS.observedSec(r), null, 'no recorded time');
  // three trips that are estimates never make it "Travelled repeatedly"; only route.demo === true makes a demo
  assert.equal(RS.status(demoOf(DEMOS[0], { trips: [1, 2, 3].map(i => ({ at: T0, travelSec: 900, estimated: true })) }), T0), 'demo');
  assert.equal(RS.status(saved({ demo: 'yes' }), T0), 'personal');
  assert.equal(RS.status(saved({ name: 'DEMO ROUTE – my own' }), T0), 'personal', 'a name alone never makes a saved route a demo');
});

test('sharing a demo route: the link says it is a demo (status and name), with no recorded time or month', () => {
  const r = demoOf(DEMOS[1], { recordedAt: T0 });
  assert.equal(RS.canShare(r), true);
  const p = RS.sharePayload(r, { hideEnds: true, expiryDays: 1 }, T0);
  assert.equal(p.status, 'demo');
  assert.ok(p.name.startsWith('DEMO ROUTE – ') && p.name.length <= 60, p.name);
  assert.equal(RS.demoName('DEMO ROUTE – Sample'), 'DEMO ROUTE – Sample', 'the prefix is not doubled');
  assert.equal(RS.demoName('DEMO ROUTE - Koramangala'), 'DEMO ROUTE – Koramangala');
  assert.equal(p.travelSec, null);
  assert.equal(p.estSec, DEMOS[1].estSec);
  assert.equal(p.recordedMonth, null);
  assert.equal(p.expiryDays, 1);
  assert.ok(p.endsHidden);
  assert.ok(RS.isDemoShare(p));
  assert.ok(RS.isDemoShare({ status: 'personal', name: p.name }), 'still a demo where the server only kept "personal"');
  assert.ok(!RS.isDemoShare(RS.sharePayload(saved(), {}, T0)));
  const text = RS.shareText(p, 'https://example.invalid/route#x');
  assert.match(text, /^DEMO ROUTE – NOT PERSONALLY RECORDED\n/);
  assert.match(text, /Status: DEMO ROUTE – NOT PERSONALLY RECORDED/);
  assert.match(text, /Estimated travel time: /);
  assert.doesNotMatch(text, /Recorded travel time|Personally recorded/);
  // copies of shared routes (demo or not) are never shared on
  assert.equal(RS.canShare(Object.assign({}, r, { origin: 'shared' })), false);
  assert.throws(() => RS.sharePayload(saved({ origin: 'shared' }), {}, T0), /not shared/);
});
