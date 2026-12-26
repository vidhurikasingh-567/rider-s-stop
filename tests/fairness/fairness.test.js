// Rules tests for www/js/fairness.js (driver ratings, fair fares, complaints). No browser needed.
//   node --test tests/fairness/
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../../www/js/fairness.js');
const D = require('../../www/js/fairness-demo.js');

const DAY = 86400000, HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 26, 12);         // fixed "now"
const cfg = F.config();
const ADMIN = { role: 'admin', id: 'admin-1' };

// a store with one rated ride per entry of `stars` for `driver`, each by a different passenger,
// one day apart, created oldest first (as real ratings arrive)
function withRatings(stars, driver = 'd1', opts = {}){
  const s = F.emptyStore();
  stars.map((st, i) => [st, i]).reverse().forEach(([st, i]) => {
    const at = T0 - (opts.ageDays != null ? opts.ageDays : (1 + i)) * DAY - i * 60000;
    const p = (opts.passenger || 'p') + i;
    // give each passenger an earlier completed ride so "first ride" doesn't apply
    F.recordRide(s, { passengerId: p, driverId: 'other', status: 'completed' }, at - 10 * DAY);
    const ride = F.recordRide(s, { passengerId: p, driverId: driver, status: 'completed' }, at);
    const r = F.rateRide(s, { rideId: ride.id, passengerId: p, stars: st }, at, cfg);
    assert.ok(r.ok, 'seed rating ' + JSON.stringify(r));
  });
  return s;
}
const repeat = (v, n) => Array(n).fill(v);

// ================================================================== driver rating
test('rating calculation: average of valid ratings, shown to 1 decimal', () => {
  const s = withRatings([5, 4, 4, 5, 3, 5, 4, 5, 5, 4]);
  const sum = F.driverSummary(s, 'd1', T0, cfg);
  assert.equal(sum.validCount, 10);
  assert.equal(sum.average, 4.4);
  assert.equal(sum.display, 4.4);
});

test('minimum 10 valid ratings before any rating-based consequence', () => {
  const nine = F.driverSummary(withRatings(repeat(1, 9)), 'd1', T0, cfg);
  assert.equal(nine.validCount, 9);
  assert.equal(nine.status, 'not-enough-ratings');
  assert.equal(nine.enoughRatings, false);
  assert.equal(nine.inDiscountBand, false);
  const ten = F.driverSummary(withRatings([1, 1, 1, 1, 1, 1, 1, 1, 1, 2]), 'd1', T0, cfg);
  assert.equal(ten.enoughRatings, true);
  assert.equal(ten.status, 'admin-review');
});

test('a single low rating never penalises a driver', () => {
  const one = F.driverSummary(withRatings([1]), 'd1', T0, cfg);
  assert.equal(one.status, 'not-enough-ratings');
  assert.equal(F.fareQuote(100, one, cfg).discount, 0);
  const s = withRatings([1]);
  assert.equal(F.driverAction(s, 'd1', 'suspension', 'one bad rating', ADMIN, T0, cfg).error, 'not-eligible-for-suspension');
});

test('thresholds: each band, including the edges', () => {
  const band = avgStars => F.driverSummary(withRatings(avgStars), 'd1', T0, cfg).status;
  assert.equal(band([5, 5, 5, 5, 5, 4, 4, 4, 4, 4]), 'normal');            // 4.5
  assert.equal(band([5, 5, 5, 5, 4, 4, 4, 4, 4, 4]), 'monitor');           // 4.4
  assert.equal(band(repeat(4, 10)), 'monitor');                            // 4.0
  assert.equal(band([4, 4, 4, 4, 4, 4, 4, 4, 4, 3]), 'warning');           // 3.9
  assert.equal(band([4, 4, 4, 4, 4, 3, 3, 3, 3, 3]), 'warning');           // 3.5
  assert.equal(band([4, 4, 4, 4, 3, 3, 3, 3, 3, 3]), 'review-discount');   // 3.4
  assert.equal(band(repeat(3, 10)), 'review-discount');                    // 3.0
  assert.equal(band([3, 3, 3, 3, 3, 3, 3, 3, 3, 2]), 'admin-review');      // 2.9
});

