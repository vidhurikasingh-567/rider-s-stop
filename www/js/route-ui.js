// Rider's Stop: record a route, keep it, reuse it, suggest it during a ride, share it.
// Rules and maths are in js/route-memory.js (window.RSRoutes); the map in js/maps.js.
//
// * Recording uses real GPS readings from this phone, only while the app is open
//   (foreground only). Going to the background leaves a gap, which is never drawn as a
//   straight line: it follows the map's road route, marked as such, or stays a gap.
// * Saved routes stay on this phone (localStorage "ridersStopSavedRoutes"). Nothing leaves
//   the phone unless you create a share link.
// * Demo routes (js/demo-routes.js) are sample data kept apart, in "ridersStopDemoRoutes": added
//   once, always labelled "DEMO ROUTE – NOT PERSONALLY RECORDED", never mixed into your own
//   routes or treated as a recording. Removing or hiding them never touches your own routes.
// * A share link stores only that route on the Rider's Stop Worker. Anyone with the link can
//   see it; you can remove it at any time from this phone.
// * Rides in this app are simulated, so "the driver suggests another way" happens on this
//   one phone: there is no real driver-to-rider connection yet.
(function(){
  const RS = window.RSRoutes;
  if (!RS) return;
  const $ = id => document.getElementById(id);
  const cfg = window.RIDERS_STOP_CONFIG || {};
  const CFG = RS.config();
  const KEY = 'ridersStopSavedRoutes';
  const SHARE_API = String((cfg.map && cfg.map.searchProxyUrl) || '').replace(/\/+$/, '');
  const SITE = String(cfg.siteUrl || 'https://rider-s-stop-cd277.web.app').replace(/\/+$/, '');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const Geo = isNative ? Cap.registerPlugin('Geolocation') : null;
  const SharePlugin = isNative ? Cap.registerPlugin('Share') : null;
  const maps = () => window.liveMaps || null;
  const now = () => Date.now();

  // ---------------------------------------------------------------- storage
  // your own routes (recorded, or saved from someone's link): never a demo route
  function loadPersonal(){
    try{ const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v.filter(r => r && r.origin !== 'demo') : []; }catch(e){ return []; }
  }
  function savePersonal(list){
    try{ localStorage.setItem(KEY, JSON.stringify(list.filter(r => r.origin !== 'demo'))); return true; }
    catch(e){ toast('This phone’s storage is full, so the route couldn’t be saved.'); return false; }
  }
  // demo routes: { v, hidden, removed:[ids], routes:[…] }, written once on first open, never again by itself
  const DEMO_KEY = 'ridersStopDemoRoutes';
  const DEMO_SRC = Array.isArray(window.RS_DEMO_ROUTES) ? window.RS_DEMO_ROUTES : [];
  const DEMO_IDS = new Set(DEMO_SRC.map(d => d.id));
  function demoStore(){
    try{ const v = JSON.parse(localStorage.getItem(DEMO_KEY)); return v && typeof v === 'object' && Array.isArray(v.routes) ? v : null; }catch(e){ return null; }
  }
  function saveDemoStore(st){
    try{ localStorage.setItem(DEMO_KEY, JSON.stringify(st)); return true; }
    catch(e){ toast('This phone’s storage is full.'); return false; }
  }
  function demoRoute(src, at){
    return {
      id: src.id, origin: 'demo', demo: true, owner: 'riders-stop-demo', name: src.name, description: src.description,
      from: Object.assign({}, src.from), to: Object.assign({}, src.to), poly: src.poly, distanceM: src.distanceM, vehicle: src.vehicle,
      addedAt: at, trips: [{ at, travelSec: src.estSec, estimated: true }],   // an estimate, never a recorded trip
      check: null, unavailableUntil: null, unavailableWhy: null, reports: 0, shares: [],
    };
  }
  // first open only: add the demo routes once. A demo removed (or all hidden) stays that way.
  function seedDemos(){
    if (!DEMO_SRC.length || demoStore()) return;
    saveDemoStore({ v: 1, hidden: false, removed: [], routes: DEMO_SRC.map(d => demoRoute(d, now())) });
  }
  function loadDemos(){
    const st = demoStore();
    if (!st || st.hidden) return [];
    const seen = new Set();
    return st.routes.filter(r => r && r.demo === true && r.origin === 'demo' && DEMO_IDS.has(r.id) && !seen.has(r.id) && seen.add(r.id));
  }
  // what the app shows and matches: your own routes first, then the demo routes
  const load = () => loadPersonal().concat(loadDemos());
  const isDemoId = id => DEMO_IDS.has(id) && !loadPersonal().some(r => r.id === id);
  const byId = id => load().find(r => r.id === id);
  function update(id, fn){
    if (isDemoId(id)){
      const st = demoStore(), r = st && st.routes.find(x => x.id === id);
      if (!r) return null;
      fn(r); r.demo = true; r.origin = 'demo';   // stays a demo whatever changed
      saveDemoStore(st);
      return r;
    }
    const list = loadPersonal(), r = list.find(x => x.id === id);
    if (!r) return null;
    fn(r);
    savePersonal(list);
    return r;
  }
  const newId = () => 'r' + Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
  const pathOf = r => RS.decode(r.poly || '');

  function toast(msg){
    const el = $('rm-toast');
    if (!el) return;
    el.textContent = msg; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 4200);
  }

  const vehicleNow = () => (typeof selectedVehicle !== 'undefined' ? selectedVehicle : 'auto');   // app.js state
  const fmtDate = t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const statusChip = r => {
    const st = RS.status(r, now(), CFG);
    return `<span class="rm-chip st-${st}" title="${esc(RS.STATUS[st].note)}">${esc(RS.STATUS[st].label)}</span>`;
  };
  const checkChip = r => !r.check ? '<span class="rm-chip warn">Not checked on the map</span>'
    : r.check.status === 'matched' ? '<span class="rm-chip good">Matches the road map</span>'
    : r.check.status === 'partial' ? '<span class="rm-chip warn">Partly matches the road map</span>'
    : '<span class="rm-chip bad">Doesn’t match the road map</span>';
  const warnList = ws => ws.length ? `<ul class="rm-warn">${ws.map(w => `<li>${esc(RS.WARNINGS[w] || w)}</li>`).join('')}</ul>` : '';

  // ---------------------------------------------------------------- GPS (foreground only)
  const gps = { id: null, wake: null };
  async function askPermission(){
    if (Geo){
      try{
        let s = await Geo.checkPermissions();
        if (s.location !== 'granted' && s.coarseLocation !== 'granted') s = await Geo.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        if (s.location === 'granted') return 'precise';
        if (s.coarseLocation === 'granted') return 'approximate';
        return false;
      }catch(e){ return false; }
    }
    if (!navigator.geolocation) return false;
    // browser: a site already blocked from location says so now, instead of failing later
    try{ if (navigator.permissions && (await navigator.permissions.query({ name: 'geolocation' })).state === 'denied') return false; }catch(e){}
    return 'precise';
  }
  function startGps(onFix, onErr){
    const opts = { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 };
    const fix = p => onFix({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, time: p.timestamp || now() });
    if (Geo){
      gps.id = 'pending';
      Geo.watchPosition(opts, (p, err) => { if (err) onErr(err); else if (p) fix(p); })
        .then(id => { if (gps.id === 'pending') gps.id = id; else Geo.clearWatch({ id }); })
        .catch(e => { gps.id = null; onErr(e); });
    } else {
      gps.id = navigator.geolocation.watchPosition(fix, onErr, opts);
    }
    // keep the screen on while recording, if the phone allows it (recording is foreground only)
    if (navigator.wakeLock && navigator.wakeLock.request) navigator.wakeLock.request('screen').then(l => { gps.wake = l; }).catch(() => {});
  }
  function stopGps(){
    const id = gps.id;
    gps.id = null;
    if (id != null){
      if (Geo){ if (id !== 'pending') Geo.clearWatch({ id }); }
      else if (navigator.geolocation) navigator.geolocation.clearWatch(id);
    }
    if (gps.wake){ gps.wake.release().catch(() => {}); gps.wake = null; }
  }

  // ---------------------------------------------------------------- recording
  let rec = null, recTimer = null, lastGpsNote = '';
  async function startRecording(){
    if (rec) return;
    closeSavedRoutes();
    if (typeof closeAccount === 'function') closeAccount();
    const level = await askPermission();
    if (level && !isNative) toast('Recording in the browser: keep this tab open and in front. A phone with GPS gives the best route.');
    if (!level){ toast(isNative ? 'Location permission is off. Allow it in Settings › Apps › Rider’s Stop › Permissions to record a route.'
      : 'Location is blocked for this site. Allow it from the lock or site-settings icon next to the address, then try again.'); return; }
    rec = RS.createRecorder(CFG, now());
    rec.level = level;
    lastGpsNote = level === 'approximate' ? 'Approximate location: turn on precise location for an accurate route.' : 'Waiting for GPS…';
    startGps(f => {
      if (!rec) return;
      const what = RS.addFix(rec, f);
      lastGpsNote = what === 'inaccurate' ? 'Weak GPS signal: those readings are skipped.' : what === 'jump' ? 'Skipped a GPS jump.' : '';
      drawRecording();
      renderRecorder();
    }, e => { lastGpsNote = 'GPS problem: ' + (/denied|permission/i.test(String(e && (e.message || e.code))) ? 'location permission is off.' : 'no position yet. Keep the app open with a clear view of the sky.'); renderRecorder(); });
    clearInterval(recTimer);
    recTimer = setInterval(renderRecorder, 1000);
    $('rm-recorder').hidden = false;
    renderRecorder();
  }
  function pauseRecording(){ if (rec && RS.pause(rec, now())) renderRecorder(); }
  function resumeRecording(){ if (rec && RS.resume(rec, now())) renderRecorder(); }
  function drawRecording(){
    const m = maps();
    if (!m || !rec) return;
    m.drawOverlay('recording', rec.pieces.map(p => ({ src: 'gps', points: p.points })));
  }
  function renderRecorder(){
    if (!rec) return;
    const sum = RS.summary(rec);
    const live = rec.state === 'recording' && rec.last && now() - rec.lastFixAt > CFG.record.gapSec * 1000;
    const secs = Math.round((now() - rec.startedAt - rec.pausedMs - (rec.pausedAt ? now() - rec.pausedAt : 0)) / 1000);
    $('rm-rec-state').textContent = rec.state === 'paused' ? 'Paused' : 'Recording';
    $('rm-recorder').classList.toggle('paused', rec.state === 'paused');
    $('rm-rec-stats').textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') + ' · ' + RS.km(sum.gpsM);
    $('rm-rec-note').textContent = live ? 'GPS signal lost: the route continues when it’s back.' : lastGpsNote;
    $('rm-pause').hidden = rec.state !== 'recording';
    $('rm-resume').hidden = rec.state !== 'paused';
  }
  document.addEventListener('visibilitychange', () => {
    if (rec && document.hidden){ RS.interrupt(rec, 'background'); lastGpsNote = 'The app was in the background: recording works only while it’s open.'; }
  });

  let draft = null;
  async function stopRecording(){
    if (!rec) return;
    stopGps(); clearInterval(recTimer);
    const sum = RS.stop(rec, now());
    const startedAt = rec.startedAt;
    rec = null;
    $('rm-recorder').hidden = true;
    const ok = RS.canSave(sum, CFG);
    if (!ok.ok){
      maps() && maps().clearOverlay('recording');
      toast(ok.reason === 'too-short' ? 'That recording is under 100 m, so there’s nothing to save.' : 'No usable GPS readings were recorded, so there’s nothing to save.');
      return;
    }
    draft = { sum, startedAt, fills: sum.gaps.map(() => null), filling: false };
    openPreview();
    // fill each gap with the map's road route between its two ends (marked on the map)
    if (sum.gaps.length) await fillGaps();
  }

  // ---------------------------------------------------------------- preview and save
  function nearLabel(p){
    const m = maps();
    if (!m) return '';
    const c = m.chosenPoints();
    if (c.from && RS.dist(c.from, p) < 300) return c.fromLabel.split(',')[0];
    if (c.to && RS.dist(c.to, p) < 300) return c.toLabel.split(',')[0];
    return '';
  }
  function openPreview(){
    const pcs = draft.sum.pieces, first = pcs[0].points[0], lastPc = pcs[pcs.length - 1].points, last = lastPc[lastPc.length - 1];
    $('rm-name').value = '';
    $('rm-from').value = nearLabel(first) || '';
    $('rm-to').value = nearLabel(last) || '';
    $('rm-vehicle').value = RS.vehicleClass(vehicleNow());
    const fl = $('rm-from').value, tl = $('rm-to').value;
    $('rm-name').placeholder = fl && tl ? fl + ' → ' + tl : 'My route, ' + fmtDate(draft.startedAt);
    renderPreview();
    openSheet('rm-preview');
  }
  function renderPreview(){
    if (!draft) return;
    const a = RS.assemble(draft.sum, draft.fills);
    draft.assembled = a;
    const m = maps();
    if (m){ m.clearOverlay('recording'); m.drawOverlay('preview', a.parts); m.fitPoints([].concat(...a.parts.map(p => p.points))); }
    const s = draft.sum;
    const gapLine = !s.gaps.length ? 'No GPS gaps.'
      : draft.filling ? 'Filling ' + s.gaps.length + ' GPS gap' + (s.gaps.length > 1 ? 's' : '') + ' with the map’s road route…'
      : s.gaps.length + ' gap' + (s.gaps.length > 1 ? 's' : '') + ' (' + s.gaps.map(g => g.reason === 'paused' ? 'paused' : g.reason === 'background' ? 'app in the background' : 'signal lost').join(', ') + '): '
        + (a.missingGaps ? a.missingGaps + ' couldn’t be filled (no connection to the route service?) and stay unknown (dotted grey). A route with an unknown part can’t be saved, so it’s never joined by a straight line.' : 'filled with the map’s road route (dashed).');
    const match = a.complete ? findSimilar(a) : null;
    $('rm-preview-stats').innerHTML = `
      <div class="rm-stat"><b>${RS.km(a.distanceM)}</b><span>distance</span></div>
      <div class="rm-stat"><b>${RS.mins(s.travelSec)}</b><span>recorded time</span></div>
      <div class="rm-stat"><b>${Math.round(a.gpsM / Math.max(1, a.distanceM) * 100)}%</b><span>from GPS</span></div>`;
    $('rm-preview-notes').innerHTML = `<p>${esc(gapLine)}</p>`
      + (s.pausedSec ? `<p>Paused for ${RS.mins(s.pausedSec)}; that time isn’t counted.</p>` : '')
      + `<p class="rm-small">${s.stats.kept} GPS readings kept, ${s.stats.inaccurate + s.stats.jumps} skipped as inaccurate, ${s.stats.still} while standing still.</p>`
      + (m ? '' : '<p class="rm-small">The live map isn’t running, so the route can’t be drawn or checked here.</p>')
      + (!draft.filling && a.missingGaps && m ? '<div class="rm-actions"><button type="button" onclick="routeMemory.refill()">Try filling the gap again</button></div>' : '');
    $('rm-same-row').hidden = !match;
    if (match){ $('rm-same-name').textContent = match.name; $('rm-same').checked = true; $('rm-same').dataset.id = match.id; }
    $('rm-save').disabled = !!draft.filling || !a.complete;
  }
  async function fillGaps(){
    if (!draft || !maps()) return;
    draft.filling = true; renderPreview();
    const costing = RS.VEHICLE_CLASSES[$('rm-vehicle').value || RS.vehicleClass(vehicleNow())].costing;
    await Promise.all(draft.sum.gaps.map(async (g, i) => {
      if (draft.fills[i]) return;
      try{ const r = await maps().routesBetween(g.from, g.to, costing); if (r && r[0] && draft) draft.fills[i] = r[0].path; }catch(e){}
    }));
    if (draft){ draft.filling = false; renderPreview(); }
  }
  // a saved route with the same ends and about the same length: offer to add this as another trip
  function findSimilar(a){
    const first = a.path[0], last = a.path[a.path.length - 1];
    return loadPersonal().find(r => r.origin !== 'shared' && RS.matchTrip(r, first, last, { match: { radiusM: 150 } })
      && Math.abs(r.distanceM - a.distanceM) / Math.max(r.distanceM, 1) < 0.12) || null;
  }
  function discardDraft(){
    draft = null;
    maps() && maps().clearOverlay('preview');
    closeSheet('rm-preview');
  }
  async function saveDraft(){
    if (!draft || draft.filling) return;
    const a = draft.assembled || RS.assemble(draft.sum, draft.fills);
    const s = draft.sum;
    if (!RS.canSave(s, CFG, a).ok) return;
    const sameId = !$('rm-same-row').hidden && $('rm-same').checked ? $('rm-same').dataset.id : null;
    let id;
    if (sameId){
      update(sameId, r => { r.trips.push({ at: draft.startedAt, travelSec: s.travelSec }); });
      id = sameId;
      toast('Added as another trip on “' + byId(sameId).name + '”.');
    } else {
      const first = a.path[0], last = a.path[a.path.length - 1];
      const fl = RS.cleanText($('rm-from').value, 80) || 'Start', tl = RS.cleanText($('rm-to').value, 80) || 'End';
      const route = {
        id: newId(), origin: 'recorded', owner: 'this-phone',
        name: RS.cleanText($('rm-name').value, 60) || RS.cleanText($('rm-name').placeholder, 60),
        from: { label: fl, lat: first.lat, lng: first.lng }, to: { label: tl, lat: last.lat, lng: last.lng },
        poly: RS.encode(a.path), distanceM: a.distanceM, gpsM: a.gpsM, mapM: a.mapM,
        gapsFilled: s.gaps.length - a.missingGaps, gapsMissing: a.missingGaps,
        recordedAt: draft.startedAt, vehicle: $('rm-vehicle').value,
        trips: [{ at: draft.startedAt, travelSec: s.travelSec }],
        check: null, unavailableUntil: null, unavailableWhy: null, reports: 0, shares: [],
      };
      const list = loadPersonal(); list.unshift(route);
      if (!savePersonal(list)) return;
      id = route.id;
      toast('Saved to My saved routes. It stays private on this device.');
    }
    draft = null;
    maps() && maps().clearOverlay('preview');
    closeSheet('rm-preview');
    checkRoute(id);
    maps() && maps().refreshRoutes();
  }

  // check a saved route against the road map (Valhalla map matching): real, free, may fail offline
  // a copy saved from someone's link: 'revoked' (the sender removed the link), 'expired', or active
  const linkState = r => r.origin !== 'shared' ? null : r.linkState || (r.linkEnded ? 'expired' : null);
  const isRevoked = r => linkState(r) === 'revoked';
  const checking = new Set();
  const linksOpen = new Set();   // "Share links" sections the user opened stay open when the list redraws
  async function checkRoute(id){
    const r = byId(id), m = maps();
    if (!r || !m || checking.has(id)) return;
    checking.add(id);
    renderSavedRoutes();
    try{
      const res = await m.traceCheck(pathOf(r), RS.VEHICLE_CLASSES[r.vehicle || 'car'].costing);
      update(id, x => { x.check = RS.roadCheck(x.distanceM, res.trip, res.edges, now()); });
    }catch(e){
      toast('Couldn’t reach the route service to check “' + r.name + '”. It stays marked as not checked.');
    }
    checking.delete(id);
    renderSavedRoutes();
    m.refreshRoutes();
  }

  // ---------------------------------------------------------------- with the map's routes
  // called by maps.js for each new trip: saved routes with the same two ends
  function candidatesFor(o, d, mapRoutes){
    const veh = vehicleNow();
    return load().map(r => {
      if (isRevoked(r)) return null;   // a revoked shared route is never offered as a route
      const fit = RS.matchTrip(r, o, d, CFG);
      if (!fit) return null;
      const cmp = RS.compare(r, mapRoutes, { vehicle: veh }, now(), CFG);
      const sec = cmp.estSec || cmp.observedSec || cmp.estimatedSec || Math.round(r.distanceM / 6);
      return {
        id: 'saved-' + r.id, name: r.name, meters: r.distanceM, sec, path: pathOf(r),
        saved: Object.assign({ routeId: r.id, status: RS.status(r, now(), CFG), check: r.check ? r.check.status : null, fit }, cmp),
      };
    }).filter(Boolean);
  }

  // extra lines on a saved route's card (app.js renderRoutes calls this)
  function savedCardHtml(card){
    const s = card.saved;
    if (!s) return '';
    const r = byId(s.routeId);
    const parts = [];
    if (s.estSec) parts.push('Map estimate ' + RS.mins(s.estSec));
    if (s.timeText) parts.push(s.timeText);   // "You took …", "Recorded travel time (by the sender): …" or "Estimated travel time: …"
    if (s.savingSec != null && s.vs) parts.push(Math.abs(s.savingSec) < 60 ? 'About the same time as ' + s.vs
      : RS.mins(Math.abs(s.savingSec)) + (s.savingSec > 0 ? ' faster than ' : ' slower than ') + s.vs);
    const ends = (s.fit.startOff > 50 || s.fit.endOff > 50) ? `<p class="rm-small">Starts ${s.fit.startOff} m and ends ${s.fit.endOff} m from your chosen places.</p>` : '';
    return `<div class="rm-card-extra">
      <div class="badge-row">${r ? statusChip(r) + checkChip(r) : ''}</div>
      <p class="rm-small">${esc(parts.join(' · '))}</p>${ends}
      <p class="rm-verdict ${s.suitable ? '' : 'bad'}">${esc(s.verdict)}. Shorter isn’t always better: check the road notes.</p>
      ${warnList(s.warnings)}
    </div>`;
  }

  // ---------------------------------------------------------------- My saved routes
  const detailsOpen = new Set();   // routes whose "Details" are open stay open when the list redraws
  let showing = null;              // the route drawn on the map from this list
  function openSavedRoutes(){
    if (typeof closeAccount === 'function') closeAccount();
    renderSavedRoutes();
    openSheet('rm-saved');
    syncSharedCopies();
  }
  function closeSavedRoutes(){ closeSheet('rm-saved'); showing = null; maps() && maps().clearOverlay('saved'); }
  function renderSavedRoutes(){
    const el = $('rm-saved-list');
    if (!el) return;
    const own = loadPersonal(), demos = loadDemos(), st = demoStore();
    let html = own.length ? (demos.length ? '<h3 class="rm-group">Your routes</h3>' : '') + own.map(itemHtml).join('')
      : '<p class="rm-empty">No routes of your own yet. Tap <b>Record a route</b> before a trip, then save it at the end.</p>';
    if (demos.length){
      html += `<div class="rm-group-head"><h3 class="rm-group">Demo routes</h3><button type="button" class="rm-link-btn" onclick="routeMemory.hideDemos()">Hide demo routes</button></div>
        <p class="rm-small">Sample routes included with the app, so you can see how saved routes work without recording one. Nobody recorded these trips. Try <b>Use for a trip</b> to compare one with the map’s routes, or <b>Share</b> to see how a link works.</p>`
        + demos.map(itemHtml).join('');
    } else if (st && DEMO_SRC.length){
      html += '<p class="rm-small rm-demo-off">Demo routes are hidden. <button type="button" class="rm-link-btn" onclick="routeMemory.showDemos()">Show demo routes</button></p>';
    }
    el.innerHTML = html;
  }
  function itemHtml(r){
    const demo = RS.isDemo(r), revoked = isRevoked(r), open = detailsOpen.has(r.id);
    const live = (r.shares || []).filter(s => !s.revoked && Date.parse(s.expiresAt) > now());
    const ws = RS.warningsFor(r, null, now(), CFG).filter(w => w !== 'unchecked');
    const time = RS.timeText(r);
    const st = RS.status(r, now(), CFG);
    return `<div class="rm-item${demo ? ' demo' : ''}${showing === r.id ? ' showing' : ''}" data-id="${r.id}">
      ${demo ? '<div class="rm-demo-label">DEMO ROUTE – NOT PERSONALLY RECORDED</div>' : ''}
      <div class="rm-item-name">${esc(r.name)}</div>
      <div class="rm-item-meta"><span class="mono">${RS.km(r.distanceM)}</span>${time ? ' · ' + esc(time) : ''}</div>
      <div class="rm-small rm-ends">${esc(r.from.label)} → ${esc(r.to.label)} · ${esc(RS.VEHICLE_CLASSES[r.vehicle || 'car'].label)}</div>
      <div class="badge-row">${linkState(r) === 'revoked' ? '<span class="rm-chip bad">Revoked / Unavailable</span>' : linkState(r) === 'expired' ? '<span class="rm-chip warn">Link expired</span>' : ''}${demo ? '' : statusChip(r)}${RS.isUnavailable(r, now()) && st !== 'unavailable' ? '<span class="rm-chip st-unavailable">Temporarily unavailable</span>' : ''}${checking.has(r.id) ? '<span class="rm-chip">Checking on the map…</span>' : checkChip(r)}${live.length ? `<span class="rm-chip share">${live.length} share link${live.length > 1 ? 's' : ''} on</span>` : ''}${ws.length && !open ? `<span class="rm-chip warn">${ws.length} road note${ws.length > 1 ? 's' : ''}</span>` : ''}</div>
      ${revoked ? '<p class="rm-warn-box">The person who shared this route removed the link. Your copy is kept so you can look at it, but it isn’t offered for trips or rides. Delete it when you no longer need it.</p>' : ''}
      <div class="rm-main-actions">
        ${revoked ? '' : `<button type="button" class="primary" onclick="routeMemory.use('${r.id}')">Use for a trip</button>`}
        <button type="button" onclick="routeMemory.show('${r.id}')">Show on map</button>
        ${RS.canShare(r) ? `<button type="button" onclick="routeMemory.openShare('${r.id}')">Share</button>` : ''}
        <button type="button" class="rm-more" aria-expanded="${open}" onclick="routeMemory.details('${r.id}')">${open ? 'Less' : 'Details'}</button>
      </div>
      ${open ? detailsHtml(r, ws, live) : ''}
    </div>`;
  }
  function detailsHtml(r, ws, live){
    const demo = RS.isDemo(r), revoked = isRevoked(r);
    const when = demo ? (r.origin === 'shared' ? 'Demo route someone shared with you · saved ' + fmtDate(r.recordedAt) : '')
      : r.origin === 'shared' ? 'Shared with you · saved ' + fmtDate(r.recordedAt)
      : r.testData === true ? 'Added ' + fmtDate(r.recordedAt)
      : 'Recorded ' + fmtDate(r.recordedAt) + ((r.trips || []).length > 1 ? ' · ' + r.trips.length + ' trips' : '');
    return `<div class="rm-details">
      ${r.description ? `<p class="rm-desc">${esc(r.description)}</p>` : ''}
      ${when ? `<p class="rm-small">${esc(when)}</p>` : ''}
      ${demo ? `<p class="rm-small">${esc(RS.STATUS.demo.note)}</p>` : ''}
      ${r.unavailableWhy && RS.isUnavailable(r, now()) ? `<p class="rm-small">Not passable: ${esc(r.unavailableWhy)}</p>` : ''}
      ${warnList(ws)}
      ${linkState(r) === 'expired' ? '<p class="rm-small">The share link has expired. Your saved copy still works on this device.</p>' : ''}
      <div class="rm-actions">
        ${demo ? '' : `<button type="button" onclick="routeMemory.rename('${r.id}')">Rename</button>`}
        ${revoked ? '' : `<button type="button" onclick="routeMemory.toggleUnavailable('${r.id}')">${RS.isUnavailable(r, now()) ? 'Mark available' : 'Not passable now'}</button>`}
        ${!r.check || now() - r.check.at > 864e5 ? `<button type="button" onclick="routeMemory.check('${r.id}')">Check on the map</button>` : ''}
        <button type="button" class="danger" onclick="routeMemory.remove('${r.id}')">${demo && r.origin === 'demo' ? 'Remove demo route' : 'Delete'}</button>
      </div>
      ${live.length || (r.shares || []).length ? sharesHtml(r) : ''}
      ${r.origin === 'shared' && r.sharedFrom && !linkState(r) ? reportHtml(r.id, r.sharedFrom) : ''}
    </div>`;
  }
  function toggleDetails(id){
    if (detailsOpen.has(id)) detailsOpen.delete(id); else detailsOpen.add(id);
    renderSavedRoutes();
  }
  // the list stays open: the route is drawn in the part of the map above it
  function show(id){
    const r = byId(id), m = maps();
    if (!r) return;
    if (!m){ toast('The live map isn’t running, so the route can’t be drawn.'); return; }
    showing = id;
    m.drawOverlay('saved', [{ src: 'saved', points: pathOf(r) }]);
    const listOpen = !$('rm-saved').hidden;
    m.fitPoints(pathOf(r), listOpen ? $('rm-saved') : null);
    renderSavedRoutes();   // the shown route is highlighted in the list (no message over the list's buttons)
    if (!listOpen) toast('Showing “' + r.name + '” on the map' + (RS.isDemo(r) ? ' (demo route).' : '.'));
  }
  function use(id){
    const r = byId(id), m = maps();
    if (!r) return;
    if (isRevoked(r)){ toast('The person who shared this route removed the link, so it can’t be used for a trip. You can still view it or delete it.'); return; }
    if (!m){ toast('The live map isn’t running, so saved routes can’t be used for a trip here.'); return; }
    if (typeof currentStep !== 'undefined' && typeof WIZARD_STEPS !== 'undefined' && WIZARD_STEPS[currentStep] !== 'plan'){
      toast('Finish or leave the current ride first, then use the route from the trip planner.'); return;
    }
    closeSavedRoutes();
    m.clearOverlay('saved');
    m.setPlaces(r.from, r.to);
    toast('“' + r.name + '” will show next to the map’s routes' + (RS.isDemo(r) ? ', marked as a demo route' : '') + '. Pick the one you want.');
  }
  function rename(id){
    const r = byId(id);
    if (!r || RS.isDemo(r)) return;   // a demo keeps its name
    const name = RS.cleanText(window.prompt('New name for this route', r.name) || '', 60);
    if (!name) return;
    update(id, x => { x.name = name; });
    renderSavedRoutes();
    maps() && maps().refreshRoutes();
  }
  function remove(id){
    const r = byId(id);
    if (!r) return;
    const live = (r.shares || []).filter(s => !s.revoked && Date.parse(s.expiresAt) > now());
    const demo = isDemoId(id);
    const q = demo ? 'Remove the demo route “' + r.name + '”? Your own routes aren’t affected. You can bring demo routes back from this list.'
      : 'Delete “' + r.name + '” from this device?';
    if (!window.confirm(q + (live.length ? ' Its share links will be removed too.' : ''))) return;
    live.forEach(s => revokeLink(id, s.id, true));
    if (demo){
      const st = demoStore();
      if (st){ st.routes = st.routes.filter(x => x.id !== id); if (!st.removed.includes(id)) st.removed.push(id); saveDemoStore(st); }
    } else savePersonal(loadPersonal().filter(x => x.id !== id));
    detailsOpen.delete(id);
    if (showing === id){ showing = null; maps() && maps().clearOverlay('saved'); }
    renderSavedRoutes();
    maps() && maps().refreshRoutes();
  }
  // hide all demo routes (their live share links are removed: hidden routes can't be managed)
  function hideDemos(){
    const demos = loadDemos();
    if (!demos.length) return;
    const live = demos.flatMap(r => (r.shares || []).filter(s => !s.revoked && Date.parse(s.expiresAt) > now()).map(s => [r.id, s.id]));
    if (!window.confirm('Hide the demo routes? Your own routes aren’t affected. You can show them again from this list.' + (live.length ? ' Their share links will be removed.' : ''))) return;
    live.forEach(([rid, sid]) => revokeLink(rid, sid, true));
    const st = demoStore();
    if (st){ st.hidden = true; saveDemoStore(st); }
    if (showing && DEMO_IDS.has(showing)){ showing = null; maps() && maps().clearOverlay('saved'); }
    renderSavedRoutes();
    maps() && maps().refreshRoutes();
  }
  // bring the demo routes back: any removed one is added again, once (never a duplicate)
  function showDemos(){
    const st = demoStore() || { v: 1, hidden: false, removed: [], routes: [] };
    st.hidden = false;
    DEMO_SRC.forEach(d => { if (!st.routes.some(r => r.id === d.id)) st.routes.push(demoRoute(d, now())); });
    st.removed = [];
    saveDemoStore(st);
    renderSavedRoutes();
    maps() && maps().refreshRoutes();
  }
  function toggleUnavailable(id){
    const r = byId(id);
    if (!r) return;
    if (RS.isUnavailable(r, now())){ update(id, x => { x.unavailableUntil = null; x.unavailableWhy = null; }); }
    else {
      const why = window.prompt('What’s wrong? (for example: road closed, gate locked, one-way)', '');
      if (why === null) return;
      update(id, x => { x.unavailableUntil = now() + 14 * 864e5; x.unavailableWhy = RS.cleanText(why, 80); });   // 14 days, then it shows again
      toast('Marked as not passable for 14 days. It won’t be suggested until then.');
    }
    renderSavedRoutes();
    maps() && maps().refreshRoutes();
  }

  // ---------------------------------------------------------------- sharing
  let shareFor = null;
  function openShare(id){
    const r = byId(id);
    if (!r) return;
    if (!RS.canShare(r)){ toast(r.testData === true ? 'Test routes can’t be shared.' : 'This route can’t be shared from here.'); return; }
    shareFor = id;
    const demo = RS.isDemo(r);
    $('rm-share-title').textContent = demo ? RS.demoName(r.name) : r.name;
    $('rm-share-demo').hidden = !demo;
    $('rm-share-from').value = r.from.label;
    $('rm-share-to').value = r.to.label;
    $('rm-share-name').checked = false;
    $('rm-share-owner').value = (typeof profile !== 'undefined' && profile.name) ? profile.name : '';
    $('rm-share-owner-row').hidden = true;
    $('rm-share-hide').checked = true;
    $('rm-share-expiry').value = String(demo ? 1 : CFG.share.defaultExpiryDays);   // a demo link: shortest by default
    $('rm-share-result').innerHTML = '';
    $('rm-share-create').disabled = false;
    $('rm-share-server').hidden = !!SHARE_API;
    const ws = RS.warningsFor(r, null, now(), CFG);
    $('rm-share-unverified').hidden = !(ws.includes('unchecked') || ws.includes('mismatch') || ws.includes('not-on-map') || (r.check && r.check.status !== 'matched'));
    closeSheet('rm-saved');
    openSheet('rm-share');
  }
  function shareOptions(){
    return {
      fromLabel: $('rm-share-from').value, toLabel: $('rm-share-to').value,
      includeName: $('rm-share-name').checked, ownerName: $('rm-share-owner').value,
      hideEnds: $('rm-share-hide').checked, expiryDays: Number($('rm-share-expiry').value),
    };
  }
  async function createLink(){
    const r = byId(shareFor);
    if (!r) return;
    const btn = $('rm-share-create');
    if (!SHARE_API){
      $('rm-share-result').innerHTML = '<p class="rm-warn-box">Share links need the Rider’s Stop server, which isn’t set up in this build. You can still send the route details as text (without a link).</p>' + sendButtons(RS.shareText(RS.sharePayload(r, shareOptions(), now(), CFG), ''));
      return;
    }
    btn.disabled = true;
    $('rm-share-result').innerHTML = '<p class="rm-small">Creating the link…</p>';
    const payload = RS.sharePayload(r, shareOptions(), now(), CFG);
    try{
      const post = p => fetch(SHARE_API + '/v1/routes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
      let res = await post(payload);
      let body = await res.json().catch(() => ({}));
      // a Worker from before the "demo" status: send the status it knows. The name still starts with
      // "DEMO ROUTE –", so the link, message and page keep saying it's a demo route.
      if (res.status === 400 && body.error === 'bad_status' && payload.status === 'demo' && payload.name.startsWith(RS.DEMO_PREFIX)){
        res = await post(Object.assign({}, payload, { status: 'personal' }));
        body = await res.json().catch(() => ({}));
      }
      if (!res.ok) throw Object.assign(new Error(body.error || 'http ' + res.status), { status: res.status, code: body.error });
      const link = SITE + '/route#' + body.id;
      update(r.id, x => { (x.shares = x.shares || []).push({ id: body.id, key: body.key, expiresAt: body.expiresAt, createdAt: now(), includeName: payload.ownerName != null, endsHidden: payload.endsHidden, revoked: false }); });
      const text = RS.shareText(payload, link);
      $('rm-share-result').innerHTML = `<p class="rm-ok">Link ready. Anyone with this link can see this route until ${esc(fmtDate(Date.parse(body.expiresAt)))}, or until you remove it.</p>
        <input type="text" class="rm-link" readonly value="${esc(link)}" onclick="this.select()">` + sendButtons(text, link);
    }catch(e){
      btn.disabled = false;
      $('rm-share-result').innerHTML = `<p class="rm-warn-box">${esc(e.status === 429 ? 'Too many links were made from this network today. Try again tomorrow.'
        : e.status === 400 ? 'This route couldn’t be shared (' + (e.code || 'invalid') + ').' : 'Couldn’t reach the Rider’s Stop server. Check your connection and try again.')}</p>`;
    }
  }
  function sendButtons(text, link){
    sendButtons.last = { text, link };
    const enc = encodeURIComponent(text);
    return `<div class="rm-send">
      <button type="button" class="primary" onclick="routeMemory.nativeShare()">Share…</button>
      <a class="rm-send-btn" href="https://wa.me/?text=${enc}" target="_blank" rel="noopener">WhatsApp</a>
      <a class="rm-send-btn" href="https://t.me/share/url?url=${encodeURIComponent(link || '')}&text=${encodeURIComponent(link ? text.replace('\n\nView this route: ' + link, '') : text)}" target="_blank" rel="noopener">Telegram</a>
      <a class="rm-send-btn" href="sms:?body=${enc}">SMS</a>
      <button type="button" onclick="routeMemory.copy()">Copy</button>
    </div>`;
  }
  // Android's share sheet (WhatsApp, Telegram, SMS and any other app), else the browser's
  async function nativeShare(){
    const s = sendButtons.last;
    if (!s) return;
    try{
      if (SharePlugin){ await SharePlugin.share({ title: 'Rider’s Stop route', text: s.text, dialogTitle: 'Share route' }); return; }
      if (navigator.share){ await navigator.share({ title: 'Rider’s Stop route', text: s.text }); return; }
    }catch(e){ if (e && /cancel|abort/i.test(String(e.message || e.name))) return; }
    copy();
  }
  async function copy(){
    const s = sendButtons.last;
    if (!s) return;
    if (await copyText(s.text)){ toast('Copied. Paste it into any chat.'); return; }
    // the browser blocked copying: show the text so it can be copied by hand
    if (typeof window.prompt === 'function') window.prompt('Copy this message:', s.text);
    else toast('Couldn’t copy here: select the link and copy it.');
  }
  async function copyText(text){
    try{ if (navigator.clipboard && navigator.clipboard.writeText){ await navigator.clipboard.writeText(text); return true; } }catch(e){}
    try{
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    }catch(e){ return false; }
  }
  function sharesHtml(r){
    const rows = (r.shares || []).slice().reverse().map(s => {
      const expired = Date.parse(s.expiresAt) <= now();
      const state = s.revoked ? 'Removed' : expired ? 'Expired' : 'On until ' + fmtDate(Date.parse(s.expiresAt));
      const why = s.info && s.info.byReason ? RS.REPORT_REASONS.filter(([k]) => s.info.byReason[k]).map(([k, l]) => l + (s.info.byReason[k] > 1 ? ' ×' + s.info.byReason[k] : '')).join(', ') : '';
      const info = s.info ? ` · ${s.info.views} view${s.info.views === 1 ? '' : 's'}${s.info.reports ? ` · <b>${s.info.reports} problem report${s.info.reports > 1 ? 's' : ''}</b>${why ? ' (' + esc(why) + ')' : ''}` : ''}` : '';
      return `<div class="rm-link-row"><span>${esc(state)}${s.includeName ? ' · with your name' : ''}${info}</span>
        ${!s.revoked && !expired ? `<button type="button" onclick="routeMemory.linkInfo('${r.id}','${s.id}')">Views</button><button type="button" class="danger" onclick="routeMemory.revoke('${r.id}','${s.id}')">Remove link</button>` : ''}</div>`;
    }).join('');
    return `<details class="rm-links"${linksOpen.has(r.id) ? ' open' : ''} ontoggle="routeMemory._links('${r.id}', this.open)"><summary>Share links</summary>${rows}<p class="rm-small">Anyone who has a link can see that route. Removing a link deletes the route from the server.</p></details>`;
  }
  async function revokeLink(routeId, shareId, quiet){
    const r = byId(routeId), s = r && (r.shares || []).find(x => x.id === shareId);
    if (!s || !SHARE_API) return false;
    if (!quiet && !window.confirm('Remove this link? People who have it won’t be able to open the route any more.')) return false;
    try{
      const res = await fetch(SHARE_API + '/v1/routes/' + shareId, { method: 'DELETE', headers: { 'X-Share-Key': s.key } });
      if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error('http ' + res.status);
      if (byId(routeId)) update(routeId, x => { const y = x.shares.find(q => q.id === shareId); if (y){ y.revoked = true; delete y.key; } });
      if (!quiet){ toast('Link removed. The route was deleted from the server.'); renderSavedRoutes(); }
      return true;
    }catch(e){
      if (!quiet) toast('Couldn’t reach the server, so the link is still on. Try again when you’re online.');
      return false;
    }
  }
  async function linkInfo(routeId, shareId){
    const r = byId(routeId), s = r && (r.shares || []).find(x => x.id === shareId);
    if (!s || !SHARE_API) return;
    try{
      const res = await fetch(SHARE_API + '/v1/routes/' + shareId, { headers: { 'X-Share-Key': s.key } });
      const body = await res.json().catch(() => ({}));
      if (res.status === 410){ update(routeId, x => { const y = x.shares.find(q => q.id === shareId); if (y) y.revoked = body.error === 'link_revoked'; if (y && body.error === 'link_expired') y.expiresAt = new Date(now()).toISOString(); }); renderSavedRoutes(); return; }
      if (!res.ok) throw new Error('http ' + res.status);
      update(routeId, x => {
        const y = x.shares.find(q => q.id === shareId);
        if (y) y.info = { views: body.views || 0, reports: (body.reports && body.reports.total) || 0, byReason: body.reports && body.reports.byReason };
        x.reports = x.shares.reduce((n, q) => n + ((q.info && q.info.reports) || 0), 0);
      });
      renderSavedRoutes();
    }catch(e){ toast('Couldn’t reach the server to see the link’s views.'); }
  }

  // ---------------------------------------------------------------- a link someone shared with you
  let incoming = null;
  async function openSharedLink(id){
    if (!/^[A-Za-z0-9_-]{22}$/.test(id || '')) return;
    openSheet('rm-incoming');
    $('rm-in-body').innerHTML = '<p class="rm-small">Opening the shared route…</p>';
    if (!SHARE_API){ $('rm-in-body').innerHTML = '<p class="rm-warn-box">This build isn’t connected to the Rider’s Stop server, so shared links can’t be opened here.</p>'; return; }
    try{
      const res = await fetch(SHARE_API + '/v1/routes/' + id);
      const body = await res.json().catch(() => ({}));
      if (res.status === 410){ $('rm-in-body').innerHTML = `<p class="rm-warn-box">${body.error === 'link_revoked' ? 'The person who shared this route has removed the link.' : 'This link has expired.'}</p>`; return; }
      if (!res.ok){ $('rm-in-body').innerHTML = '<p class="rm-warn-box">This link doesn’t exist. Check that it was copied in full.</p>'; return; }
      incoming = { id, data: body };
      const rt = body.route, path = RS.decode(rt.poly);
      const m = maps();
      if (m){ m.drawOverlay('incoming', [{ src: 'saved', points: path }]); m.fitPoints(path); }
      const warn = (rt.warnings || []).map(w => RS.WARNINGS[w]).filter(Boolean);
      if (rt.senderCheck !== 'matched') warn.unshift('Not verified: the sender’s app didn’t confirm that it matches the road map.');
      if (body.reports && body.reports.total) warn.unshift(body.reports.total + ' people reported a problem with this route recently.');
      const demo = RS.isDemoShare(rt);
      $('rm-in-body').innerHTML = `${demo ? `<div class="rm-demo-label">${esc(RS.STATUS.demo.label)}</div><p class="rm-small">Sample data from Rider’s Stop, shared to show how route sharing works. Nobody recorded this trip.</p>` : ''}<h3>${esc(rt.name)}</h3>
        <p class="rm-small">${esc(rt.from || 'Start')} → ${esc(rt.to || 'End')}${rt.ownerName ? ' · shared by ' + esc(rt.ownerName) : ''}</p>
        <div class="rm-stats-row"><div class="rm-stat"><b>${RS.km(rt.distanceM)}</b><span>distance</span></div>
        ${rt.travelSec && !demo ? `<div class="rm-stat"><b>${RS.mins(rt.travelSec)}</b><span>recorded by the sender</span></div>` : ''}
        ${rt.estSec ? `<div class="rm-stat"><b>${RS.mins(rt.estSec)}</b><span>estimated</span></div>` : ''}</div>
        <div class="badge-row">${demo ? '' : '<span class="rm-chip st-shared">Shared with you</span>'}${rt.senderCheck === 'matched' ? '<span class="rm-chip good">Matched the road map (sender’s check)</span>' : '<span class="rm-chip warn">Not verified</span>'}</div>
        ${warn.length ? `<ul class="rm-warn">${warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        ${rt.endsHidden ? '<p class="rm-small">The first and last stretch are hidden for the sender’s privacy.</p>' : ''}
        <p class="rm-small">Check the road yourself before you rely on it. Shorter isn’t always safer.</p>
        <div class="rm-actions"><button type="button" class="primary" onclick="routeMemory.keepIncoming()">Save to my routes</button>
        <button type="button" onclick="routeMemory.closeIncoming()">Close</button></div>
        ${reportHtml('in', id)}`;
    }catch(e){
      $('rm-in-body').innerHTML = '<p class="rm-warn-box">Couldn’t reach the Rider’s Stop server. Check your connection and try again.</p>';
    }
  }
  function keepIncoming(){
    if (!incoming) return;
    const rt = incoming.data.route, path = RS.decode(rt.poly), demo = RS.isDemoShare(rt);
    if (loadPersonal().some(r => r.sharedFrom === incoming.id)){ toast('Already in My saved routes.'); return; }
    const route = {
      id: newId(), origin: 'shared', sharedFrom: incoming.id, owner: 'someone-else',
      demo: demo || undefined,   // a demo route someone shared: it stays labelled as a demo
      name: demo ? RS.demoName(rt.name) : rt.name, from: { label: rt.from || 'Start', lat: path[0].lat, lng: path[0].lng },
      to: { label: rt.to || 'End', lat: path[path.length - 1].lat, lng: path[path.length - 1].lng },
      poly: rt.poly, distanceM: rt.distanceM, recordedAt: now(), vehicle: rt.vehicle || 'car',
      // the sender's recorded time stays the sender's (never "You took"); with only an estimate, it stays an estimate
      trips: rt.travelSec && !demo ? [{ at: now(), travelSec: rt.travelSec, by: 'sender' }] : rt.estSec ? [{ at: now(), travelSec: rt.estSec, estimated: true }] : [], check: null, reports: (incoming.data.reports || {}).total || 0, shares: [],
    };
    const list = loadPersonal(); list.unshift(route); savePersonal(list);
    closeIncoming();
    toast(demo ? 'Saved. It stays marked as a demo route and will be checked on the map.' : 'Saved. It’s marked “Shared with you” and will be checked on the map.');
    checkRoute(route.id);
  }
  // report a problem with a shared route (the same reasons as the web page)
  function reportHtml(key, shareId){
    return `<details class="rm-report"><summary class="rm-small">Report a problem with this route</summary>
      <div class="rm-actions"><select id="rm-rep-${key}" aria-label="What’s wrong"><option value="">What’s wrong?</option>${RS.REPORT_REASONS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
      <button type="button" onclick="routeMemory.report('${shareId}','${key}')">Send</button></div><p class="rm-small" id="rm-rep-out-${key}" role="status"></p></details>`;
  }
  async function sendReport(shareId, key){
    const sel = $('rm-rep-' + key), out = $('rm-rep-out-' + key);
    if (!sel || !out) return;
    if (!sel.value){ out.textContent = 'Choose what’s wrong first.'; return; }
    if (!SHARE_API){ out.textContent = 'This build isn’t connected to the Rider’s Stop server.'; return; }
    try{
      const res = await fetch(SHARE_API + '/v1/routes/' + shareId + '/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: sel.value }) });
      out.textContent = res.ok ? 'Thanks. The person who shared it will see that a problem was reported.'
        : res.status === 410 ? 'This link has been removed or has expired.' : res.status === 429 ? 'Too many reports from this network today.' : 'Couldn’t send the report.';
    }catch(e){ out.textContent = 'Couldn’t reach the server. Try again later.'; }
  }

  // A copy saved from someone's link is marked when the link ends, never deleted: "Revoked /
  // Unavailable" when the sender removed it (no longer offered for trips or rides), "Link expired"
  // when it ran out. The recipient deletes the copy themselves. Checked at most every 6 hours,
  // without counting as a view and without sending any route data.
  async function syncSharedCopies(force){
    if (!SHARE_API) return;
    const due = load().filter(r => r.origin === 'shared' && r.sharedFrom && !linkState(r) && (force || !r.linkCheckedAt || now() - r.linkCheckedAt > 6 * 3600e3));
    const revoked = [];
    for (const r of due){
      try{
        const res = await fetch(SHARE_API + '/v1/routes/' + r.sharedFrom + '/status');
        if (res.status === 429) break;
        const body = await res.json().catch(() => ({}));
        if (res.status === 410){
          const why = body.error === 'link_revoked' ? 'revoked' : 'expired';
          update(r.id, x => { x.linkState = why; delete x.linkEnded; x.linkCheckedAt = now(); });
          if (why === 'revoked') revoked.push(r.name);
          continue;
        }
        // 404 (an older Worker, or a record past its 30 days) changes nothing: the copy stays
        if (res.ok || res.status === 404) update(r.id, x => { x.linkCheckedAt = now(); });
      }catch(e){ break; }   // offline: try again next time
    }
    if (revoked.length){
      toast(revoked.length === 1 ? 'The person who shared “' + revoked[0] + '” removed the link. Your copy is kept, marked Revoked / Unavailable.' : revoked.length + ' shared links were removed by their senders. Your copies are kept, marked Revoked / Unavailable.');
      // take it out of the trip planner's route list if it was there (never during a ride)
      const planning = typeof WIZARD_STEPS === 'undefined' || typeof currentStep === 'undefined' || WIZARD_STEPS[currentStep] === 'plan' || WIZARD_STEPS[currentStep] === 'compare';
      if (planning && maps() && maps().refreshRoutes) maps().refreshRoutes();
    }
    if (due.length && $('rm-saved') && !$('rm-saved').hidden) renderSavedRoutes();
  }

  function closeIncoming(){ incoming = null; closeSheet('rm-incoming'); maps() && maps().clearOverlay('incoming'); }

  // links: https://…/route#<id> opens route.html; the app gets ridersstop://route/<id>,
  // and the website's planner gets /#shared=<id>
  function linkFromUrl(u){
    const m = /(?:[#&]shared=|ridersstop:\/\/route\/|\/route#)([A-Za-z0-9_-]{22})/.exec(String(u || ''));
    return m ? m[1] : null;
  }

  // ---------------------------------------------------------------- another way, during the ride
  // In a real service the driver's app would send this. Rides here are simulated, so the
  // suggestion is made on this phone and shown to the rider, who decides.
  let proposal = null;
  async function suggestOtherWay(){
    const m = maps(), box = $('rm-reroute');
    if (!m){ toast('The live map isn’t running, so other ways can’t be worked out here.'); return; }
    const pos = m.ridePosition(), c = m.chosenPoints();
    if (!pos || !c.to){ toast('Start the ride first.'); return; }
    box.hidden = false;
    box.innerHTML = '<p class="rm-small">Looking for other ways to the drop…</p>';
    const cur = RS.remainder(pos.path, pos.here);
    const card = (typeof routes !== 'undefined' ? routes : []).find(x => x.id === selectedRoute);   // app.js state
    const curSec = card ? Math.round(card.eta * 60 * cur.meters / Math.max(1, RS.pathLength(pos.path))) : null;
    const options = [];
    // 1. your saved routes that pass near here and end at the drop
    load().forEach(r => {
      if (RS.isUnavailable(r, now()) || isRevoked(r)) return;
      const p = pathOf(r);
      if (RS.dist(p[p.length - 1], c.to) > CFG.match.radiusM) return;
      const rest = RS.remainder(p, pos.here);
      if (!rest || rest.offM > 150 || rest.meters < 200) return;
      const frac = rest.meters / Math.max(1, r.distanceM);
      // the time basis is named: a map estimate, a recorded trip (yours or the sender's), or a stored estimate
      const kind = RS.timeKind(r), base = (r.check && r.check.estSec) || RS.observedSec(r) || RS.estimatedSec(r);
      const basis = r.check && r.check.estSec ? 'map estimate' : kind === 'you' ? 'your recorded trips' : kind === 'sender' ? 'recorded by the sender' : kind === 'estimated' ? (r.testData ? 'estimate, test route' : RS.isDemo(r) ? 'estimate, demo route' : 'estimate') : 'no time known';
      options.push({ kind: 'saved', demo: RS.isDemo(r), name: r.name, path: rest.path, meters: rest.meters, sec: base ? Math.round(base * frac) : null,
        verified: r.check && r.check.status === 'matched', basis, routeId: r.id });
    });
    // 2. the map's road routes from here (Valhalla), other than the one you're on
    try{
      const costing = RS.VEHICLE_CLASSES[RS.vehicleClass(vehicleNow())].costing;
      const alts = await m.routesBetween(pos.here, c.to, costing);
      alts.forEach(a => {
        if (Math.abs(a.meters - cur.meters) / Math.max(cur.meters, 1) < 0.03) return;   // about the same way
        options.push({ kind: 'map', name: a.name, path: a.path, meters: Math.round(a.meters), sec: Math.round(a.sec), verified: true, basis: 'map estimate' });
      });
    }catch(e){ /* offline: saved routes only */ }
    if (!options.length){ box.innerHTML = '<p class="rm-small">No other way found from here. Keep to the current route.</p><div class="rm-actions"><button type="button" onclick="routeMemory.closeReroute()">OK</button></div>'; return; }
    // best saving in time where known, else in distance; the rider still decides
    options.forEach(o => { o.saveSec = o.sec != null && curSec != null ? curSec - o.sec : null; o.saveM = cur.meters - o.meters; });
    options.sort((a, b) => (b.saveSec != null ? b.saveSec : b.saveM / 8) - (a.saveSec != null ? a.saveSec : a.saveM / 8));
    proposal = Object.assign({ cur, curSec }, options[0]);
    m.drawOverlay('proposal', [{ src: 'proposal', points: proposal.path }]);
    m.fitPoints(proposal.path.concat([pos.here]));
    renderProposal();
  }
  function renderProposal(){
    const p = proposal, box = $('rm-reroute');
    if (!p) return;
    const dm = p.saveM, ds = p.saveSec;
    const time = ds == null ? 'time not known' : Math.abs(ds) < 60 ? 'about the same time' : RS.mins(Math.abs(ds)) + (ds > 0 ? ' faster' : ' slower');
    box.innerHTML = `<div class="rm-alert"><strong>Another way suggested</strong>
      <span class="rm-small">Demo: in a real ride your driver would send this. Here it’s made on this device.</span></div>
      <p><b>${esc(p.name)}</b>${p.kind === 'saved' ? (p.demo ? ' (demo route, not personally recorded)' : ' (your saved route)') : ''}</p>
      <p class="mono">${RS.km(p.meters)} to go instead of ${RS.km(p.cur.meters)} · ${esc(time)} (${esc(p.basis)})</p>
      <p class="rm-small">${dm > 0 ? RS.km(dm) + ' shorter' : RS.km(-dm) + ' longer'}. Your fare doesn’t change.</p>
      ${p.verified ? '' : '<p class="rm-warn-box">Not verified: this way hasn’t been matched to the road map. It may use a one-way, private or closed road.</p>'}
      <p class="rm-small">Dashed orange on the map. Nothing changes unless you agree.</p>
      <div class="rm-actions"><button type="button" class="primary" onclick="routeMemory.acceptReroute()">Take this way</button>
      <button type="button" onclick="routeMemory.rejectReroute()">Keep my route</button></div>`;
  }
  function acceptReroute(){
    const m = maps();
    if (!proposal || !m) return;
    const ok = m.rerouteRide(proposal.path);
    const name = proposal.name;
    proposal = null;
    $('rm-reroute').innerHTML = ok ? `<p class="rm-ok">You agreed: the ride now follows ${esc(name)} to your drop.</p>` : '<p class="rm-warn-box">The ride couldn’t be changed. Keep to the current route.</p>';
    setTimeout(() => { if (!proposal) $('rm-reroute').hidden = true; }, 5000);
  }
  function rejectReroute(){
    proposal = null;
    maps() && maps().clearOverlay('proposal');
    $('rm-reroute').innerHTML = '<p class="rm-small">Kept your route. Nothing changed.</p>';
    setTimeout(() => { if (!proposal) $('rm-reroute').hidden = true; }, 3000);
  }
  function closeReroute(){ proposal = null; $('rm-reroute').hidden = true; maps() && maps().clearOverlay('proposal'); }
  document.addEventListener('ridecheckpoint', () => { if (proposal) closeReroute(); });   // the car moved: work it out again

  // ---------------------------------------------------------------- sheets
  const SHEETS = ['rm-saved', 'rm-preview', 'rm-share', 'rm-incoming'];
  // In a browser, an open sheet adds one history entry, so the phone's Back button (or the browser's)
  // closes the sheet instead of leaving the planner. The Android app uses native.js for Back.
  const webBack = !isNative && !!(window.history && history.pushState);
  let fromPop = false;
  function openSheet(id){
    SHEETS.forEach(s => { if (s !== id) $(s).hidden = true; }); $(id).hidden = false; $('rm-scrim').hidden = false;
    $('rm-scrim').classList.toggle('light', id === 'rm-saved');   // the saved list keeps the map visible above it
    if (webBack && !(history.state && history.state.rmSheet)) history.pushState({ rmSheet: true }, '');
  }
  function closeSheet(id){
    $(id).hidden = true;
    if (SHEETS.every(s => $(s).hidden)){
      $('rm-scrim').hidden = true;
      // drop the entry the sheet added, unless another sheet opens straight away (e.g. My saved routes → Share)
      if (webBack && !fromPop) setTimeout(() => { if (!sheetOpen() && history.state && history.state.rmSheet) history.back(); }, 0);
    }
  }
  if (webBack) window.addEventListener('popstate', () => {
    if (!sheetOpen()) return;
    fromPop = true;
    try{ closeTop(); }finally{ fromPop = false; }
    if (sheetOpen()) history.pushState({ rmSheet: true }, '');   // e.g. "Discard this recording?" answered No
  });
  function sheetOpen(){ return SHEETS.some(s => !$(s).hidden); }
  // Android Back / tapping outside: close the top sheet (a preview isn't thrown away by accident)
  function closeTop(){
    const open = SHEETS.find(s => !$(s).hidden);
    if (!open) return false;
    if (open === 'rm-preview'){ if (window.confirm('Discard this recording?')) discardDraft(); return true; }
    if (open === 'rm-incoming') closeIncoming(); else if (open === 'rm-saved') closeSavedRoutes(); else closeSheet(open);
    return true;
  }

  window.routeMemory = {
    candidatesFor, savedCardHtml, start: startRecording, pause: pauseRecording, resume: resumeRecording, stop: stopRecording,
    save: saveDraft, discard: discardDraft, refill: fillGaps, open: openSavedRoutes, close: closeSavedRoutes, show, use, rename, remove,
    details: toggleDetails, hideDemos, showDemos,
    toggleUnavailable, check: checkRoute, openShare, createLink, nativeShare, copy, revoke: revokeLink, linkInfo,
    openShared: openSharedLink, keepIncoming, closeIncoming, linkFromUrl, report: sendReport, syncShared: syncSharedCopies, suggest: suggestOtherWay,
    acceptReroute, rejectReroute, closeReroute, sheetOpen, closeTop, recording: () => !!rec,
    _links: (id, open) => { if (open) linksOpen.add(id); else linksOpen.delete(id); },
    _load: load, _loadPersonal: loadPersonal, _demoStore: demoStore,   // tests
  };

  // ---------------------------------------------------------------- start-up
  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
  function init(){
    if (init.done) return;
    init.done = true;
    seedDemos();   // first open only
    $('rm-share-name') && $('rm-share-name').addEventListener('change', e => { $('rm-share-owner-row').hidden = !e.target.checked; });
    // a link opened in the website's planner (/#shared=<id>)
    if (load().some(r => r.origin === 'shared')) setTimeout(() => syncSharedCopies(), 3000);
    const id = linkFromUrl(location.hash);
    if (id){ history.replaceState(null, '', location.pathname + location.search); setTimeout(() => openSharedLink(id), 800); }
    // a share link pasted into a tab where the planner is already open only changes the "#" part
    window.addEventListener('hashchange', () => {
      const sid = linkFromUrl(location.hash);
      if (sid){ history.replaceState(null, '', location.pathname + location.search); openSharedLink(sid); }
    });
    // the Android app opened by a ridersstop://route/<id> link
    if (isNative){
      const App = Cap.registerPlugin('App');
      App.addListener('appUrlOpen', e => { const sid = linkFromUrl(e && e.url); if (sid) openSharedLink(sid); });
      App.getLaunchUrl && App.getLaunchUrl().then(r => { const sid = linkFromUrl(r && r.url); if (sid) setTimeout(() => openSharedLink(sid), 800); }).catch(() => {});
    }
  }
})();
