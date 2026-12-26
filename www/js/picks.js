// Smart picks: rank routes, captains and rides from the app's own data, and say why.
// No AI service: plain scoring rules, so it's free, instant, works offline, and every
// reason points at something riders actually reported. With too little data it says so
// instead of guessing.
//
// Loaded before app.js. The functions read app.js state (routes, routeState, driverState,
// VEHICLES, ...) only when called, after everything has loaded.

const PICK_TAGS_GOOD = { 'Well-lit':'well-lit', 'CCTV visible':'CCTV visible', 'Market area':'busy market area',
                         'Busy market':'busy market street', 'Auto stand nearby':'auto stand nearby' };
const PICK_TAGS_BAD  = { 'Isolated stretch':'isolated stretch', 'Underpass':'underpass', 'Heavy traffic':'heavy traffic' };

function pickIsNight(){
  const h = Number(document.getElementById('time').value);
  return h >= 20 || h < 6;
}

function avgRating(reviews){
  const r = (reviews || []).filter(x => typeof x.rating === 'number');
  return r.length ? r.reduce((s, x) => s + x.rating, 0) / r.length : null;
}

function listJoin(items){
  return items.length <= 1 ? (items[0] || '') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

// ---------------------------------------------------------------- routes
// Returns { id, score, reasons:[], warnings:[], reports } for one route.
function scoreRoute(r, fastestEta, night){
  const st = routeState[r.id] || { tags:[], reviews:[] };
  const tags = st.tags || [];
  const good = tags.filter(t => PICK_TAGS_GOOD[t]);
  const bad  = tags.filter(t => PICK_TAGS_BAD[t]);
  const avg = avgRating(st.reviews);
  const nReviews = (st.reviews || []).length;
  const reports = tags.length + nReviews + (r.light != null ? 1 : 0);

  // safety counts double after dark, and a bit more for women riding at night
  const safetyWeight = night ? (riderGender() === 'woman' ? 1.3 : 1) : 0.5;
  let score = 50;
  const reasons = [], warnings = [];

  if (r.light != null){
    score += ((r.light - 50) * 0.3 + (r.foot - 50) * 0.2) * safetyWeight;
    if (r.light >= 70) reasons.push('good street lighting');
    else if (r.light < 40) warnings.push('poor lighting reported');
    if (r.foot >= 70) reasons.push('busy with people');
    else if (night && r.foot < 40) warnings.push('few people around at night');
  }
  score += (good.length * 6 - bad.length * 9) * safetyWeight;
  if (good.length) reasons.push('riders say ' + listJoin(good.map(t => PICK_TAGS_GOOD[t])));
  if (bad.length) warnings.push('riders flagged ' + listJoin(bad.map(t => PICK_TAGS_BAD[t])));

  if (avg != null){
    score += (avg - 3.5) * 8 * Math.min(1, nReviews / 3 + 0.4);
    if (avg >= 4.3) reasons.push('★ ' + avg.toFixed(1) + ' from ' + nReviews + (nReviews === 1 ? ' review' : ' reviews'));
    else if (avg < 3.5) warnings.push('low review score (★ ' + avg.toFixed(1) + ')');
  }

  const extra = r.eta - fastestEta;
  score -= extra * (night ? 1.2 : 2.5);      // time matters more in the day
  if (extra <= 0) reasons.push('fastest option');
  else if (extra <= 5) reasons.push('only ' + extra + ' min longer');

  return { id:r.id, score, reasons, warnings, reports };
}

// The best route, or null when there's not enough to go on.
function routePick(){
  // your own saved routes are shown with their facts, but never picked for you
  const pool = routes.filter(r => !r.saved);
  if (!pool.length) return null;
  const night = pickIsNight();
  const fastest = Math.min(...pool.map(r => r.eta));
  const scored = pool.map(r => scoreRoute(r, fastest, night)).sort((a, b) => b.score - a.score);
  const best = scored[0];
  const totalReports = scored.reduce((s, x) => s + x.reports, 0);
  if (totalReports === 0){
    // Live routes nobody has reviewed yet: only time to go on, so say that plainly.
    return { id:best.id, score:best.score, lowData:false,   // the reasons already say so
             reasons:['fastest option', 'no rider reports yet for these roads'], warnings:[] };
  }
  const out = Object.assign({ lowData: best.reports < 2 }, best);
  if (night && riderGender() === 'woman'){
    out.reasons = ['well-lit, busy roads ranked first for you'].concat(out.reasons);
  }
  return out;
}

// ---------------------------------------------------------------- captains
function scoreDriver(d){
  const st = driverState[d.id] || { reviews:[] };
  const avg = avgRating(st.reviews);
  let score = d.rating * 15 + Math.min(10, Math.log2(1 + d.rides) * 1.4);
  const reasons = [], warnings = [];

  // (rating and ride count are already on the card, so reasons add what isn't)
  if (d.verified !== false){ score += 8; reasons.push('photo & plate verified'); }
  else warnings.push('not verified');
  if (d.rides >= 150) reasons.push('most experienced');
  if (d.flag){ score -= 25; warnings.push(d.flag); }
  if (avg != null){
    score += (avg - 4) * 4;
    if (avg >= 4.7) reasons.push('recent riders rate ★ ' + avg.toFixed(1));
    else if (avg < 4) warnings.push('recent reviews ★ ' + avg.toFixed(1));
  }
  if (!reasons.length) reasons.push('best rating and ride history here');
  return { id:d.id, score, reasons, warnings };
}

// Best captain among those offered for this ride (offer slots + nearby).
function driverPick(){
  // drivers with complaints / no verification / reported by you / suspended after a review
  // are never suggested or auto-assigned
  const off = d => isReported(d) || (typeof isSuspended === 'function' && isSuspended(d));
  const all = activeDrivers().filter(d => !off(d))
    .concat(activeNearby().filter(d => !d.flag && d.verified !== false && !off(d)));
  if (!all.length) return null;
  const best = all.map(scoreDriver).sort((a, b) => b.score - a.score)[0];
  best.slot = activeDrivers().findIndex(d => d.id === best.id);   // -1 = a nearby driver
  return best;
}

// ---------------------------------------------------------------- rides
// Keeps the app's existing rule (bike by day; auto at night; cab on a night return trip)
// and explains it with this trip's numbers.
function vehiclePick(){
  const night = pickIsNight();
  const ret = returnInfo();                       // app.js: { on, night, label }
  let id = night ? (ret.on ? 'cab' : 'auto') : 'bike';
  if (womenOnly && !WOMEN_VEHICLES.includes(id)) id = night ? 'cab' : 'auto';   // only ride types with women drivers
  const km = tripKm();
  const fare = fareFor(id, km);
  const reasons = [], warnings = [];
  if (id === 'bike'){
    const cheapest = Math.min(...VEHICLES.map(v => fareFor(v.id, km)));
    reasons.push('quickest through day traffic',
                 fare === cheapest ? 'cheapest at ₹' + fare : '₹' + fare + ', a low fare');
  } else if (id === 'auto'){
    reasons.push('safer than a bike after dark', '₹' + (fareFor('cab', km) - fare) + ' less than a cab');
  } else {
    reasons.push('enclosed for a late return');
    if (ret.night) reasons.push('you’re back at ' + ret.label + ', after dark');
    reasons.push('extra driver + vehicle checks on return trips');
  }
  // a daytime ride out with a late ride back: say what the way back needs
  if (!night && ret.on && ret.night) warnings.push('for your ' + ret.label + ' ride back, Smart pick will suggest a cab');
  if (womenOnly) reasons.push('woman driver');
  else if (riderGender() === 'woman' && WOMEN_VEHICLES.includes(id)) reasons.push('women drivers available');
  return { id, reasons, warnings };
}

// ---------------------------------------------------------------- shared markup
function whyHtml(pick){
  if (!pick) return '';
  const parts = pick.reasons.slice(0, 3);
  const warn = (pick.warnings || []).slice(0, 1);
  return `<div class="why"><svg class="icon" viewBox="0 0 24 24"><use href="#i-spark"/></svg><span>`
    + escapeHtml(parts.join(' · '))
    + (warn.length ? ` <span class="why-warn">· ${escapeHtml(warn[0])}</span>` : '')
    + (pick.lowData ? ' <span class="why-low">· few reports so far</span>' : '')
    + `</span></div>`;
}