test('thresholds are configurable', () => {
  const strict = F.config({ minValidRatings: 3, bands: [{ min: 4.8, status: 'normal', label: 'N' }, { min: 0, status: 'admin-review', label: 'A' }] });
  const s = withRatings([5, 5, 4]);
  assert.equal(F.driverSummary(s, 'd1', T0, strict).status, 'admin-review');
  assert.equal(F.driverSummary(s, 'd1', T0, cfg).status, 'not-enough-ratings');
});

test('rolling window: newest 50 valid ratings, none older than 180 days', () => {
  const s = withRatings(repeat(5, 55));                                    // 55 ratings: only the newest 50 count
  assert.equal(F.driverSummary(s, 'd1', T0, cfg).validCount, 50);
  const old = withRatings(repeat(1, 12), 'd1', { ageDays: 200 });          // all older than 180 days
  const sum = F.driverSummary(old, 'd1', T0, cfg);
  assert.equal(sum.validCount, 0);
  assert.equal(sum.status, 'not-enough-ratings');
  // the demo data: Ramesh has 10 three-star ratings older than 180 days that no longer count
  const demo = D.seed(T0);
  const ramesh = F.driverSummary(demo, 'driver1', T0, cfg);
  assert.equal(ramesh.validCount, 50);
  assert.equal(ramesh.display, 4.9);
});

test('only the passenger of a completed ride can rate, once per ride', () => {
  const s = F.emptyStore();
  const done = F.recordRide(s, { passengerId: 'p1', driverId: 'd1', status: 'completed' }, T0);
  const cancelled = F.recordRide(s, { passengerId: 'p1', driverId: 'd1', status: 'cancelled' }, T0);
  assert.equal(F.rateRide(s, { rideId: 'nope', passengerId: 'p1', stars: 5 }, T0, cfg).error, 'no-ride');
  assert.equal(F.rateRide(s, { rideId: done.id, passengerId: 'p2', stars: 1 }, T0, cfg).error, 'not-your-ride');
  assert.equal(F.rateRide(s, { rideId: cancelled.id, passengerId: 'p1', stars: 1 }, T0, cfg).error, 'ride-not-completed');
  assert.equal(F.rateRide(s, { rideId: done.id, passengerId: 'p1', stars: 6 }, T0, cfg).error, 'invalid-stars');
  assert.equal(F.rateRide(s, { rideId: done.id, passengerId: 'p1', stars: 2.5 }, T0, cfg).error, 'invalid-stars');
  assert.ok(F.rateRide(s, { rideId: done.id, passengerId: 'p1', stars: 4 }, T0, cfg).ok);
  assert.equal(s.ratings.length, 1);
  const early = F.recordRide(s, { passengerId: 'p1', driverId: 'd1', status: 'ended-early' }, T0);
  assert.ok(F.rateRide(s, { rideId: early.id, passengerId: 'p1', stars: 3 }, T0, cfg).ok, 'a ride that started and ended early can be rated');
});

