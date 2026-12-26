// Rider's Stop: driver ratings, fair fares and complaint monitoring (rules engine).
//
// DEMO STATUS: in this app the rules run on the phone, on demo data. They are written to have no
// dependence on the page or on browser storage, so the same file can later run on a server (for
// example the existing Cloudflare Worker). Real enforcement, real money and real admin decisions
// need that server, real sign-in and real driver accounts: a phone can be tampered with.
//
// The store is a plain object (see emptyStore). Every function that changes it adds an audit entry.
// Times are milliseconds since 1970 (Date.now()). Money is whole rupees.
(function (root, factory){
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RSFairness = api;
})(typeof self !== 'undefined' ? self : this, function (){
  'use strict';

  const DAY = 86400000, HOUR = 3600000;

  // ------------------------------------------------------------------ settings (all adjustable)
  const DEFAULTS = Object.freeze({
    minValidRatings: 10,                        // no rating-based consequence below this
    window: { maxRatings: 50, maxAgeDays: 180 }, // rolling average: newest 50 valid ratings, at most 180 days old
    // Bands, checked from the top. `consequences` only apply with enough valid ratings.
    bands: [
      { min: 4.5, status: 'normal',          label: 'Normal' },
      { min: 4.0, status: 'monitor',         label: 'Normal · monitoring' },
      { min: 3.5, status: 'warning',         label: 'Warning · closer monitoring' },
      { min: 3.0, status: 'review-discount', label: 'Admin review · discount after verification' },
      { min: 0,   status: 'admin-review',    label: 'Flagged for admin review' },
    ],
    discount: { percent: 10, maxRupees: 30, minAverage: 3.0, maxAverage: 3.49 },
    ratingChange: { maxChanges: 1, withinHours: 24 },
    suspicion: {
      lowStars: 2,                                       // 1–2 stars count as "low"
      passengerLowBurst: { count: 3, withinDays: 7 },    // one passenger: low ratings for 3+ different drivers in 7 days
      driverLowBurst: { count: 4, withinHours: 24 },     // one driver: 4+ low ratings from different passengers in 24 h
      newAccountMaxRides: 1,                             // a low rating on a passenger's first ride
    },
    complaints: {
      categories: ['unsafe-driving', 'rude', 'extra-fare', 'route', 'vehicle', 'harassment', 'other'],
      serious: ['unsafe-driving', 'harassment'],
      recentDays: 30,
      monitorCount: 3,                                   // 3+ complaints in 30 days: closer checking (never a penalty)
      differentDrivers: { count: 3, withinDays: 7 },
      similarWording: 0.8,                               // word overlap with an earlier complaint about another driver
      maxDescription: 1000,
    },
    suspension: { minVerifiedComplaints: 3 },            // or 1 verified serious complaint
  });

  const CATEGORY_LABELS = {
    'unsafe-driving': 'Unsafe driving', 'rude': 'Rude or abusive behaviour', 'extra-fare': 'Asked for extra fare or cash',
    'route': 'Wrong or unsafe route', 'vehicle': 'Vehicle condition', 'harassment': 'Harassment', 'other': 'Something else',
  };
  const FLAG_LABELS = {
    'passenger-low-burst': 'This passenger gave several low ratings to different drivers in a short time',
    'driver-low-burst': 'This driver received a burst of low ratings in a short time',
    'new-account': 'Low rating on the passenger’s first ride',
    'shared-device': 'Another account on the same device rated this driver',
  };
  const SIGNAL_LABELS = {
    'different-drivers': 'Several complaints about different drivers in a short time',
    'similar-wording': 'Wording is very similar to an earlier complaint about another driver',
  };

  function config(overrides){
    const c = JSON.parse(JSON.stringify(DEFAULTS));
    if (overrides) deepMerge(c, overrides);
    return c;
  }
  function deepMerge(t, s){
    for (const k of Object.keys(s)){
      if (s[k] && typeof s[k] === 'object' && !Array.isArray(s[k]) && t[k] && typeof t[k] === 'object') deepMerge(t[k], s[k]);
      else t[k] = s[k];
    }
    return t;
  }

  // ------------------------------------------------------------------ store
  function emptyStore(){
    return { version: 1, seq: 0, rides: [], ratings: [], complaints: [], appeals: [], driverActions: [], passengerActions: [], audit: [] };
  }
  function nextId(store, prefix){ store.seq = (store.seq || 0) + 1; return prefix + '-' + store.seq; }
  function audit(store, at, actor, action, subject, details){
    store.audit.push({ id: nextId(store, 'log'), at, actor: { role: actor.role, id: actor.id }, action, subject, details: details || null });
  }
  const fail = error => ({ ok: false, error });
  function requireAdmin(actor){
    // DEMO: the review page calls itself an admin. Real admin rights need real sign-in and a server.
    if (!actor || actor.role !== 'admin') throw new Error('Only an authorised admin can do this');
  }

  // ------------------------------------------------------------------ rides
  // status: 'completed' (reached the drop), 'ended-early' (started, stopped before the drop), 'cancelled'
  function recordRide(store, ride, now){
    const r = Object.assign({ id: nextId(store, 'ride'), status: 'completed', endedAt: now }, ride);
    store.rides.push(r);
    audit(store, now, { role: 'system', id: 'app' }, 'ride-' + r.status, r.id, { driverId: r.driverId });
    return r;
  }
  const rideTookPlace = r => !!r && (r.status === 'completed' || r.status === 'ended-early');

  // ------------------------------------------------------------------ ratings
  const isLow = (stars, cfg) => stars <= cfg.suspicion.lowStars;
  const counts = r => r.moderation === 'counted' || r.moderation === 'approved';

  function suspicionFlags(store, rating, now, cfg){
    const s = cfg.suspicion, flags = [];
    if (!isLow(rating.stars, cfg)) {
      if (rating.deviceId && store.ratings.some(o => o.id !== rating.id && o.driverId === rating.driverId
          && o.deviceId === rating.deviceId && o.passengerId !== rating.passengerId)) flags.push('shared-device');
      return flags;
    }
    const mineLow = store.ratings.filter(o => o.passengerId === rating.passengerId && isLow(o.stars, cfg)
      && Math.abs(now - o.createdAt) <= s.passengerLowBurst.withinDays * DAY);
    const drivers = new Set(mineLow.map(o => o.driverId).concat(rating.driverId));
    if (drivers.size >= s.passengerLowBurst.count) flags.push('passenger-low-burst');

    const driverLow = store.ratings.filter(o => o.driverId === rating.driverId && isLow(o.stars, cfg)
      && Math.abs(now - o.createdAt) <= s.driverLowBurst.withinHours * HOUR);
    const from = new Set(driverLow.map(o => o.passengerId).concat(rating.passengerId));
    if (from.size >= s.driverLowBurst.count) flags.push('driver-low-burst');

    const myRides = store.rides.filter(r => r.passengerId === rating.passengerId && rideTookPlace(r)).length;
    if (myRides <= s.newAccountMaxRides) flags.push('new-account');

    if (rating.deviceId && store.ratings.some(o => o.id !== rating.id && o.driverId === rating.driverId
        && o.deviceId === rating.deviceId && o.passengerId !== rating.passengerId)) flags.push('shared-device');
    return flags;
  }

  // One rating per ride that took place, only by that ride's passenger. A second call for the same
  // ride is a change: allowed `maxChanges` times within `withinHours` of the first rating.
  function rateRide(store, input, now, cfg){
    cfg = cfg || DEFAULTS;
    const ride = store.rides.find(r => r.id === input.rideId);
    if (!ride) return fail('no-ride');
    if (ride.passengerId !== input.passengerId) return fail('not-your-ride');
    if (!rideTookPlace(ride)) return fail('ride-not-completed');
    const stars = Number(input.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) return fail('invalid-stars');
    const comment = String(input.comment || '').slice(0, 1000);
    const actor = { role: 'passenger', id: input.passengerId };

    const existing = store.ratings.find(r => r.rideId === ride.id);
    if (existing){
      if (existing.changes >= cfg.ratingChange.maxChanges) return fail('rating-locked');
      if (now - existing.createdAt > cfg.ratingChange.withinHours * HOUR) return fail('rating-locked');
      if (existing.moderation === 'rejected') return fail('rating-locked');
      const before = existing.stars;
      existing.stars = stars; existing.comment = comment; existing.updatedAt = now; existing.changes += 1;
      if (existing.moderation === 'counted' || existing.moderation === 'flagged'){   // decided ratings stay decided
        existing.flags = suspicionFlags(store, existing, now, cfg);
        existing.moderation = existing.flags.length ? 'flagged' : 'counted';
      }
      audit(store, now, actor, 'rating-changed', existing.id, { from: before, to: stars, flags: existing.flags });
      return { ok: true, rating: existing, changed: true };
    }
    const rating = { id: nextId(store, 'rating'), rideId: ride.id, passengerId: ride.passengerId, driverId: ride.driverId,
      stars, comment, createdAt: now, updatedAt: now, changes: 0, deviceId: input.deviceId || null, demo: !!input.demo };
    rating.flags = suspicionFlags(store, rating, now, cfg);
    rating.moderation = rating.flags.length ? 'flagged' : 'counted';
    store.ratings.push(rating);
    audit(store, now, actor, rating.flags.length ? 'rating-flagged' : 'rating-added', rating.id,
      { driverId: rating.driverId, stars, flags: rating.flags });
    return { ok: true, rating };
  }

  function canChangeRating(store, rideId, now, cfg){
    cfg = cfg || DEFAULTS;
    const r = store.ratings.find(x => x.rideId === rideId);
    return !!r && r.moderation !== 'rejected' && r.changes < cfg.ratingChange.maxChanges
      && now - r.createdAt <= cfg.ratingChange.withinHours * HOUR;
  }

  // The ratings that count: approved or unflagged, at most maxAgeDays old, newest maxRatings.
  function validRatings(store, driverId, now, cfg){
    cfg = cfg || DEFAULTS;
    return store.ratings
      .filter(r => r.driverId === driverId && counts(r) && now - r.createdAt <= cfg.window.maxAgeDays * DAY)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cfg.window.maxRatings);
  }

  function activeAction(store, kindList, subjectKey, id, types, liftTypes){
    // the newest action of `types` that no later `liftTypes` action (or accepted appeal) has undone
    const list = store[kindList].filter(a => a[subjectKey] === id).sort((a, b) => a.at - b.at);
    let current = null;
    for (const a of list){
      if (types.includes(a.type) && !a.revoked) current = a;
      if (liftTypes.includes(a.type)) current = null;
    }
    return current && !current.revoked ? current : null;
  }

  function bandFor(avg, cfg){ return cfg.bands.find(b => avg >= b.min) || cfg.bands[cfg.bands.length - 1]; }

  function driverSummary(store, driverId, now, cfg){
    cfg = cfg || DEFAULTS;
    const valid = validRatings(store, driverId, now, cfg);
    const all = store.ratings.filter(r => r.driverId === driverId);
    const n = valid.length;
    const average = n ? Math.round(valid.reduce((s, r) => s + r.stars, 0) / n * 100) / 100 : null;
    const enough = n >= cfg.minValidRatings;
    const band = average == null ? null : bandFor(average, cfg);
    const suspension = activeAction(store, 'driverActions', 'driverId', driverId, ['suspension'], ['reinstatement']);
    const discountOk = activeAction(store, 'driverActions', 'driverId', driverId, ['discount-verified'], ['discount-revoked']);
    const warning = activeAction(store, 'driverActions', 'driverId', driverId, ['warning'], ['warning-cleared']);
    const inDiscountBand = enough && average != null
      && average >= cfg.discount.minAverage && average <= cfg.discount.maxAverage;
    return {
      driverId,
      average, display: average == null ? null : Math.round(average * 10) / 10,
      validCount: n,
      totalCount: all.length,
      flaggedCount: all.filter(r => r.moderation === 'flagged').length,
      enoughRatings: enough,
      status: enough ? band.status : 'not-enough-ratings',
      statusLabel: enough ? band.label : 'Too few ratings for any action (needs ' + cfg.minValidRatings + ')',
      inDiscountBand,
      discountVerified: !!discountOk && inDiscountBand,
      suspended: !!suspension,
      suspension: suspension || null,
      warning: warning || null,
    };
  }

  // ------------------------------------------------------------------ fares
  // The driver's payout is always the normal fare. A discount is paid by Riders Stop, only when the
  // driver is verified as eligible; anything missing or uncertain means the normal fare.
  function fareQuote(normalFare, summary, cfg){
    cfg = cfg || DEFAULTS;
    const normal = Number(normalFare);
    const plain = reason => ({ normal, discount: 0, payable: normal, driverPayout: normal, platformFunded: 0, eligible: false, reason });
    try{
      if (!Number.isFinite(normal) || normal <= 0) return plain('no-fare');
      if (!summary) return plain('unverified');
      if (summary.suspended) return plain('unverified');
      if (!summary.enoughRatings) return plain('too-few-ratings');
      if (!summary.inDiscountBand) return plain('not-in-discount-band');
      if (!summary.discountVerified) return plain('not-verified');
      const pct = Math.max(0, Number(cfg.discount.percent) || 0);
      const cap = Math.max(0, Number(cfg.discount.maxRupees) || 0);
      const discount = Math.min(cap, Math.round(normal * pct / 100), normal);
      if (!(discount > 0)) return plain('no-discount');
      return { normal, discount, payable: normal - discount, driverPayout: normal, platformFunded: discount, eligible: true, reason: 'verified-low-rating' };
    }catch(e){
      return plain('unverified');
    }
  }

  // ------------------------------------------------------------------ complaints
  function words(t){ return new Set(String(t || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ').split(/\s+/).filter(w => w.length > 2)); }
  function similarity(a, b){
    const A = words(a), B = words(b);
    if (A.size < 4 || B.size < 4) return 0;
    let both = 0; for (const w of A) if (B.has(w)) both++;
    return both / (A.size + B.size - both);
  }

  function complaintSignals(store, c, now, cfg){
    const k = cfg.complaints, signals = [];
    const mine = store.complaints.filter(o => o.passengerId === c.passengerId && o.id !== c.id);
    const recent = mine.filter(o => Math.abs(now - o.createdAt) <= k.differentDrivers.withinDays * DAY);
    const drivers = new Set(recent.map(o => o.driverId).concat(c.driverId));
    if (drivers.size >= k.differentDrivers.count) signals.push('different-drivers');
    if (mine.some(o => o.driverId !== c.driverId && similarity(o.description, c.description) >= k.similarWording)) signals.push('similar-wording');
    return signals;
  }

  // Every complaint goes to review. Signals only ask the reviewer to check more closely:
  // a complaint is never rejected, or its passenger marked, because of how many they have made.
  function fileComplaint(store, input, now, cfg){
    cfg = cfg || DEFAULTS;
    const ride = store.rides.find(r => r.id === input.rideId);
    if (!ride) return fail('no-ride');
    if (ride.passengerId !== input.passengerId) return fail('not-your-ride');
    if (!ride.driverId) return fail('no-driver');
    if (!cfg.complaints.categories.includes(input.category)) return fail('invalid-category');
    if (store.complaints.some(o => o.rideId === ride.id && o.category === input.category)) return fail('duplicate');
    const ev = input.evidence;
    const c = {
      id: nextId(store, 'complaint'), rideId: ride.id, passengerId: ride.passengerId, driverId: ride.driverId,
      category: input.category, description: String(input.description || '').slice(0, cfg.complaints.maxDescription),
      evidence: ev ? { name: String(ev.name || '').slice(0, 120), type: String(ev.type || '').slice(0, 60), size: Number(ev.size) || 0, kept: ev.kept || 'on-device' } : null,
      createdAt: now, status: 'pending', decisions: [], demo: !!input.demo,
    };
    c.signals = complaintSignals(store, c, now, cfg);
    store.complaints.push(c);
    audit(store, now, { role: 'passenger', id: c.passengerId }, 'complaint-filed', c.id,
      { driverId: c.driverId, category: c.category, signals: c.signals });
    return { ok: true, complaint: c };
  }

  function passengerHistory(store, passengerId, now, cfg){
    cfg = cfg || DEFAULTS;
    const list = store.complaints.filter(c => c.passengerId === passengerId);
    const byCategory = {};
    list.forEach(c => { byCategory[c.category] = (byCategory[c.category] || 0) + 1; });
    const open = ['pending', 'under-review', 'escalated'];
    const recent = list.filter(c => now - c.createdAt <= cfg.complaints.recentDays * DAY).length;
    const restriction = activeAction(store, 'passengerActions', 'passengerId', passengerId, ['restriction'], ['restriction-lifted']);
    const warning = activeAction(store, 'passengerActions', 'passengerId', passengerId, ['warning'], ['warning-cleared']);
    const signalled = list.some(c => open.includes(c.status) && c.signals.length);
    // Restricted only after an admin decision. Counts and signals only change how closely complaints are checked.
    const trust = restriction ? 'restricted' : signalled ? 'admin-review' : recent >= cfg.complaints.monitorCount ? 'monitoring' : 'normal';
    return {
      passengerId, total: list.length,
      verified: list.filter(c => c.status === 'verified').length,
      unsubstantiated: list.filter(c => c.status === 'unsubstantiated').length,
      rejected: list.filter(c => c.status === 'rejected').length,
      open: list.filter(c => open.includes(c.status)).length,
      recent, byCategory, trust,
      trustLabel: { normal: 'Normal: standard review', monitoring: 'Repeated complaints: closer checking',
        'admin-review': 'Pattern to check: admin review', restricted: 'Restricted after review' }[trust],
      restriction: restriction || null, warning: warning || null,
      outcomes: list.map(c => ({ id: c.id, category: c.category, status: c.status, at: c.createdAt })),
    };
  }

  // ------------------------------------------------------------------ admin decisions
  function reviewRating(store, ratingId, decision, note, actor, now){
    requireAdmin(actor);
    const r = store.ratings.find(x => x.id === ratingId);
    if (!r) return fail('no-rating');
    const to = { approve: 'approved', reject: 'rejected', escalate: 'escalated' }[decision];
    if (!to) return fail('invalid-decision');
    const from = r.moderation;
    r.moderation = to;
    audit(store, now, actor, 'rating-' + to, r.id, { from, note: note || '' });
    return { ok: true, rating: r };
  }

  const COMPLAINT_DECISIONS = ['under-review', 'verified', 'unsubstantiated', 'rejected', 'escalated'];
  function reviewComplaint(store, complaintId, status, note, actor, now){
    requireAdmin(actor);
    const c = store.complaints.find(x => x.id === complaintId);
    if (!c) return fail('no-complaint');
    if (!COMPLAINT_DECISIONS.includes(status)) return fail('invalid-decision');
    if ((status === 'unsubstantiated' || status === 'rejected') && !String(note || '').trim()) return fail('note-required');
    const from = c.status;
    c.status = status;
    c.decisions.push({ at: now, by: actor.id, status, note: note || '' });
    audit(store, now, actor, 'complaint-' + status, c.id, { from, note: note || '' });
    return { ok: true, complaint: c };
  }

  // warning | warning-cleared | suspension | reinstatement | discount-verified | discount-revoked
  function driverAction(store, driverId, type, reason, actor, now, cfg){
    cfg = cfg || DEFAULTS;
    requireAdmin(actor);
    if (!String(reason || '').trim()) return fail('reason-required');
    const types = ['warning', 'warning-cleared', 'suspension', 'reinstatement', 'discount-verified', 'discount-revoked'];
    if (!types.includes(type)) return fail('invalid-action');
    const s = driverSummary(store, driverId, now, cfg);
    if (type === 'suspension'){
      // never from a few ratings: needs a reviewed low average (enough ratings, below 3.0)
      // or verified complaints (several, or one serious)
      const verified = store.complaints.filter(c => c.driverId === driverId && c.status === 'verified');
      const serious = verified.some(c => cfg.complaints.serious.includes(c.category));
      const lowAverage = s.enoughRatings && s.status === 'admin-review';
      if (!(lowAverage || serious || verified.length >= cfg.suspension.minVerifiedComplaints)) return fail('not-eligible-for-suspension');
    }
    if (type === 'discount-verified' && !s.inDiscountBand) return fail('not-in-discount-band');
    const a = { id: nextId(store, 'daction'), driverId, type, reason, at: now, by: actor.id, temporary: type === 'suspension' };
    store.driverActions.push(a);
    audit(store, now, actor, 'driver-' + type, driverId, { reason });
    return { ok: true, action: a };
  }

  // warning | warning-cleared | restriction | restriction-lifted
  function passengerAction(store, passengerId, type, reason, actor, now){
    requireAdmin(actor);
    if (!String(reason || '').trim()) return fail('reason-required');
    if (!['warning', 'warning-cleared', 'restriction', 'restriction-lifted'].includes(type)) return fail('invalid-action');
    if (type === 'restriction'){
      // only after review has confirmed misuse: at least one complaint by this passenger decided as rejected
      const rejected = store.complaints.some(c => c.passengerId === passengerId && c.status === 'rejected');
      if (!rejected) return fail('no-confirmed-misuse');
    }
    const a = { id: nextId(store, 'paction'), passengerId, type, reason, at: now, by: actor.id };
    store.passengerActions.push(a);
    audit(store, now, actor, 'passenger-' + type, passengerId, { reason });
    return { ok: true, action: a };
  }

  // ------------------------------------------------------------------ appeals (both sides)
  // kind: 'rating' (driver disputes a rating), 'complaint' (passenger appeals a decision),
  //       'driver-action' (driver appeals a warning or suspension), 'passenger-action'
  function appeal(store, input, now){
    const { kind, targetId, by, reason } = input;
    if (!by || !by.role || !by.id) return fail('who');
    if (!String(reason || '').trim()) return fail('reason-required');
    let ok = false;
    if (kind === 'rating'){
      const r = store.ratings.find(x => x.id === targetId);
      ok = !!r && by.role === 'driver' && r.driverId === by.id && r.moderation !== 'rejected';
    } else if (kind === 'complaint'){
      const c = store.complaints.find(x => x.id === targetId);
      ok = !!c && by.role === 'passenger' && c.passengerId === by.id && ['unsubstantiated', 'rejected'].includes(c.status);
    } else if (kind === 'driver-action'){
      const a = store.driverActions.find(x => x.id === targetId);
      ok = !!a && by.role === 'driver' && a.driverId === by.id && ['warning', 'suspension'].includes(a.type) && !a.revoked;
    } else if (kind === 'passenger-action'){
      const a = store.passengerActions.find(x => x.id === targetId);
      ok = !!a && by.role === 'passenger' && a.passengerId === by.id && ['warning', 'restriction'].includes(a.type) && !a.revoked;
    } else return fail('invalid-kind');
    if (!ok) return fail('not-allowed');
    if (store.appeals.some(a => a.kind === kind && a.targetId === targetId)) return fail('already-appealed');
    const a = { id: nextId(store, 'appeal'), kind, targetId, by: { role: by.role, id: by.id }, reason: String(reason).slice(0, 1000), createdAt: now, status: 'pending', decision: null };
    store.appeals.push(a);
    audit(store, now, by, 'appeal-' + kind, targetId, { appealId: a.id });
    return { ok: true, appeal: a };
  }

  function reviewAppeal(store, appealId, outcome, note, actor, now){
    requireAdmin(actor);
    const a = store.appeals.find(x => x.id === appealId);
    if (!a) return fail('no-appeal');
    if (a.status !== 'pending') return fail('already-decided');
    if (!['accepted', 'declined'].includes(outcome)) return fail('invalid-decision');
    if (!String(note || '').trim()) return fail('note-required');
    a.status = outcome; a.decision = { at: now, by: actor.id, note };
    if (outcome === 'accepted'){
      if (a.kind === 'rating'){ const r = store.ratings.find(x => x.id === a.targetId); if (r) r.moderation = 'rejected'; }
      if (a.kind === 'complaint'){ const c = store.complaints.find(x => x.id === a.targetId); if (c){ c.status = 'under-review'; c.decisions.push({ at: now, by: actor.id, status: 'under-review', note: 'Reopened after appeal: ' + note }); } }
      if (a.kind === 'driver-action'){ const x = store.driverActions.find(y => y.id === a.targetId); if (x) x.revoked = { at: now, note }; }
      if (a.kind === 'passenger-action'){ const x = store.passengerActions.find(y => y.id === a.targetId); if (x) x.revoked = { at: now, note }; }
    }
    audit(store, now, actor, 'appeal-' + outcome, a.targetId, { appealId: a.id, kind: a.kind, note });
    return { ok: true, appeal: a };
  }

  // ------------------------------------------------------------------ what each side may see
  // Drivers see their feedback without who wrote it, and complaints only by category and status.
  function driverView(store, driverId, now, cfg){
    cfg = cfg || DEFAULTS;
    const day = t => new Date(t).toISOString().slice(0, 10);
    return {
      summary: driverSummary(store, driverId, now, cfg),
      feedback: store.ratings.filter(r => r.driverId === driverId && r.moderation !== 'rejected')
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
        .map(r => ({ ratingId: r.id, stars: r.stars, comment: r.comment, date: day(r.createdAt), status: r.moderation,
          disputed: store.appeals.some(a => a.kind === 'rating' && a.targetId === r.id) })),
      complaints: store.complaints.filter(c => c.driverId === driverId)
        .map(c => ({ category: c.category, date: day(c.createdAt), status: c.status })),
      actions: store.driverActions.filter(a => a.driverId === driverId).map(a => Object.assign({}, a)),
      appeals: store.appeals.filter(a => a.by.role === 'driver' && a.by.id === driverId).map(a => Object.assign({}, a)),
    };
  }

  return {
    DEFAULTS, CATEGORY_LABELS, FLAG_LABELS, SIGNAL_LABELS, config, emptyStore,
    recordRide, rateRide, canChangeRating, validRatings, suspicionFlags, driverSummary, fareQuote,
    fileComplaint, complaintSignals, passengerHistory, similarity,
    reviewRating, reviewComplaint, driverAction, passengerAction, appeal, reviewAppeal, driverView,
  };
});
