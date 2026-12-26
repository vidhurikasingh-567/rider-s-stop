// Rider's Stop: DEMO data and storage for the ratings / complaints rules (js/fairness.js).
//
// Everything here lives on this phone (localStorage) and is labelled demo data. The seeded ratings
// and complaints are made up, so that the rules can be shown working; they are not real riders,
// real drivers or real decisions. A production system keeps these records on a server.
(function (root, factory){
  const api = factory(root.RSFairness || (typeof require === 'function' ? require('./fairness.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RSFairnessDemo = api;
})(typeof self !== 'undefined' ? self : this, function (F){
  'use strict';
  const KEY = 'ridersStopFairness';
  const RIDER_KEY = 'ridersStopRiderId';
  const DAY = 86400000;
  const cfg = F.config();

  // Star counts chosen so the averages match the demo drivers' ratings (Manoj: about 3.3).
  const SEED = [
    { driverId: 'driver1', stars: { 5: 45, 4: 5 }, old: { 3: 10 } },        // 4.9 · 50 valid (+10 older than 180 days)
    { driverId: 'driver2', stars: { 5: 28, 4: 12 } },                       // 4.7 · 40
    { driverId: 'driver3', stars: { 5: 27, 4: 3 } },                        // 4.9 · 30
    { driverId: 'driver4', stars: { 5: 20, 4: 5 } },                        // 4.8 · 25
    { driverId: 'imran',   stars: { 5: 40, 4: 10 } },                       // 4.8 · 50
    { driverId: 'manoj',   stars: { 5: 3, 4: 4, 3: 3, 2: 2, 1: 2 } },       // 3.29 · 14
    { driverId: 'kavya',   stars: { 5: 8, 4: 3, 3: 1 } },                   // 4.58 · 12
  ];
  const COMMENTS = { 5: 'Smooth ride, exact fare.', 4: 'Good ride.', 3: 'Okay, a bit late.', 2: 'Rough driving.', 1: 'Asked for cash over the app fare.' };

  function seed(now){
    const s = F.emptyStore();
    let p = 0;
    const passenger = () => 'demo-p' + (1 + (p++ % 60));
    const addRated = (driverId, stars, at, extra) => {
      const ride = { id: 'demo-ride-' + (s.rides.length + 1), passengerId: (extra && extra.passengerId) || passenger(), driverId,
        status: 'completed', endedAt: at, demo: true };
      s.rides.push(ride);
      s.ratings.push(Object.assign({ id: 'demo-rating-' + (s.ratings.length + 1), rideId: ride.id, passengerId: ride.passengerId,
        driverId, stars, comment: COMMENTS[stars], createdAt: at, updatedAt: at, changes: 0, deviceId: null,
        flags: [], moderation: 'counted', demo: true }, extra && extra.rating));
      return ride;
    };
    SEED.forEach(d => {
      const list = [];
      Object.keys(d.stars).forEach(k => { for (let i = 0; i < d.stars[k]; i++) list.push(Number(k)); });
      // spread over the last ~170 days, alternating stars so recent ratings look like older ones
      list.sort((a, b) => a - b).forEach((st, i) => addRated(d.driverId, st, now - (2 + Math.round(i * 168 / list.length)) * DAY - i * 3600000));
      if (d.old) Object.keys(d.old).forEach(k => { for (let i = 0; i < d.old[k]; i++) addRated(d.driverId, Number(k), now - (200 + i * 6) * DAY); });
    });

    // One passenger gave 1 star to three different drivers within 4 days: flagged, not counted.
    [['driver2', 1], ['driver1', 3], ['imran', 4]].forEach(([driverId, ago]) =>
      addRated(driverId, 1, now - ago * DAY, { passengerId: 'demo-px', rating: { comment: 'Bad.', flags: ['passenger-low-burst'], moderation: 'flagged' } }));

    // Manoj: the "3 fare complaints · last 30 days" on his card. One verified, two waiting for review.
    [[6, 'verified'], [15, 'pending'], [24, 'pending']].forEach(([ago, status]) => {
      const ride = s.rides.find(r => r.driverId === 'manoj' && !s.complaints.some(c => c.rideId === r.id) && r.passengerId !== 'demo-px');
      s.complaints.push({ id: 'demo-complaint-' + (s.complaints.length + 1), rideId: ride.id, passengerId: ride.passengerId, driverId: 'manoj',
        category: 'extra-fare', description: 'Asked for more than the app fare at the drop.', evidence: null, createdAt: now - ago * DAY,
        status, signals: [], decisions: status === 'verified' ? [{ at: now - (ago - 2) * DAY, by: 'demo-admin', status, note: 'Demo: fare records matched the complaint.' }] : [], demo: true });
    });

    // A passenger with three similar complaints about three different drivers in 5 days: sent to admin review.
    [['driver1', 5], ['driver2', 3], ['driver4', 1]].forEach(([driverId, ago]) => {
      const ride = { id: 'demo-ride-' + (s.rides.length + 1), passengerId: 'demo-py', driverId, status: 'completed', endedAt: now - ago * DAY, demo: true };
      s.rides.push(ride);
      s.complaints.push({ id: 'demo-complaint-' + (s.complaints.length + 1), rideId: ride.id, passengerId: 'demo-py', driverId,
        category: 'rude', description: 'The driver was very rude to me and refused to follow the route I asked for.',
        evidence: null, createdAt: now - ago * DAY, status: 'pending',
        signals: s.complaints.some(c => c.passengerId === 'demo-py') ? ['different-drivers', 'similar-wording'] : [], decisions: [], demo: true });
    });

    // Demo admin decision: Manoj's low rating was checked, so riders get a Riders Stop-funded discount.
    s.driverActions.push({ id: 'demo-daction-1', driverId: 'manoj', type: 'discount-verified', at: now - 1 * DAY, by: 'demo-admin',
      reason: 'Demo: 14 valid ratings checked; average 3.3. Riders Stop funds a discount; the driver keeps the full fare.', demo: true });
    s.audit.push({ id: 'demo-log-1', at: now, actor: { role: 'system', id: 'demo' }, action: 'demo-data-seeded', subject: 'all',
      details: { note: 'Made-up demo ratings, complaints and one demo admin decision' } });
    s.audit.push({ id: 'demo-log-2', at: now - 1 * DAY, actor: { role: 'admin', id: 'demo-admin' }, action: 'driver-discount-verified', subject: 'manoj',
      details: { reason: s.driverActions[0].reason } });
    s.seq = 100;
    s.seededAt = now;
    return s;
  }

  function storage(){ try{ return root.localStorage || null; }catch(e){ return null; } }
  const root = typeof self !== 'undefined' ? self : {};

  let cache = null;
  function load(now){
    if (cache) return cache;
    const ls = storage();
    try{
      const saved = ls && JSON.parse(ls.getItem(KEY) || 'null');
      if (saved && saved.version === 1 && Array.isArray(saved.ratings)) return (cache = saved);
    }catch(e){}
    cache = seed(now || Date.now());
    save();
    return cache;
  }
  function save(){
    const ls = storage();
    try{ if (ls && cache) ls.setItem(KEY, JSON.stringify(cache)); }catch(e){}
  }
  function reload(){ cache = null; return load(); }
  function reset(now){ cache = seed(now || Date.now()); save(); return cache; }

  // This phone's rider in the demo: a random id kept on the phone (not the phone number).
  function riderId(){
    const ls = storage();
    let id = null;
    try{ id = ls && ls.getItem(RIDER_KEY); }catch(e){}
    if (!id){
      id = 'rider-' + Math.random().toString(36).slice(2, 10);
      try{ ls && ls.setItem(RIDER_KEY, id); }catch(e){}
    }
    return id;
  }

  // Names of the demo drivers (the same ones the app offers), for the review page.
  const DRIVERS = [
    { id: 'driver1', name: 'Ramesh V.' }, { id: 'driver2', name: 'Suresh K.' }, { id: 'driver3', name: 'Lakshmi R.' },
    { id: 'driver4', name: 'Fathima S.' }, { id: 'imran', name: 'Imran A.' }, { id: 'manoj', name: 'Manoj T.' }, { id: 'kavya', name: 'Kavya N.' },
  ];

  return { KEY, cfg, seed, load, save, reload, reset, riderId, DRIVERS };
});