test('duplicates: a second rating is a change, allowed once within 24 hours, then locked', () => {
  const s = F.emptyStore();
  F.recordRide(s, { passengerId: 'p1', driverId: 'x', status: 'completed' }, T0 - 30 * DAY);
  const ride = F.recordRide(s, { passengerId: 'p1', driverId: 'd1', status: 'completed' }, T0);
  assert.ok(F.rateRide(s, { rideId: ride.id, passengerId: 'p1', stars: 2 }, T0, cfg).ok);
  assert.equal(F.canChangeRating(s, ride.id, T0 + HOUR, cfg), true);
  const ch = F.rateRide(s, { rideId: ride.id, passengerId: 'p1', stars: 4 }, T0 + HOUR, cfg);
  assert.ok(ch.ok && ch.changed);
  assert.equal(s.ratings.length, 1, 'still one rating for the ride');
  assert.equal(s.ratings[0].stars, 4);
  assert.equal(F.rateRide(s, { rideId: ride.id, passengerId: 'p1', stars: 1 }, T0 + 2 * HOUR, cfg).error, 'rating-locked');
  // a change after 24 hours is refused
  const r2 = F.recordRide(s, { passengerId: 'p1', driverId: 'd2', status: 'completed' }, T0);
  F.rateRide(s, { rideId: r2.id, passengerId: 'p1', stars: 5 }, T0, cfg);
  assert.equal(F.rateRide(s, { rideId: r2.id, passengerId: 'p1', stars: 1 }, T0 + 25 * HOUR, cfg).error, 'rating-locked');
  assert.ok(s.audit.some(a => a.action === 'rating-changed'), 'changes are audited');
});

test('suspicious: one passenger giving low ratings to 3 different drivers in 7 days is flagged, not counted', () => {
  const s = withRatings(repeat(5, 10), 'd3');                                // d3 has 10 good ratings
  F.recordRide(s, { passengerId: 'bad', driverId: 'z', status: 'completed' }, T0 - 20 * DAY);
  ['d1', 'd2', 'd3'].forEach((d, i) => {
    const ride = F.recordRide(s, { passengerId: 'bad', driverId: d, status: 'completed' }, T0 - (3 - i) * DAY);
    F.rateRide(s, { rideId: ride.id, passengerId: 'bad', stars: 1 }, T0 - (3 - i) * DAY, cfg);
  });
  const third = s.ratings.find(r => r.passengerId === 'bad' && r.driverId === 'd3');
  assert.equal(third.moderation, 'flagged');
  assert.ok(third.flags.includes('passenger-low-burst'));
  const sum = F.driverSummary(s, 'd3', T0, cfg);
  assert.equal(sum.validCount, 10, 'flagged rating not counted');
  assert.equal(sum.average, 5);
  assert.equal(sum.flaggedCount, 1);
  assert.ok(s.audit.some(a => a.action === 'rating-flagged'), 'flag is audited');
});

test('suspicious: a burst of low ratings for one driver, and a low rating on a first ride, are flagged', () => {
  const s = withRatings(repeat(5, 10));
  for (let i = 0; i < 4; i++){
    F.recordRide(s, { passengerId: 'q' + i, driverId: 'z', status: 'completed' }, T0 - 40 * DAY);
    const ride = F.recordRide(s, { passengerId: 'q' + i, driverId: 'd1', status: 'completed' }, T0 - i * HOUR);
    F.rateRide(s, { rideId: ride.id, passengerId: 'q' + i, stars: 1 }, T0 - i * HOUR, cfg);
  }
  assert.ok(s.ratings.some(r => r.flags.includes('driver-low-burst')));
  const n = F.emptyStore();
  const ride = F.recordRide(n, { passengerId: 'new', driverId: 'd1', status: 'completed' }, T0);
  const r = F.rateRide(n, { rideId: ride.id, passengerId: 'new', stars: 1 }, T0, cfg);
  assert.deepEqual(r.rating.flags, ['new-account']);
});

test('a negative rating is never rejected automatically; genuine low ratings count', () => {
  const s = withRatings([1, 2, 1, 2, 1, 2, 1, 2, 1, 2], 'd1');            // 10 different, established passengers, spread out
  assert.ok(s.ratings.every(r => r.moderation !== 'rejected'));
  const sum = F.driverSummary(s, 'd1', T0, cfg);
  assert.equal(sum.validCount, 10);
  assert.equal(sum.status, 'admin-review');
});

