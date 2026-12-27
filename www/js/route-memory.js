// Rider's Stop: route recording and saved-route rules (no screen code).
// Used by the app (window.RSRoutes) and by the Node tests (module.exports).
//
// What it does:
//   * cleans real GPS fixes while recording: drops inaccurate readings, impossible jumps and
//     the jitter of standing still; a signal gap or a pause starts a new piece, so two points
//     far apart are never joined by a straight line
//   * simplifies the recorded path, measures distance and the time actually spent moving
//   * matches saved routes to a new trip, compares them with the map's routes and lists
//     warnings; it never ranks a route "best" just because it is shorter
//   * statuses, the road check (from Valhalla's map matching) and the share message
(function(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RSRoutes = factory();
})(typeof self !== 'undefined' ? self : this, function(){
  'use strict';

  const DEFAULTS = {
    record: {
      maxAccuracyM: 35,      // readings less accurate than this are dropped
      minMoveM: 4,           // closer than this to the last kept point = standing still (jitter)
      jitterFactor: 0.5,     // ... or closer than half the reading's own accuracy
      maxSpeedMps: 45,       // ~160 km/h: faster jumps are bad readings
      gapSec: 25,            // no usable reading for this long = signal gap
      gapM: 250,             // or a jump this long after a pause in readings
      simplifyM: 3,          // path simplification tolerance
      maxPoints: 5000,
      minSaveM: 100,         // shorter recordings can't be saved
    },
    match: { radiusM: 300 }, // a saved route fits a trip if both ends are this close
    repeated: { trips: 3, withinDays: 180 },
    check: { staleDays: 90, matchOkShare: 0.9, matchPartialShare: 0.6 },
    share: { hideEndsM: 150, expiryDays: [1, 7, 30], defaultExpiryDays: 7 },
  };

  const STATUS = {
    personal:    { label: 'Personally recorded',     note: 'Recorded by you. Not checked by anyone else.' },
    repeated:    { label: 'Travelled repeatedly',    note: 'You recorded this route on several trips.' },
    community:   { label: 'Community verified',      note: 'Confirmed by other riders.' },
    unavailable: { label: 'Temporarily unavailable', note: 'Marked as not passable right now.' },
    shared:      { label: 'Shared with you',         note: 'Someone else recorded this route. Not checked by you.' },
    // TEST DATA added for local testing (route.testData): never a recording, never "Personally recorded"
    test:        { label: 'Test route (not recorded)', note: 'Test data added for testing. Nobody recorded this trip.' },
    // demo routes included with the app (route.demo): sample data, never a recording; the label always shows
    demo:        { label: 'DEMO ROUTE – NOT PERSONALLY RECORDED', note: 'Sample route included with Rider’s Stop to show how saved routes work. Nobody recorded this trip.' },
  };
  // a shared demo route carries this at the start of its name, so it stays marked as a demo
  // even where the server or an older copy of the app doesn't know the "demo" status
  const DEMO_PREFIX = 'DEMO ROUTE – ';
  const isDemo = route => !!route && route.demo === true;
  const isDemoShare = rt => !!rt && (rt.status === 'demo' || String(rt.name || '').startsWith(DEMO_PREFIX));
  const isUnavailable = (route, now) => !!(route && route.unavailableUntil && route.unavailableUntil > now);

  const VEHICLE_CLASSES = {
    'two-wheeler':   { label: 'Two-wheeler', costing: 'motorcycle' },
    'three-wheeler': { label: 'Auto / e-rickshaw', costing: 'auto' },
    'car':           { label: 'Car', costing: 'auto' },
  };
  function vehicleClass(vehicleId){
    if (/^(bike|ebike)$/.test(vehicleId)) return 'two-wheeler';
    if (/^(auto|erickshaw)$/.test(vehicleId)) return 'three-wheeler';
    return 'car';
  }

  function config(overrides){
    const c = JSON.parse(JSON.stringify(DEFAULTS));
    (function merge(t, s){
      for (const k of Object.keys(s || {})){
        if (s[k] && typeof s[k] === 'object' && !Array.isArray(s[k])) merge(t[k] = t[k] || {}, s[k]);
        else t[k] = s[k];
      }
    })(c, overrides);
    return c;
  }

  // ---------------------------------------------------------------- geometry
  const R = 6371008.8;
  const rad = d => d * Math.PI / 180;
  function dist(a, b){
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function pathLength(pts){
    let m = 0;
    for (let i = 1; i < pts.length; i++) m += dist(pts[i - 1], pts[i]);
    return m;
  }

  // Douglas–Peucker in metres (flat projection around the path: fine for city distances)
  function simplify(pts, tolM){
    if (pts.length < 3) return pts.slice();
    const lat0 = rad(pts[0].lat), mx = R * Math.cos(lat0), my = R;
    const xy = pts.map(p => [rad(p.lng) * mx, rad(p.lat) * my]);
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length){
      const [a, b] = stack.pop();
      let best = -1, bestD = 0;
      const [ax, ay] = xy[a], [bx, by] = xy[b];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      for (let i = a + 1; i < b; i++){
        const [px, py] = xy[i];
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        if (d > bestD){ bestD = d; best = i; }
      }
      if (best > 0 && bestD > tolM){ keep[best] = 1; stack.push([a, best], [best, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // Light smoothing of GPS wobble: each point is averaged with up to 2 neighbours on each side,
  // weighted by accuracy. The two ends stay where they were recorded.
  function smooth(pts){
    if (pts.length < 5) return pts.slice();
    return pts.map((p, i) => {
      if (i === 0 || i === pts.length - 1) return p;
      let w = 0, lat = 0, lng = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(pts.length - 1, i + 2); j++){
        const q = pts[j], k = 1 / Math.max(1, q.acc || 5) ** 2 * (j === i ? 2 : 1);
        w += k; lat += q.lat * k; lng += q.lng * k;
      }
      return Object.assign({}, p, { lat: lat / w, lng: lng / w });
    });
  }

  // nearest point ON a path to p (not just its corners): { index (segment start), point, offM, alongM }
  function nearest(path, p){
    let best = { index: 0, point: path[0], offM: path.length ? dist(path[0], p) : Infinity, alongM: 0 }, along = 0;
    const kx = Math.cos(rad(p.lat));
    for (let i = 1; i < path.length; i++){
      const a = path[i - 1], b = path[i];
      const ax = (a.lng - p.lng) * kx, ay = a.lat - p.lat, bx = (b.lng - p.lng) * kx, by = b.lat - p.lat;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const q = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
      const d = dist(q, p), seg = dist(a, b);
      if (d < best.offM) best = { index: i - 1, point: q, offM: d, alongM: along + seg * t };
      along += seg;
    }
    return best;
  }

  // ---------------------------------------------------------------- polyline (6 digits, like Valhalla)
  function encode(pts){
    let out = '', pLat = 0, pLng = 0;
    const enc = v => {
      v = v < 0 ? ~(v << 1) : (v << 1);
      let s = '';
      while (v >= 0x20){ s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
      return s + String.fromCharCode(v + 63);
    };
    for (const p of pts){
      const lat = Math.round(p.lat * 1e6), lng = Math.round(p.lng * 1e6);
      out += enc(lat - pLat) + enc(lng - pLng);
      pLat = lat; pLng = lng;
    }
    return out;
  }
  function decode(str){
    const out = [];
    let i = 0, lat = 0, lng = 0;
    while (i < str.length){
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      shift = 0; result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      out.push({ lat: lat / 1e6, lng: lng / 1e6 });
    }
    return out;
  }

  // ---------------------------------------------------------------- recording
  // rec.pieces: [{ points:[{lat,lng,t,acc}], start, end }]; between pieces there is a gap
  // (signal lost, paused, app in the background). Times are milliseconds.
  function createRecorder(cfg, now){
    return {
      cfg: (cfg || config()).record,
      state: 'recording', startedAt: now, endedAt: null,
      pieces: [], gaps: [], pausedMs: 0, pausedAt: null,
      last: null, lastFixAt: now, pendingGap: 'start',
      stats: { fixes: 0, kept: 0, inaccurate: 0, jumps: 0, still: 0, stale: 0 },
    };
  }

  function newPiece(rec, fix){
    const piece = { points: [fix], start: fix.t, end: fix.t };
    if (rec.pieces.length && rec.pendingGap){
      const prev = rec.pieces[rec.pieces.length - 1];
      rec.gaps.push({ after: rec.pieces.length - 1, reason: rec.pendingGap, from: prev.points[prev.points.length - 1], to: fix,
        ms: fix.t - prev.end, m: dist(prev.points[prev.points.length - 1], fix) });
    }
    rec.pieces.push(piece);
    rec.pendingGap = null;
  }

  // one GPS reading { lat, lng, accuracy, time }. Returns what happened to it.
  function addFix(rec, f){
    if (rec.state !== 'recording') return 'not-recording';
    const c = rec.cfg;
    rec.stats.fixes++;
    const lat = Number(f.lat), lng = Number(f.lng), acc = Number(f.accuracy), t = Number(f.time);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || !Number.isFinite(t)) return 'invalid';
    if (!Number.isFinite(acc) || acc > c.maxAccuracyM){ rec.stats.inaccurate++; return 'inaccurate'; }
    if (rec.last && t <= rec.last.t){ rec.stats.stale++; return 'stale'; }
    const fix = { lat, lng, t, acc };

    if (!rec.last || rec.pendingGap){
      newPiece(rec, fix);
      rec.last = fix; rec.lastFixAt = t; rec.stats.kept++;
      return 'kept';
    }
    const d = dist(rec.last, fix), dt = (t - rec.last.t) / 1000;
    if (d / Math.max(dt, 1) > c.maxSpeedMps){ rec.stats.jumps++; return 'jump'; }
    if (dt > c.gapSec || d > c.gapM){
      rec.pendingGap = 'signal';
      newPiece(rec, fix);
      rec.last = fix; rec.lastFixAt = t; rec.stats.kept++;
      return 'kept-after-gap';
    }
    if (d < Math.max(c.minMoveM, acc * c.jitterFactor)){
      rec.stats.still++;
      rec.lastFixAt = t;
      rec.pieces[rec.pieces.length - 1].end = t;   // still moving time-wise (standing in traffic counts)
      return 'still';
    }
    const piece = rec.pieces[rec.pieces.length - 1];
    if (rec.stats.kept >= c.maxPoints * 4) return 'full';   // ~5 hours at one reading a second
    piece.points.push(fix); piece.end = t;
    rec.last = fix; rec.lastFixAt = t; rec.stats.kept++;
    return 'kept';
  }

  function pause(rec, now, reason){
    if (rec.state !== 'recording') return false;
    rec.state = 'paused'; rec.pausedAt = now;
    rec.pendingGap = reason || 'paused';
    return true;
  }
  function resume(rec, now){
    if (rec.state !== 'paused') return false;
    rec.pausedMs += now - rec.pausedAt;
    rec.state = 'recording'; rec.pausedAt = null;
    return true;
  }
  // the app went to the background (foreground-only recording): readings stop, mark a gap
  function interrupt(rec, reason){
    if (rec.state === 'recording') rec.pendingGap = reason || 'background';
  }

  function stop(rec, now){
    if (rec.state === 'paused') resume(rec, now);
    rec.state = 'stopped'; rec.endedAt = now;
    return summary(rec);
  }

  // what was recorded: GPS distance, gaps and the time spent travelling
  function summary(rec){
    const c = rec.cfg;
    // simplification tolerance: at least simplifyM, or half the typical accuracy of the readings
    const accs = rec.pieces.flatMap(p => p.points.map(q => q.acc)).filter(Number.isFinite).sort((a, b) => a - b);
    let tol = Math.max(c.simplifyM, accs.length ? accs[Math.floor(accs.length / 2)] / 2 : 0), pieces;
    do {   // a very long recording is simplified a little more, to stay under maxPoints
      pieces = rec.pieces.filter(p => p.points.length).map(p => ({
        points: simplify(smooth(p.points), tol).map(q => ({ lat: q.lat, lng: q.lng })), start: p.start, end: p.end,
      }));
      tol *= 2;
    } while (pieces.reduce((n, p) => n + p.points.length, 0) > c.maxPoints && tol < 200);
    const gpsM = pieces.reduce((s, p) => s + pathLength(p.points), 0);
    const signalGaps = rec.gaps.filter(g => g.reason === 'signal' || g.reason === 'background');
    const travelMs = pieces.reduce((s, p) => s + (p.end - p.start), 0)
      + signalGaps.reduce((s, g) => s + g.ms, 0);   // the vehicle kept moving through a signal gap; paused time doesn't count
    return {
      pieces, gaps: rec.gaps.map(g => ({ after: g.after, reason: g.reason, from: { lat: g.from.lat, lng: g.from.lng }, to: { lat: g.to.lat, lng: g.to.lng }, ms: g.ms, m: g.m })),
      // paused time: by the clock, or by the GPS times either side of the pause if that is longer
      gpsM, travelSec: Math.round(travelMs / 1000),
      pausedSec: Math.round(Math.max(rec.pausedMs, rec.gaps.filter(g => g.reason === 'paused').reduce((s, g) => s + g.ms, 0)) / 1000),
      stats: Object.assign({}, rec.stats),
    };
  }

  // Join the pieces into one path. fills[i] is the map's road route for gap i (from Valhalla),
  // or null: then the gap stays a gap (never a straight line) and the route is not complete,
  // so it can't be saved (see canSave). Returns parts for drawing too.
  function assemble(sum, fills){
    const parts = [], path = [];
    let mapM = 0, missing = 0;
    sum.pieces.forEach((p, i) => {
      parts.push({ src: 'gps', points: p.points });
      path.push(...p.points);
      const g = sum.gaps.find(x => x.after === i);
      if (g){
        const f = fills && fills[sum.gaps.indexOf(g)];
        if (f && f.length > 1){ parts.push({ src: 'map', points: f, reason: g.reason }); path.push(...f.slice(1, -1)); mapM += pathLength(f); }
        else { parts.push({ src: 'none', points: [g.from, g.to], reason: g.reason }); missing++; }
      }
    });
    const gpsM = sum.gpsM;
    return { parts, path: missing ? null : path, distanceM: Math.round(gpsM + mapM), gpsM: Math.round(gpsM), mapM: Math.round(mapM), missingGaps: missing, complete: !missing };
  }

  // assembled: the result of assemble(); a route with an unfilled gap can't be saved
  function canSave(sum, cfg, assembled){
    const c = (cfg || config()).record;
    if (!sum.pieces.length || sum.pieces.every(p => p.points.length < 2)) return { ok: false, reason: 'no-points' };
    if (sum.gpsM < c.minSaveM) return { ok: false, reason: 'too-short' };
    if (assembled && !assembled.complete) return { ok: false, reason: 'gap' };
    return { ok: true };
  }

  // ---------------------------------------------------------------- saved routes
  function median(list){
    const a = list.filter(Number.isFinite).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  }
  // A trip time is either RECORDED (a real recorded trip: by you, or by the sender of a shared route,
  // trip.by === 'sender') or ESTIMATED (trip.estimated: e.g. a route service estimate, as in test data).
  // The two are never mixed: observedSec is recorded trips only, estimatedSec estimated ones only.
  const recordedTrips = route => (route.trips || []).filter(t => !t.estimated);
  function observedSec(route){ return median(recordedTrips(route).map(t => t.travelSec)); }
  function estimatedSec(route){ return median((route.trips || []).filter(t => t.estimated).map(t => t.travelSec)); }
  // whose time it is: 'you' | 'sender' | 'estimated' | null (no time)
  function timeKind(route){
    const rec = recordedTrips(route);
    if (rec.length) return rec.every(t => t.by === 'sender') ? 'sender' : 'you';
    return estimatedSec(route) != null ? 'estimated' : null;
  }
  // the one line that says what a saved route's travel time is
  function timeText(route){
    const k = timeKind(route);
    if (k === 'estimated') return 'Estimated travel time: ' + mins(estimatedSec(route)) + (route.testData ? ' (test route)' : isDemo(route) ? ' (demo route)' : '');
    if (k === 'sender') return 'Recorded travel time (by the sender): ' + mins(observedSec(route));
    if (k === 'you'){ const n = recordedTrips(route).length; return 'You took ' + mins(observedSec(route)) + (n > 1 ? ' (typical of ' + n + ' trips)' : ''); }
    return '';
  }

  function status(route, now, cfg){
    const c = cfg || config();
    if (isDemo(route)) return 'demo';                   // always labelled as a demo, also when unavailable or shared
    if (isUnavailable(route, now)) return 'unavailable';
    if (route.origin === 'shared') return 'shared';
    if (route.testData === true) return 'test';         // only test data carries this flag; recordings never do
    if (route.communityVerified) return 'community';   // needs real accounts: the app never sets this yet
    const recent = recordedTrips(route).filter(t => now - t.at <= c.repeated.withinDays * 864e5);   // estimates never count as trips
    return recent.length >= c.repeated.trips ? 'repeated' : 'personal';
  }

  // does a saved route fit the trip from → to?
  function matchTrip(route, from, to, cfg){
    const c = (cfg || config()).match;
    const path = route.path || decode(route.poly || '');
    if (path.length < 2 || !from || !to) return null;
    const startOff = dist(path[0], from), endOff = dist(path[path.length - 1], to);
    if (startOff > c.radiusM || endOff > c.radiusM) return null;
    return { startOff: Math.round(startOff), endOff: Math.round(endOff) };
  }

  // the road check: Valhalla map matching of the recorded path (trace_route + trace_attributes)
  function roadCheck(recordedM, traceTrip, edges, now){
    if (!traceTrip) return { status: 'failed', at: now, warnings: ['not-on-map'] };
    const matchedM = (traceTrip.length || 0) * 1000, share = recordedM ? matchedM / recordedM : 0;
    const warnings = [], seen = new Set();
    const add = w => { if (!seen.has(w)){ seen.add(w); warnings.push(w); } };
    const c = config().check;
    if (share < c.matchOkShare || share > 1 / c.matchOkShare) add('mismatch');
    const roads = {};
    (edges || []).forEach(e => {
      const len = (e.length || 0) * 1000;
      roads[e.road_class || 'unknown'] = (roads[e.road_class || 'unknown'] || 0) + len;
      if (e.unpaved) add('unpaved');
      if (e.destination_only) add('private');
      if (/^(driveway|alley|parking_aisle|drive_through)$/.test(e.use || '') || e.road_class === 'service_other' || e.lane_count === 1) add('narrow');
      if (/^(track|footway|path|cycleway|living_street|pedestrian|steps)$/.test(e.use || '')) add('not-for-cars');
    });
    return {
      status: share >= c.matchOkShare && share <= 1 / c.matchOkShare ? 'matched' : share >= c.matchPartialShare ? 'partial' : 'failed',
      at: now, matchedM: Math.round(matchedM), estSec: Math.round(traceTrip.time || 0), roads, warnings,
    };
  }

  const WARNINGS = {
    'mismatch': 'Parts of this path don’t match roads on the map for this vehicle: it may use a one-way street the wrong way, a closed or private road, or a road missing from the map.',
    'not-on-map': 'This path couldn’t be matched to roads on the map, so it wasn’t checked.',
    'unchecked': 'Not checked against the road map yet.',
    'unpaved': 'Includes an unpaved stretch.',
    'private': 'Includes a private or residents-only road.',
    'narrow': 'Includes narrow lanes or service roads.',
    'not-for-cars': 'Includes a lane meant for walking or two-wheelers.',
    'vehicle': 'Recorded on a different kind of vehicle: lanes may be too narrow for this one.',
    'stale': 'Last checked a while ago: roads may have changed.',
    'gap': 'GPS lost signal on part of this route; that part follows the map’s road instead.',
    'gap-missing': 'GPS lost signal on part of this route and that part is unknown.',
    'reported': 'Someone reported this route as not passable.',
    'unavailable': 'Marked as temporarily unavailable.',
    'shared': 'Shared by someone else and not checked by you.',
  };

  function warningsFor(route, ctx, now, cfg){
    const c = cfg || config();
    const out = [];
    const ck = route.check;
    if (!ck) out.push('unchecked');
    else {
      if (ck.status !== 'matched') out.push(ck.status === 'failed' && ck.warnings.includes('not-on-map') ? 'not-on-map' : 'mismatch');
      ck.warnings.filter(w => w !== 'mismatch' && w !== 'not-on-map').forEach(w => out.push(w));
      if (now - ck.at > c.check.staleDays * 864e5) out.push('stale');
    }
    if (ctx && ctx.vehicle && route.vehicle && vehicleClass(ctx.vehicle) !== route.vehicle
      && !(route.vehicle === 'car')) out.push('vehicle');   // car-recorded routes suit smaller vehicles too
    if (route.gapsFilled) out.push('gap');
    if (route.gapsMissing) out.push('gap-missing');
    if (route.reports) out.push('reported');
    if (isUnavailable(route, now)) out.push('unavailable');
    if (route.origin === 'shared') out.push('shared');
    return [...new Set(out)];
  }

  // Compare a saved route with the map's routes for this trip. No ranking: it describes.
  //   estSec: the map's estimate for this path (road check); observedSec: recorded trips;
  //   estimatedSec: an estimate stored instead of a recorded trip (never shown as "You took")
  function compare(route, mapRoutes, ctx, now, cfg){
    const fastest = (mapRoutes || []).reduce((b, r) => (!b || r.sec < b.sec ? r : b), null);
    const obs = observedSec(route), guess = estimatedSec(route);
    const est = route.check && route.check.estSec ? route.check.estSec : null;
    const basis = est || obs || guess;
    const warnings = warningsFor(route, ctx, now, cfg);
    const out = { distanceM: route.distanceM, estSec: est, observedSec: obs, estimatedSec: guess, timeKind: timeKind(route), timeText: timeText(route),
      trips: recordedTrips(route).length, warnings };
    if (fastest && basis){
      out.savingSec = Math.round(fastest.sec - basis);
      out.savingM = Math.round(fastest.meters - route.distanceM);
      out.vs = fastest.name;
    }
    // suitable only if it is usable for this vehicle and not marked unavailable
    const blocking = ['unavailable', 'not-on-map'].filter(w => warnings.includes(w));
    out.suitable = !blocking.length && !(route.check && route.check.status === 'failed');
    out.verdict = !out.suitable ? 'Not recommended right now'
      : warnings.some(w => ['mismatch', 'vehicle', 'private', 'not-for-cars', 'reported'].includes(w)) ? 'Check the warnings before using it'
      : 'Usable: compare the times';
    return out;
  }

  // the rest of a route from where the ride is now
  function remainder(path, here){
    if (!path || path.length < 2) return null;
    const n = nearest(path, here);
    const rest = [here, n.point].concat(path.slice(n.index + 1)).filter((q, i, a) => !i || dist(q, a[i - 1]) > 0.5);
    return { offM: Math.round(n.offM), path: rest, meters: Math.round(pathLength(rest)) };
  }

  // ---------------------------------------------------------------- sharing
  // cut the first and last few hundred metres, so the link doesn't show exactly where you live
  function trimEnds(path, m){
    if (!m || path.length < 2) return path.slice();
    const total = pathLength(path);
    if (total < m * 3) return path.slice();
    const cut = (pts, keepM) => {
      let along = 0;
      for (let i = 1; i < pts.length; i++){
        const d = dist(pts[i - 1], pts[i]);
        if (along + d >= keepM){
          const t = d ? (keepM - along) / d : 0;
          return [{ lat: pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t, lng: pts[i - 1].lng + (pts[i].lng - pts[i - 1].lng) * t }].concat(pts.slice(i));
        }
        along += d;
      }
      return pts.slice(-1);
    };
    const front = cut(path, m);
    return cut(front.slice().reverse(), m).reverse();
  }

  const cleanText = (s, max) => String(s == null ? '' : s).normalize('NFKC').replace(/[\u0000-\u001F\u007F-\u009F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

  // what goes to the server for a share link: the route only, no times of day, no account
  // demo routes can be shared to try it out: the link says it's a demo (status and name)
  const canShare = route => !!route && route.origin !== 'shared' && route.testData !== true;
  const demoName = name => (DEMO_PREFIX + String(name || 'Sample route').replace(/^DEMO ROUTE\s*[–-]\s*/i, '')).slice(0, 60);
  function sharePayload(route, opts, now, cfg){
    if (route && route.testData === true) throw new Error('test routes are not shared');
    if (route && route.origin === 'shared') throw new Error('copies of shared routes are not shared');
    const c = cfg || config();
    const o = Object.assign({ includeName: false, ownerName: '', hideEnds: true, expiryDays: c.share.defaultExpiryDays }, opts);
    const full = route.path || decode(route.poly);
    const path = o.hideEnds ? trimEnds(full, c.share.hideEndsM) : full.slice();
    const st = status(route, now, c);
    return {
      name: isDemo(route) ? cleanText(demoName(route.name), 60) : cleanText(route.name, 60) || 'Shared route',
      from: cleanText(o.fromLabel != null ? o.fromLabel : route.from && route.from.label, 80),
      to: cleanText(o.toLabel != null ? o.toLabel : route.to && route.to.label, 80),
      poly: encode(path),
      distanceM: Math.round(pathLength(path)),
      // travelSec is a RECORDED time only; an estimated time (no recorded trip) goes out as estSec
      travelSec: observedSec(route) != null ? Math.round(observedSec(route)) : null,
      estSec: route.check && route.check.estSec ? route.check.estSec : (estimatedSec(route) != null ? Math.round(estimatedSec(route)) : null),
      status: st,
      check: route.check ? route.check.status : 'unchecked',
      warnings: warningsFor(route, null, now, c).filter(w => w !== 'shared' && w !== 'reported').slice(0, 8),
      vehicle: route.vehicle || 'car',
      recordedMonth: route.recordedAt && !isDemo(route) ? new Date(route.recordedAt).toISOString().slice(0, 7) : null,
      ownerName: o.includeName ? cleanText(o.ownerName, 40) : null,
      endsHidden: !!o.hideEnds && path.length !== full.length,
      expiryDays: c.share.expiryDays.includes(o.expiryDays) ? o.expiryDays : c.share.defaultExpiryDays,
    };
  }

  // what someone can report about a shared route (the Worker accepts exactly these)
  const REPORT_REASONS = [
    ['closed', 'Road closed'],
    ['blocked', 'Blocked or can’t get through'],
    ['one-way', 'Wrong way on a one-way'],
    ['private', 'Private or gated road'],
    ['unsafe', 'Unsafe'],
    ['wrong', 'Route is wrong'],
  ];

  const km = m => (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
  const mins = s => Math.max(1, Math.round(s / 60)) + ' min';

  function shareText(p, link){
    const demo = isDemoShare(p);
    const lines = demo ? ['DEMO ROUTE – NOT PERSONALLY RECORDED', 'Sample data from Rider’s Stop, shared to show how route sharing works. Nobody recorded this trip.', '', 'Route: ' + p.name]
      : ['Check out this route on Rider’s Stop!', '', 'Route: ' + p.name];
    if (p.from) lines.push('From: ' + p.from);
    if (p.to) lines.push('To: ' + p.to);
    lines.push('Distance: ' + km(p.distanceM));
    if (p.travelSec) lines.push('Recorded travel time: ' + mins(p.travelSec));
    else if (p.estSec) lines.push('Estimated travel time: ' + mins(p.estSec));
    lines.push('Status: ' + (demo ? STATUS.demo : STATUS[p.status] || STATUS.personal).label + (p.check === 'matched' ? ' · matches the road map' : ' · not verified'));
    if (p.ownerName) lines.push('Shared by: ' + p.ownerName);
    if (link) lines.push('', 'View this route: ' + link);
    return lines.join('\n');
  }

  return {
    DEFAULTS, STATUS, DEMO_PREFIX, isDemo, isDemoShare, isUnavailable, demoName, WARNINGS, REPORT_REASONS, VEHICLE_CLASSES, config, vehicleClass,
    dist, pathLength, simplify, smooth, nearest, encode, decode,
    createRecorder, addFix, pause, resume, interrupt, stop, summary, assemble, canSave,
    canShare, median, observedSec, estimatedSec, timeKind, timeText, status, matchTrip, roadCheck, warningsFor, compare, remainder,
    trimEnds, sharePayload, shareText, cleanText, km, mins,
  };
});