test('admin review of a flagged rating: approve makes it count, reject removes it, both audited', () => {
  const s = F.emptyStore();
  const ride = F.recordRide(s, { passengerId: 'new', driverId: 'd1', status: 'completed' }, T0);
  const { rating } = F.rateRide(s, { rideId: ride.id, passengerId: 'new', stars: 1 }, T0, cfg);
  assert.equal(F.validRatings(s, 'd1', T0, cfg).length, 0);
  assert.throws(() => F.reviewRating(s, rating.id, 'approve', '', { role: 'driver', id: 'd1' }, T0), /authorised admin/);
  F.reviewRating(s, rating.id, 'approve', 'checked ride record', ADMIN, T0);
  assert.equal(F.validRatings(s, 'd1', T0, cfg).length, 1);
  F.reviewRating(s, rating.id, 'reject', 'duplicate account', ADMIN, T0);
  assert.equal(F.validRatings(s, 'd1', T0, cfg).length, 0);
  assert.deepEqual(s.audit.filter(a => a.actor.role === 'admin').map(a => a.action), ['rating-approved', 'rating-rejected']);
});

test('driver appeal: a driver can dispute their own rating once; an accepted dispute removes it', () => {
  const s = withRatings([1, 5, 5, 5, 5, 5, 5, 5, 5, 5]);
  const low = s.ratings.find(r => r.stars === 1);
  assert.equal(F.appeal(s, { kind: 'rating', targetId: low.id, by: { role: 'driver', id: 'd2' }, reason: 'not mine' }, T0).error, 'not-allowed');
  assert.equal(F.appeal(s, { kind: 'rating', targetId: low.id, by: { role: 'driver', id: 'd1' }, reason: '' }, T0).error, 'reason-required');
  const a = F.appeal(s, { kind: 'rating', targetId: low.id, by: { role: 'driver', id: 'd1' }, reason: 'Rider was not on this ride' }, T0);
  assert.ok(a.ok);
  assert.equal(F.appeal(s, { kind: 'rating', targetId: low.id, by: { role: 'driver', id: 'd1' }, reason: 'again' }, T0).error, 'already-appealed');
  assert.equal(F.reviewAppeal(s, a.appeal.id, 'accepted', '', ADMIN, T0).error, 'note-required');
  assert.ok(F.reviewAppeal(s, a.appeal.id, 'accepted', 'GPS shows a different rider', ADMIN, T0).ok);
  assert.equal(low.moderation, 'rejected');
  assert.equal(F.driverSummary(s, 'd1', T0, cfg).validCount, 9);
  assert.equal(F.reviewAppeal(s, a.appeal.id, 'declined', 'x', ADMIN, T0).error, 'already-decided');
});

test('suspension: never from ratings alone in the warning band; allowed after review for < 3.0 or verified complaints; reversible', () => {
  const warn = withRatings([4, 4, 4, 4, 4, 3, 3, 3, 3, 3]);               // 3.5
  assert.equal(F.driverAction(warn, 'd1', 'suspension', 'low rating', ADMIN, T0, cfg).error, 'not-eligible-for-suspension');
  const low = withRatings(repeat(2, 10));                                  // 2.0
  assert.equal(F.driverAction(low, 'd1', 'suspension', '', ADMIN, T0, cfg).error, 'reason-required');
  assert.throws(() => F.driverAction(low, 'd1', 'suspension', 'x', { role: 'passenger', id: 'p' }, T0, cfg));
  assert.ok(F.driverAction(low, 'd1', 'suspension', 'Reviewed 10 ratings and 2 complaints', ADMIN, T0, cfg).ok);
  assert.equal(F.driverSummary(low, 'd1', T0, cfg).suspended, true);
  F.driverAction(low, 'd1', 'reinstatement', 'Completed retraining', ADMIN, T0 + DAY, cfg);
  assert.equal(F.driverSummary(low, 'd1', T0 + DAY, cfg).suspended, false);
  // one verified serious complaint is enough for an admin to suspend, regardless of rating
  const s = withRatings(repeat(5, 10));
  const ride = F.recordRide(s, { passengerId: 'p0', driverId: 'd1', status: 'completed' }, T0);
  const c = F.fileComplaint(s, { rideId: ride.id, passengerId: 'p0', category: 'harassment', description: 'x' }, T0, cfg).complaint;
  assert.equal(F.driverAction(s, 'd1', 'suspension', 'harassment', ADMIN, T0, cfg).error, 'not-eligible-for-suspension');
  F.reviewComplaint(s, c.id, 'verified', 'Confirmed with the in-ride audio note', ADMIN, T0);
  assert.ok(F.driverAction(s, 'd1', 'suspension', 'Verified harassment complaint', ADMIN, T0, cfg).ok);
});

test('driver can appeal a suspension; an accepted appeal lifts it', () => {
  const s = withRatings(repeat(2, 10));
  const act = F.driverAction(s, 'd1', 'suspension', 'Reviewed', ADMIN, T0, cfg).action;
  const ap = F.appeal(s, { kind: 'driver-action', targetId: act.id, by: { role: 'driver', id: 'd1' }, reason: 'Ratings came from one group' }, T0);
  assert.ok(ap.ok);
  F.reviewAppeal(s, ap.appeal.id, 'accepted', 'Ratings confirmed as coordinated', ADMIN, T0);
  assert.equal(F.driverSummary(s, 'd1', T0, cfg).suspended, false);
});

test('driver view hides who rated or complained', () => {
  const s = D.seed(T0);
  const v = F.driverView(s, 'manoj', T0, cfg);
  const text = JSON.stringify(v);
  assert.ok(v.feedback.length > 0 && v.complaints.length === 3);
  assert.ok(!/passengerId|demo-p\d/.test(text), 'no passenger ids in the driver view');
  assert.ok(!/description/.test(JSON.stringify(v.complaints)), 'complaint text is not shown to the driver');
});

// ================================================================== fares
test('fare: normal fare when not eligible, and the driver payout always equals the normal fare', () => {
  const good = F.driverSummary(withRatings(repeat(5, 10)), 'd1', T0, cfg);
  const q = F.fareQuote(142, good, cfg);
  assert.deepEqual([q.normal, q.discount, q.payable, q.driverPayout, q.platformFunded, q.eligible], [142, 0, 142, 142, 0, false]);
});

test('fare: discount only with enough ratings, in the 3.0–3.49 band, and admin-verified', () => {
  const s = withRatings([4, 4, 4, 4, 3, 3, 3, 3, 3, 3]);                  // 3.4
  const before = F.fareQuote(142, F.driverSummary(s, 'd1', T0, cfg), cfg);
  assert.equal(before.discount, 0, 'no discount before verification');
  assert.equal(before.reason, 'not-verified');
  assert.ok(F.driverAction(s, 'd1', 'discount-verified', 'Checked 10 ratings', ADMIN, T0, cfg).ok);
  const q = F.fareQuote(142, F.driverSummary(s, 'd1', T0, cfg), cfg);
  assert.deepEqual([q.normal, q.discount, q.payable, q.driverPayout, q.platformFunded, q.eligible], [142, 14, 128, 142, 14, true]);
  // a driver in the warning band (3.5) is never discounted, even if someone tries to verify it
  const w = withRatings([4, 4, 4, 4, 4, 3, 3, 3, 3, 3]);
  assert.equal(F.driverAction(w, 'd1', 'discount-verified', 'x', ADMIN, T0, cfg).error, 'not-in-discount-band');
  assert.equal(F.fareQuote(142, F.driverSummary(w, 'd1', T0, cfg), cfg).discount, 0);
  // below 3.0: admin review, not a discount
  const low = withRatings(repeat(2, 10));
  assert.equal(F.fareQuote(142, F.driverSummary(low, 'd1', T0, cfg), cfg).discount, 0);
  // too few ratings: no discount even in the band
  const few = withRatings([3, 3, 4]);
  assert.equal(F.fareQuote(142, F.driverSummary(few, 'd1', T0, cfg), cfg).reason, 'too-few-ratings');
});

test('fare: discount is capped at ₹30 and configurable', () => {
  const s = withRatings(repeat(3, 10));
  F.driverAction(s, 'd1', 'discount-verified', 'Checked', ADMIN, T0, cfg);
  const sum = F.driverSummary(s, 'd1', T0, cfg);
  const big = F.fareQuote(900, sum, cfg);
  assert.deepEqual([big.discount, big.payable, big.driverPayout, big.platformFunded], [30, 870, 900, 30]);
  const small = F.fareQuote(40, sum, cfg);
  assert.deepEqual([small.discount, small.payable, small.driverPayout], [4, 36, 40]);
  const five = F.fareQuote(900, sum, F.config({ discount: { percent: 5, maxRupees: 20 } }));
  assert.equal(five.discount, 20);
});

test('fare: normal fare whenever eligibility can’t be verified', () => {
  const s = withRatings(repeat(3, 10));
  F.driverAction(s, 'd1', 'discount-verified', 'Checked', ADMIN, T0, cfg);
  const sum = F.driverSummary(s, 'd1', T0, cfg);
  assert.equal(F.fareQuote(142, null, cfg).payable, 142, 'no summary');
  assert.equal(F.fareQuote(142, undefined, cfg).reason, 'unverified');
  assert.equal(F.fareQuote(142, Object.assign({}, sum, { suspended: true }), cfg).discount, 0, 'suspended');
  assert.equal(F.fareQuote(142, { broken: true }, cfg).discount, 0, 'garbled data');
  assert.equal(F.fareQuote(NaN, sum, cfg).discount, 0, 'no fare');
  F.driverAction(s, 'd1', 'discount-revoked', 'Ratings improved', ADMIN, T0, cfg);
  assert.equal(F.fareQuote(142, F.driverSummary(s, 'd1', T0, cfg), cfg).discount, 0, 'revoked');
});

test('demo data: Manoj is 3.3 from 14 demo ratings with a verified, platform-funded discount', () => {
  const s = D.seed(T0);
  const m = F.driverSummary(s, 'manoj', T0, cfg);
  assert.equal(m.display, 3.3);
  assert.equal(m.validCount, 14);
  assert.equal(m.discountVerified, true);
  assert.ok(s.ratings.every(r => r.demo), 'every seeded rating is labelled demo');
  assert.ok(s.complaints.every(c => c.demo));
  const q = F.fareQuote(142, m, cfg);
  assert.deepEqual([q.payable, q.driverPayout, q.platformFunded], [128, 142, 14]);
  for (const id of ['driver1', 'driver2', 'driver3', 'driver4', 'imran', 'kavya'])
    assert.equal(F.fareQuote(142, F.driverSummary(s, id, T0, cfg), cfg).discount, 0, id + ' pays the normal fare');
});

// ================================================================== complaints
function complaintStore(){
  const s = F.emptyStore();
  const rides = ['d1', 'd2', 'd3', 'd4'].map((d, i) => F.recordRide(s, { passengerId: 'p1', driverId: d, status: 'completed' }, T0 - (10 - i) * DAY));
  return { s, rides };
}

test('complaint submission: own ride only, valid category, no duplicate per ride and category, audited', () => {
  const { s, rides } = complaintStore();
  assert.equal(F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p2', category: 'rude' }, T0, cfg).error, 'not-your-ride');
  assert.equal(F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'nonsense' }, T0, cfg).error, 'invalid-category');
  const ok = F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'rude', description: 'Shouted at me',
    evidence: { name: 'photo.jpg', type: 'image/jpeg', size: 2048 } }, T0, cfg);
  assert.ok(ok.ok);
  assert.equal(ok.complaint.status, 'pending');
  assert.equal(ok.complaint.evidence.name, 'photo.jpg');
  assert.equal(F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'rude' }, T0, cfg).error, 'duplicate');
  assert.ok(F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'extra-fare' }, T0, cfg).ok, 'another problem on the same ride');
  assert.equal(s.audit.filter(a => a.action === 'complaint-filed').length, 2);
});

test('complaint status updates need an admin, and rejections need a note', () => {
  const { s, rides } = complaintStore();
  const c = F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'rude' }, T0, cfg).complaint;
  assert.throws(() => F.reviewComplaint(s, c.id, 'verified', 'x', { role: 'driver', id: 'd1' }, T0), /authorised admin/);
  assert.equal(F.reviewComplaint(s, c.id, 'rejected', '', ADMIN, T0).error, 'note-required');
  assert.equal(F.reviewComplaint(s, c.id, 'deleted', 'x', ADMIN, T0).error, 'invalid-decision');
  F.reviewComplaint(s, c.id, 'under-review', '', ADMIN, T0);
  F.reviewComplaint(s, c.id, 'verified', 'Trip log matches', ADMIN, T0 + HOUR);
  assert.equal(c.status, 'verified');
  assert.deepEqual(c.decisions.map(d => d.status), ['under-review', 'verified']);
});

test('complaint history: totals by outcome, type and recent period', () => {
  const { s, rides } = complaintStore();
  const ids = rides.map((r, i) => F.fileComplaint(s, { rideId: r.id, passengerId: 'p1', category: i % 2 ? 'rude' : 'extra-fare' }, r.endedAt + HOUR, cfg).complaint.id);
  F.reviewComplaint(s, ids[0], 'verified', 'ok', ADMIN, T0);
  F.reviewComplaint(s, ids[1], 'unsubstantiated', 'No evidence', ADMIN, T0);
  F.reviewComplaint(s, ids[2], 'rejected', 'Ride record contradicts it', ADMIN, T0);
  const h = F.passengerHistory(s, 'p1', T0, cfg);
  assert.deepEqual([h.total, h.verified, h.unsubstantiated, h.rejected, h.open, h.recent], [4, 1, 1, 1, 1, 4]);
  assert.deepEqual(h.byCategory, { 'extra-fare': 2, 'rude': 2 });
  assert.equal(h.outcomes.length, 4);
});

test('suspicious repeated complaints: different drivers in 7 days, and similar wording, are signals for review only', () => {
  const s = F.emptyStore();
  const text = 'The driver was very rude to me and refused to follow the route I asked for';
  const out = ['d1', 'd2', 'd3'].map((d, i) => {
    const ride = F.recordRide(s, { passengerId: 'p1', driverId: d, status: 'completed' }, T0 - (5 - i) * DAY);
    return F.fileComplaint(s, { rideId: ride.id, passengerId: 'p1', category: 'rude', description: text }, T0 - (5 - i) * DAY, cfg).complaint;
  });
  assert.deepEqual(out[0].signals, []);
  assert.deepEqual(out[1].signals, ['similar-wording']);
  assert.deepEqual(out[2].signals.sort(), ['different-drivers', 'similar-wording']);
  assert.ok(out.every(c => c.status === 'pending'), 'still pending review, never auto-rejected');
  assert.equal(F.passengerHistory(s, 'p1', T0, cfg).trust, 'admin-review');
  assert.ok(F.similarity(text, text.toUpperCase()) === 1 && F.similarity('short one', 'short one') === 0, 'very short texts are not compared');
});

test('no automatic punishment from complaint count', () => {
  const s = F.emptyStore();
  for (let i = 0; i < 6; i++){                                          // 6 complaints in 30 days, against the same driver, different wording
    const ride = F.recordRide(s, { passengerId: 'p1', driverId: 'd1', status: 'completed' }, T0 - (25 - i * 4) * DAY);
    F.fileComplaint(s, { rideId: ride.id, passengerId: 'p1', category: 'vehicle', description: 'complaint number ' + i + ' about seat belts and doors' + ' x'.repeat(i) }, T0 - (25 - i * 4) * DAY, cfg);
  }
  const h = F.passengerHistory(s, 'p1', T0, cfg);
  assert.equal(h.trust, 'monitoring', 'closer checking only');
  assert.ok(s.complaints.every(c => c.status === 'pending'), 'none rejected');
  assert.ok(!s.passengerActions.length, 'no restriction or warning was created');
  assert.equal(F.passengerAction(s, 'p1', 'restriction', 'Too many complaints', ADMIN, T0).error, 'no-confirmed-misuse');
  // a new genuine complaint is accepted as normal
  const ride = F.recordRide(s, { passengerId: 'p1', driverId: 'd9', status: 'completed' }, T0);
  assert.ok(F.fileComplaint(s, { rideId: ride.id, passengerId: 'p1', category: 'unsafe-driving' }, T0, cfg).ok);
  assert.ok(!('credibility' in h) && !('score' in h), 'there is no credibility score to lower');
});

test('restriction only after confirmed misuse, with appeal; passenger appeals of complaint decisions', () => {
  const { s, rides } = complaintStore();
  const c = F.fileComplaint(s, { rideId: rides[0].id, passengerId: 'p1', category: 'rude', description: 'x' }, T0, cfg).complaint;
  assert.equal(F.appeal(s, { kind: 'complaint', targetId: c.id, by: { role: 'passenger', id: 'p1' }, reason: 'why' }, T0).error, 'not-allowed', 'nothing decided yet');
  F.reviewComplaint(s, c.id, 'rejected', 'Ride record shows a different driver', ADMIN, T0);
  const ap = F.appeal(s, { kind: 'complaint', targetId: c.id, by: { role: 'passenger', id: 'p1' }, reason: 'The app showed the wrong driver' }, T0);
  assert.ok(ap.ok);
  F.reviewAppeal(s, ap.appeal.id, 'accepted', 'Driver swap confirmed', ADMIN, T0);
  assert.equal(c.status, 'under-review', 'reopened');
  const c2 = F.fileComplaint(s, { rideId: rides[1].id, passengerId: 'p1', category: 'rude', description: 'y' }, T0, cfg).complaint;
  F.reviewComplaint(s, c2.id, 'rejected', 'Confirmed false', ADMIN, T0);
  const r = F.passengerAction(s, 'p1', 'restriction', 'Confirmed false complaint', ADMIN, T0);
  assert.ok(r.ok);
  assert.equal(F.passengerHistory(s, 'p1', T0, cfg).trust, 'restricted');
  const pa = F.appeal(s, { kind: 'passenger-action', targetId: r.action.id, by: { role: 'passenger', id: 'p1' }, reason: 'I can explain' }, T0);
  F.reviewAppeal(s, pa.appeal.id, 'accepted', 'Explanation accepted', ADMIN, T0);
  assert.equal(F.passengerHistory(s, 'p1', T0, cfg).trust, 'normal', 'restriction lifted');
});

test('ratings and complaint records stay separate; every decision is in the audit trail', () => {
  const s = D.seed(T0);
  const before = F.driverSummary(s, 'manoj', T0, cfg);
  const c = s.complaints.find(x => x.driverId === 'manoj' && x.status === 'pending');
  F.reviewComplaint(s, c.id, 'verified', 'ok', ADMIN, T0);
  const after = F.driverSummary(s, 'manoj', T0, cfg);
  assert.equal(after.average, before.average, 'a complaint decision does not change the rating');
  const actions = s.audit.map(a => a.action);
  assert.ok(actions.includes('complaint-verified'));
  assert.ok(s.audit.every(a => a.at && a.actor && a.action));
});
