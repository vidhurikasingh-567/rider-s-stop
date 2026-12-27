// Live map with OpenStreetMap services: free, no API key, no card.
//   Map display:   MapLibre GL JS (bundled in vendor/maplibre) + OpenFreeMap styles
//   Place search:  Geoapify autocomplete through the Rider's Stop Worker (worker/, key kept
//                  on the server) when searchProxyUrl is set; Photon as the backup (or the
//                  main search without the Worker); recent + saved places on the phone;
//                  OpenStreetMap's Nominatim for one-off lookups only. Photon / Nominatim
//                  also give the address of a tapped point.
//   Routes:        Valhalla (up to 3 routes, distance, estimated time), plus your own saved
//                  routes for the same trip (js/route-memory.js, js/route-ui.js); Valhalla's
//                  map matching (trace_route / trace_attributes) checks recorded routes
// Also: live GPS position, tap / drag to pick, distance-based fares (app.js).
// If the map is switched off in www/js/config.js, or can't load (offline, no WebGL),
// the built-in demo map stays.
(function(){
  const cfg = window.RIDERS_STOP_CONFIG || {};
  const M = Object.assign({
    enabled: true,
    styleLight: 'https://tiles.openfreemap.org/styles/liberty',
    styleDark:  'https://tiles.openfreemap.org/styles/dark',
    searchUrl:  'https://photon.komoot.io',
    routingUrl: 'https://valhalla1.openstreetmap.de',
  }, cfg.map || {});
  const REGION = String(cfg.region || 'IN').toUpperCase();
  const REGION_BBOX = { IN: '68.1,6.5,97.4,35.5' }[REGION] || '';
  const $ = id => document.getElementById(id);

  const statusEl = $('map-status');
  function setStatus(msg, kind){
    statusEl.textContent = msg || '';
    statusEl.dataset.kind = kind || 'info';
    statusEl.hidden = !msg;
  }

  // On-phone search data: recent places (name + point, at most 10), a 24-hour cache of
  // search answers, and today's request counts (numbers only). The menu can clear them.
  const RECENT_KEY = 'ridersStopRecentPlaces', SEARCH_CACHE_KEY = 'ridersStopSearchCache', USAGE_KEY = 'ridersStopSearchUsage';
  function readStore(k, d){ try{ const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; }catch(e){ return d; } }
  function writeStore(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){ /* storage full / blocked */ } }
  window.clearRecentSearches = () => {
    try{ localStorage.removeItem(RECENT_KEY); localStorage.removeItem(SEARCH_CACHE_KEY); }catch(e){}
  };
  window.searchUsageToday = () => readStore(USAGE_KEY, {});

  if (!M.enabled){
    setStatus('Live map is switched off (www/js/config.js).', 'info');
    return;
  }

  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const Geo = isNative ? Cap.registerPlugin('Geolocation') : null;

  const S = {
    live: false, lib: null, map: null,
    // location is set only by an explicit choice: a picked suggestion, a tap / drag / GPS pin,
    // or a demo saved place. picked: the label you chose; provider: where the place came from
    // (geoapify / photon / map / saved), for the data attribution.
    from: { location: null, picked: null, provider: null }, to: { location: null, picked: null, provider: null },
    tapTarget: 'from',
    markers: { from: null, to: null },
    routes: [],
    suggestTimer: null, suggestAbort: null, suggestSeq: 0,
    routeTimer: null, routeSeq: 0,
    gps: { allowed: false, watchId: null, last: null, accuracy: 30, marker: null, waiters: [] },
  };

  const toLL = p => p ? ({ lat: Number(p.lat), lng: Number(p.lng != null ? p.lng : p.lon) }) : null;
  const lngLat = ll => [ll.lng, ll.lat];
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const esc = s => escapeHtml(s);   // from app.js
  const uniq = arr => arr.filter((v, i) => v && arr.indexOf(v) === i);

  // ---------------------------------------------------------------- start
  async function loadLib(){
    if (window.maplibregl) return window.maplibregl;
    return import(new URL('vendor/maplibre/maplibre-gl.mjs', document.baseURI).href);
  }

  async function init(){
    try{
      S.lib = await loadLib();
    }catch(e){
      console.warn('MapLibre failed to load', e);
      return fail('The map couldn\'t start on this device.');
    }

    $('map-live-wrap').hidden = false;
    const dark = window.themeIsDark ? window.themeIsDark() : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const st = chosenState();
    const c = (st && st.n !== 'Karnataka') ? { lat: st.c[0], lng: st.c[1] } : (cfg.defaultCenter || { lat: 12.9716, lng: 77.5946 });

    try{
      S.map = new S.lib.Map({
        container: 'live-map',
        style: dark ? M.styleDark : M.styleLight,
        center: lngLat(c), zoom: 12,
        attributionControl: false,
        dragRotate: false, pitchWithRotate: false, touchPitch: false,
      });
    }catch(e){
      console.warn('Map creation failed', e);   // e.g. no WebGL
      return fail('The map couldn\'t start on this device.');
    }
    currentDark = dark;
    if (S.map.touchZoomRotate) S.map.touchZoomRotate.disableRotation();
    S.map.addControl(new S.lib.AttributionControl({ compact: true }), 'bottom-left');
    // zoom buttons only with a mouse; on phones you pinch, like other ride apps
    if (!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)){
      S.map.addControl(new S.lib.NavigationControl({ showCompass: false }), 'bottom-right');
    }

    try{
      await new Promise((res, rej) => {
        let done = false;
        S.map.once('load', () => { done = true; res(); });
        S.map.on('error', e => { if (!done){ done = true; rej(e && e.error || e); } });
        setTimeout(() => { if (!done){ done = true; rej(new Error('timeout')); } }, 20000);
      });
    }catch(e){
      console.warn('Map style failed', e);
      return fail('Couldn\'t load the map — check your internet.');
    }

    addRouteLayers();
    S.map.on('click', onMapClick);

    S.live = true;
    window.liveMaps = { suggest, confirmTrip, tripReady,
      // for js/route-ui.js (recorded and saved routes)
      drawOverlay, clearOverlay, fitPoints, traceCheck, routesBetween, chosenPoints,
      ridePosition, rerouteRide, refreshRoutes: () => scheduleRoutes(0), setPlaces, refit };
    $('use-my-location').hidden = false;
    $('map-tap-row').hidden = false;
    $('night-note-text').textContent = 'Night trip · check rider reviews';
    setStatus('');
    wireControls();
    updateMapLabels();   // app.js: "Choose ride" now follows the map's chosen places

    // keep showing your position if you allowed location before (never asks on open)
    hasLocationPermission().then(ok => { if (ok && S.live){ S.gps.allowed = true; startWatch(); } });

    scheduleRoutes(0);   // route for whatever is in From / To now
  }

  function fail(msg){
    S.live = false;
    window.liveMaps = null;
    stopWatch();
    try{ if (S.map) S.map.remove(); }catch(e){}
    S.map = null;
    $('map-live-wrap').hidden = true;
    $('use-my-location').hidden = true;
    $('map-tap-row').hidden = true;
    $('route-summary').hidden = true;
    setStatus(msg, 'warn');
  }

  function wireControls(){
    document.querySelectorAll('.tap-chip').forEach(b => b.addEventListener('click', () => setTapTarget(b.dataset.target)));
    $('use-my-location').addEventListener('click', useMyLocation);
    $('map-locate').addEventListener('click', showMyLocation);

    ['from', 'to'].forEach(which => {
      const input = $(which);
      input.addEventListener('input', () => { S[which].location = null; S[which].picked = null; S[which].provider = null; updatePlaceAttribution(); updateMapLabels(); });   // typed text replaces a picked place
      input.addEventListener('change', () => scheduleRoutes(400));            // fires when you leave the box
      input.addEventListener('focus', () => setTapTarget(which));
    });

    document.addEventListener('routeselect', e => { styleRoutes(e.detail); showSummary(); });
    document.addEventListener('statechange', e => onStateChange(e.detail));
    document.addEventListener('stepchange', e => onStep(e.detail));
    document.addEventListener('captainprogress', e => moveCaptain(e.detail));
    document.addEventListener('ridecheckpoint', e => moveRideTo(e.detail.at));
    document.addEventListener('themechange', e => setMapTheme(e.detail === 'dark'));
  }

  function onStateChange({ state, auto }){
    if (auto) return;   // filled in from your GPS position: the map is already there
    ['from', 'to'].forEach(which => {
      if (!S[which].location) return;
      S[which].location = null;
      S[which].picked = null; S[which].provider = null;
      if (S.markers[which]){ S.markers[which].remove(); S.markers[which] = null; }
      $(which).value = '';   // a point picked in the old state doesn't belong to the new one
    });
    S.routes = [];
    styleRoutes(null);
    $('route-summary').hidden = true;
    S.map.easeTo({ center: [state.c[1], state.c[0]], zoom: 11, duration: 700 });
    setTapTarget('from');
    if ($('from').value.trim() && $('to').value.trim()) scheduleRoutes(0);
    else setStatus('Search now looks in ' + state.n + '. Enter your pickup and drop, or tap the map.', 'info');
    updateMapLabels();
  }

  function setTapTarget(which){
    S.tapTarget = which;
    document.querySelectorAll('.tap-chip').forEach(b => b.classList.toggle('active', b.dataset.target === which));
  }

  // The map stays behind every step; the panel height changes, so re-fit the route into
  // the space above it. GPS only runs while you're choosing places and routes.
  function onStep(step){
    if (!S.live) return;
    const captainStep = step === 'arriving' || step === 'pickup';
    // tapping the map to move Pickup / Drop only makes sense while planning
    $('map-tap-row').hidden = step !== 'plan';
    if (!captainStep) moveCaptain(-1);
    if (step === 'plan') S.reroute = null;   // a new trip starts on its own route
    if (step === 'ride') setTimeout(showRide, 140); else clearRide();
    S.step = step;
    setTimeout(captainStep && S.captain ? fitCaptain : fitToRoute, 120);
    if (step === 'plan' || step === 'vehicle' || step === 'compare'){ if (S.gps.allowed) startWatch(); }
    else stopWatch();
  }

  // fit what this step is about into the map above the panel (also when the panel changes height)
  function refit(){
    if (!S.live || !S.map) return;
    const step = S.step;
    if ((step === 'arriving' || step === 'pickup') && S.captain) fitCaptain();
    else if (step !== 'ride') fitToRoute();   // during the ride the map follows the car
  }

  // Light / dark map to match the app theme. A new style drops our layers, so add them back.
  let currentDark = null;
  function setMapTheme(dark){
    if (!S.map || dark === currentDark) return;
    currentDark = dark;
    S.map.setStyle(dark ? M.styleDark : M.styleLight);
    S.map.once('style.load', () => {
      addRouteLayers();
      styleRoutes(selectedRoute);   // app.js state
      if (S.overlays) drawOverlay('_', []);   // recorded / saved / suggested lines
      if (S.gps.last) drawGps();
    });
  }

  // Tap a route line to choose it; tap anywhere else to drop the Pickup / Drop pin.
  function onMapClick(e){
    const p = e.point, pad = 10;
    const hits = S.map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: ['route-line', 'route-casing'] });
    if (hits.length){ selectRoute(hits[0].properties.id); return; }   // app.js
    pinAt(S.tapTarget, toLL(e.lngLat), true);
  }

  // ---------------------------------------------------------------- place search
  // Order: recent + saved places on this phone → Geoapify through our Worker (searchProxyUrl,
  // key kept on the server) → Photon (best-effort backup) → saved places with an offline /
  // retry message. Without searchProxyUrl, Photon is the main search, as before.
  const PROXY = String(M.searchProxyUrl || '').replace(/\/+$/, '');
  const MIN_CHARS = 2, DEBOUNCE_MS = 400, SHOW = 5;
  const PROXY_TIMEOUT_MS = 6000;                 // the Worker itself gives Geoapify 4 s
  const CACHE_TTL_MS = 24 * 3600e3, CACHE_MAX = 60, RECENT_MAX = 10;
  // Required credits (Geoapify free plan: a follow-link near the results; OpenStreetMap: always).
  // They're kept with every cached / saved place and shown wherever those places are reused.
  const ATTR_GEOAPIFY = 'Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const ATTR_OSM = 'Place data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const attributionFor = providers => providers.includes('geoapify') ? ATTR_GEOAPIFY
    : providers.some(p => p === 'photon' || p === 'map' || !p) ? ATTR_OSM : '';
  const proxyState = { downUntil: 0, off: false, fails: 0 };

  function photonLabel(p){
    const main = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || p.state || 'Unnamed place';
    const sub = uniq([p.name ? p.street : null, p.locality, p.district, p.city, p.county, p.state])
      .filter(x => x !== main).slice(0, 3).join(', ');
    return { main, sub };
  }

  // the state chosen in the picker (app.js): its box limits searches, a little padded
  function chosenState(){ return (typeof currentState === 'function' && currentState()) || null; }
  function stateBbox(pad){
    const s = chosenState();
    if (!s) return REGION_BBOX;
    const p = pad == null ? 0.2 : pad;
    return [s.b[0] - p, s.b[1] - p, s.b[2] + p, s.b[3] + p].map(v => v.toFixed(2)).join(',');
  }
  function inState(f){ return typeof inChosenState !== 'function' || inChosenState(f.properties && f.properties.state); }
  // a result's state: keep it if it's the chosen state, or a name we don't recognise
  function stateOk(name){
    if (!name || typeof inChosenState !== 'function') return true;
    if (typeof findState === 'function' && !findState(name)) return true;
    return inChosenState(name);
  }
  const stateName = () => { const s = chosenState(); return s ? s.n : ''; };

  function inRegion(f){
    return !REGION || String((f.properties && f.properties.countrycode) || '').toUpperCase() === REGION;
  }

  // ---- on-phone storage: recent places, a 24-hour answer cache, daily counts (no places)
  const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const searchKey = q => stateName() + '|' + norm(q);
  const labelOf = it => it.sub ? it.main + ', ' + it.sub.split(', ')[0] : it.main;

  function cacheGet(key){
    const e = readStore(SEARCH_CACHE_KEY, {})[key];
    return e && Date.now() - e.t < CACHE_TTL_MS && Array.isArray(e.items) ? e : null;
  }
  function cachePut(key, items, src){
    const c = readStore(SEARCH_CACHE_KEY, {});
    c[key] = { t: Date.now(), src, items: items.map(it => ({ main: it.main, sub: it.sub || '', lat: it.lat, lng: it.lng, state: it.state || '', provider: it.provider || null })) };
    c[key].attribution = attributionFor(c[key].items.map(it => it.provider)).replace(/<[^>]+>/g, '');   // kept with the stored answer
    const now = Date.now();
    Object.keys(c).forEach(k => { if (!c[k] || now - c[k].t >= CACHE_TTL_MS) delete c[k]; });
    Object.keys(c).sort((a, b) => c[b].t - c[a].t).slice(CACHE_MAX).forEach(k => delete c[k]);
    writeStore(SEARCH_CACHE_KEY, c);
  }

  function recentPlaces(){
    const list = readStore(RECENT_KEY, []);
    return Array.isArray(list) ? list.filter(p => p && p.main && Number.isFinite(p.lat) && Number.isFinite(p.lng)) : [];
  }
  function addRecent(it){
    const same = p => norm(p.main) === norm(it.main) && Math.abs(p.lat - it.lat) < 1e-4 && Math.abs(p.lng - it.lng) < 1e-4;
    const list = recentPlaces().filter(p => !same(p));
    // a saved place's "Saved place" line is a list description, not part of its address
    list.unshift({ main: it.main, sub: it.provider === 'saved' ? '' : (it.sub || ''), lat: it.lat, lng: it.lng, state: it.state || stateName(), provider: it.provider || null });
    writeStore(RECENT_KEY, list.slice(0, RECENT_MAX));
  }

  function countUse(what){
    const day = new Date().toISOString().slice(0, 10);
    let u = readStore(USAGE_KEY, {});
    if (!u || u.day !== day) u = { day };
    u[what] = (u[what] || 0) + 1;
    writeStore(USAGE_KEY, u);
    if (what === 'proxy' && u.proxy === 300) console.warn('Place search: unusually many online searches from this phone today.');
  }

  // recent places, then the demo's saved places (fixed points), that match what's typed
  function localMatches(q){
    const ql = norm(q), st = stateName();
    const recent = recentPlaces().filter(p => stateOk(p.state))
      .filter(p => !ql || norm(p.main + ' ' + p.sub).includes(ql))
      .map(p => Object.assign({}, p, { src: 'recent' }));
    const names = (!st || st === 'Karnataka') && typeof LOCATIONS !== 'undefined' ? LOCATIONS : [];
    const saved = ql ? names.filter(n => norm(n).includes(ql) && knownPlace(n))
      .map(n => Object.assign({ main: n, sub: 'Saved place', src: 'saved', provider: 'saved' }, knownPlace(n))) : [];
    return dedupe(recent.concat(saved)).slice(0, ql ? 3 : SHOW);
  }

  function dedupe(items){
    const seen = new Set();
    return items.filter(it => {
      const k = norm(it.main) + '@' + Number(it.lat).toFixed(3) + ',' + Number(it.lng).toFixed(3);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  // ---- Geoapify through the Worker
  async function proxySearch(q, signal, force){
    if (!PROXY || proxyState.off) throw new Error('search off');
    if (!force && Date.now() < proxyState.downUntil) throw new Error('search paused');
    const body = { text: placeOnly(q) };
    const box = stateBbox();
    if (box) body.bbox = box;
    // your position only if you already allowed location, rounded to about 1 km
    if (S.gps.allowed && S.gps.last){ body.lat = Math.round(S.gps.last.lat * 100) / 100; body.lon = Math.round(S.gps.last.lng * 100) / 100; }
    const headers = { 'Content-Type': 'application/json' };
    // real Firebase sign-in only: the demo sign-in (OTP 1234) has no token and is not authentication
    const be = window.backend;
    if (be && be.live && typeof be.idToken === 'function'){
      try{ const t = await be.idToken(); if (t) headers.Authorization = 'Bearer ' + t; }catch(e){}
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROXY_TIMEOUT_MS);
    const onOuterAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onOuterAbort);
    let res;
    try{
      countUse('proxy');
      res = await fetch(PROXY + '/v1/autocomplete', { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal, credentials: 'omit' });
    }catch(e){
      if (signal && signal.aborted) throw e;               // the rider typed more: not a failure
      proxyFailure();
      countUse('proxy_error');
      throw new Error('search unavailable');
    }finally{
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
    if (res.ok){
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.results)){ proxyFailure(); throw new Error('search unavailable'); }
      proxyState.fails = 0;
      return dedupe(data.results.map(fromGeoapify).filter(Boolean)).slice(0, SHOW);
    }
    countUse('proxy_' + res.status);
    const wait = Math.min(Number(res.headers.get('Retry-After')) || 60, 3600) * 1000;
    if (res.status === 403) proxyState.off = true;                                  // not allowed from here
    else if (res.status === 401) proxyState.downUntil = Date.now() + 10 * 60000;     // sign-in needed / expired
    else if (res.status === 429 || res.status === 503) proxyState.downUntil = Date.now() + wait;   // limit / paused
    else if (res.status >= 500) proxyFailure();
    throw new Error('search unavailable');
  }
  function proxyFailure(){
    proxyState.fails++;
    proxyState.downUntil = Date.now() + [30, 60, 120, 300][Math.min(proxyState.fails, 4) - 1] * 1000;
  }
  // "Karol Bagh, New Delhi" → "Karol Bagh": a trailing state / its main city / "India" confuses
  // Geoapify's autocomplete, and the state's area limit (bbox) already does that job.
  function placeOnly(q){
    const st = chosenState();
    if (!st) return q;
    const key = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
    const drop = new Set([key(st.n), 'india'].concat(st.a || []));
    const parts = q.split(',');
    while (parts.length > 1 && drop.has(key(parts[parts.length - 1]))) parts.pop();
    const out = parts.join(',').trim();
    return out.length >= 2 ? out : q;
  }

  // Second line: Geoapify's address line (street, area, city…), so places with the same name can
  // be told apart; falls back to area, city, state, country.
  function fromGeoapify(r){
    const lat = Number(r && r.lat), lng = Number(r && r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !r.name || !stateOk(r.state)) return null;
    const area = uniq([r.locality, r.city, r.state, r.country]).filter(x => x !== r.name).join(', ');
    const line = r.line2 ? uniq(r.line2.split(',').map(s => s.trim())).join(', ') : '';   // "Delhi, Delhi" → "Delhi"
    const sub = line && line !== r.name ? line : area;
    return { main: r.name, sub, lat, lng, state: r.state || '', provider: 'geoapify' };
  }

  // ---- Photon: free public server with no uptime promise. Used gently: after a failure it's
  // skipped for 2, then 5, then 15 minutes.
  const PHOTON_TIMEOUT_MS = 5000, PHOTON_BACKOFF_MS = [120000, 300000, 900000];
  let photonDownUntil = 0, photonFails = 0;
  function photonFailed(){
    photonFails++;
    photonDownUntil = Date.now() + PHOTON_BACKOFF_MS[Math.min(photonFails, PHOTON_BACKOFF_MS.length) - 1];
  }

  async function photonSearch(q, signal, limit, force){
    if (!force && Date.now() < photonDownUntil) throw new Error('search unavailable');
    const near = S.gps.last || toLL(S.map.getCenter());
    const url = M.searchUrl.replace(/\/+$/, '') + '/api/?q=' + encodeURIComponent(q) + '&limit=' + (limit || 8) + '&lang=en'
      + (near ? '&lat=' + near.lat.toFixed(2) + '&lon=' + near.lng.toFixed(2) : '')
      + (stateBbox() ? '&bbox=' + stateBbox() : '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PHOTON_TIMEOUT_MS);
    const onOuterAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onOuterAbort);
    try{
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('search ' + res.status);
      const data = await res.json();
      photonFails = 0;
      return (data.features || []).filter(f => inRegion(f) && inState(f));
    }catch(e){
      if (signal && signal.aborted) throw e;           // the rider typed more: not a failure
      photonFailed();
      throw new Error('search unavailable');
    }finally{
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }
  function fromPhoton(f){
    const p = f.properties || {};
    const { main, sub } = photonLabel(p);
    const [lng, lat] = f.geometry.coordinates;
    return { main, sub, lat, lng, state: p.state || '', provider: 'photon' };
  }

  // The demo's saved places (Karnataka), with fixed points (approximate). Offered as "Saved"
  // suggestions even when no search service answers; like any suggestion, they must be tapped.
  const KNOWN_PLACES = {
    'whitefield metro station':  { lat:12.9957, lng:77.7575 },
    'hsr layout, sector 2':      { lat:12.9105, lng:77.6450 },
    'indiranagar 100 feet road': { lat:12.9719, lng:77.6412 },
    'koramangala 5th block':     { lat:12.9352, lng:77.6146 },
    'mg road metro station':     { lat:12.9755, lng:77.6068 },
    'electronic city phase 1':   { lat:12.8452, lng:77.6602 },
    'marathahalli bridge':       { lat:12.9562, lng:77.7010 },
    'btm layout 2nd stage':      { lat:12.9166, lng:77.6101 },
    'jayanagar 4th block':       { lat:12.9293, lng:77.5826 },
    'sarjapur road':             { lat:12.9105, lng:77.6852 },
  };
  function knownPlace(text){
    const s = chosenState();
    if (s && s.n !== 'Karnataka') return null;   // the saved places are all in Bengaluru
    return KNOWN_PLACES[String(text).trim().toLowerCase()] || null;
  }

  // one online search: the Worker (Geoapify) first, Photon if it fails.
  // → { items, src:'live'|'backup' } | { failed:true, offline } | {} when replaced by newer typing
  async function searchOnline(q, signal, force){
    if (PROXY && !proxyState.off){
      try{ return { items: await proxySearch(q, signal, force), src: 'live' }; }
      catch(e){ if (signal && signal.aborted) return {}; }
    }
    try{
      const found = await photonSearch(q, signal, 8, force);
      countUse('photon');
      return { items: dedupe(found.map(fromPhoton)).slice(0, SHOW), src: PROXY ? 'backup' : 'live' };
    }catch(e){
      if (signal && signal.aborted) return {};
      countUse('photon_error');
      return { failed: true, offline: navigator.onLine === false };
    }
  }

  // Draws the list under a box. view: { local, online, src, note, kind, retry }; credits follow the places shown
  function drawSuggest(inputId, box, view){
    const input = $(inputId);
    const local = view.local || [];
    const online = dedupe(local.concat(view.online || [])).slice(local.length);
    const items = local.concat(online.map(it => Object.assign({}, it, { src: view.src === 'backup' ? 'backup' : 'live' })));
    if (document.activeElement !== input || (!items.length && !view.note)){ box.classList.remove('show'); box.innerHTML = ''; return; }
    const TAG = { recent: 'Recent', saved: 'Saved', backup: 'Backup search' };
    box.innerHTML = items.map((it, i) =>
      `<button type="button" class="loc-item" data-i="${i}"><span class="loc-main">${esc(it.main)}${TAG[it.src] ? `<span class="loc-tag">${TAG[it.src]}</span>` : ''}</span>${it.sub ? `<span class="loc-sub">${esc(it.sub)}</span>` : ''}</button>`
    ).join('')
      + (view.note ? `<div class="loc-note loc-${view.kind || 'info'}" role="status">${esc(view.note)}</div>` : '')
      + (view.retry ? '<button type="button" class="loc-retry">Retry search</button>' : '')
      + (attributionFor(items.map(it => it.provider)) ? `<div class="loc-attr">${attributionFor(items.map(it => it.provider))}</div>` : '');
    box.querySelectorAll('button, a').forEach(b => b.addEventListener('mousedown', ev => ev.preventDefault()));   // keep the box focused until the pick
    box.querySelectorAll('button.loc-item').forEach(b => b.addEventListener('click', () => {
      const it = items[Number(b.dataset.i)];
      box.classList.remove('show');
      pickSuggestion(inputId, it);
    }));
    const r = box.querySelector('.loc-retry');
    if (r) r.addEventListener('click', view.retry);
    box.classList.add('show');
  }

  function pickSuggestion(inputId, it){
    const label = it.src === 'saved' || it.provider === 'saved' ? it.main : labelOf(it);
    setPoint(inputId, { lat: it.lat, lng: it.lng }, label);   // the place's own coordinates
    S[inputId].picked = label;
    S[inputId].provider = it.provider || null;
    updatePlaceAttribution();
    addRecent(it);
    if (inputId === 'from') setTapTarget('to');
  }

  // Called by app.js renderLocSuggest() while the live map is running.
  function suggest(inputId, suggestId, force){
    const input = $(inputId), box = $(suggestId);
    const q = input.value.trim();
    clearTimeout(S.suggestTimer);
    if (S.suggestAbort){ S.suggestAbort.abort(); S.suggestAbort = null; }
    const seq = ++S.suggestSeq;
    const local = localMatches(q);

    if (q.length < MIN_CHARS){ drawSuggest(inputId, box, { local }); return true; }
    // a place you already picked, or one of the demo's saved places: nothing to look up
    if (!force && (q === S[inputId].picked || knownPlace(q))){ drawSuggest(inputId, box, { local }); return true; }

    const hit = cacheGet(searchKey(q));
    if (hit){
      countUse('cache');
      drawSuggest(inputId, box, { local, online: hit.items, src: hit.src,
        note: hit.items.length || local.length ? '' : noResults(q), kind: 'empty' });
      return true;
    }
    if (navigator.onLine === false){
      drawSuggest(inputId, box, { local, kind: 'offline', retry: () => suggest(inputId, suggestId, true),
        note: local.length ? 'You\'re offline · showing saved places' : 'You\'re offline. Connect to the internet to search, or tap the map.' });
      return true;
    }

    drawSuggest(inputId, box, { local, note: 'Searching…', kind: 'loading' });
    S.suggestTimer = setTimeout(async () => {
      if (document.activeElement !== input) return;   // you left the box: don't spend a search
      const ctrl = S.suggestAbort = new AbortController();
      const res = await searchOnline(q, ctrl.signal, force);
      if (ctrl.signal.aborted || seq !== S.suggestSeq) return;   // newer typing took over
      S.suggestAbort = null;
      if (res.items){
        if (res.items.length || res.src === 'live') cachePut(searchKey(q), res.items, res.src);
        drawSuggest(inputId, box, { local, online: res.items, src: res.src,
          note: res.items.length || local.length ? '' : noResults(q), kind: 'empty' });
      } else if (res.failed){
        const msg = res.offline
          ? (local.length ? 'You\'re offline · showing saved places' : 'You\'re offline. Connect to the internet to search, or tap the map.')
          : (local.length ? 'Place search isn\'t responding · showing saved places' : 'Place search isn\'t responding right now. Try again, or tap the map.');
        drawSuggest(inputId, box, { local, note: msg, kind: res.offline ? 'offline' : 'error', retry: () => suggest(inputId, suggestId, true) });
      }
    }, force ? 0 : DEBOUNCE_MS);
    return true;
  }
  function noResults(q){
    const st = stateName();
    return 'No places found for "' + q + '"' + (st ? ' in ' + st + '. Check the spelling, change the state above if the place is elsewhere, or tap the map.' : '. Check the spelling, or tap the map.');
  }

  // Street address for a tapped / dragged / GPS point: Photon, else Nominatim (one lookup per
  // tap). Remembered for this session only (no location history is saved).
  const addressMemo = new Map();
  async function addressFor(ll){
    const key = ll.lat.toFixed(4) + ',' + ll.lng.toFixed(4);
    if (addressMemo.has(key)){ const m = addressMemo.get(key); S.lastState = m.state; return m.addr; }
    const remember = (addr, state) => {
      if (addr){ addressMemo.set(key, { addr, state }); if (addressMemo.size > 30) addressMemo.delete(addressMemo.keys().next().value); }
      return addr;
    };
    if (Date.now() >= photonDownUntil){
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PHOTON_TIMEOUT_MS);
      try{
        const res = await fetch(M.searchUrl.replace(/\/+$/, '') + '/reverse?lat=' + ll.lat + '&lon=' + ll.lng + '&lang=en', { signal: ctrl.signal });
        if (res.ok){
          const f = ((await res.json()).features || [])[0];
          photonFails = 0;
          if (!f) return null;
          const p = f.properties || {};
          S.lastState = p.state || null;
          const first = p.name || [p.housenumber, p.street].filter(Boolean).join(' ');
          return remember(uniq([first, p.locality || p.district, p.city || p.county]).join(', ') || null, S.lastState);
        }
        photonFailed();
      }catch(e){ photonFailed(); }
      finally{ clearTimeout(timer); }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try{
      const res = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=' + ll.lat + '&lon=' + ll.lng, { signal: ctrl.signal });
      if (!res.ok) return null;
      const r = await res.json();
      const a = r.address || {};
      S.lastState = a.state || null;
      const first = r.name || [a.house_number, a.road].filter(Boolean).join(' ');
      return remember(uniq([first, a.suburb || a.neighbourhood || a.city_district, a.city || a.town || a.county]).join(', ') || null, S.lastState);
    }catch(e){ return null; }
    finally{ clearTimeout(timer); }
  }

  // ---------------------------------------------------------------- points + markers
  function setPoint(which, ll, label){
    S[which].location = ll;
    if (label != null) $(which).value = label;
    updateMapLabels();   // app.js
    placeMarker(which, ll);
    scheduleRoutes(0);
  }

  // a saved route's two ends become Pickup and Drop (a deliberate choice, like a saved place)
  function setPlaces(from, to){
    [['from', from], ['to', to]].forEach(([w, p]) => {
      S[w].picked = p.label; S[w].provider = 'saved';
      setPoint(w, { lat: p.lat, lng: p.lng }, p.label);
    });
    updatePlaceAttribution();
  }

  // Tap, drag or GPS: set the point now, then fill in the street address.
  async function pinAt(which, ll, fromTap){
    setPoint(which, ll, 'Pinned location');
    S[which].provider = 'map';
    updatePlaceAttribution();
    if (fromTap && which === 'from') setTapTarget('to');
    S.lastState = null;
    const addr = await addressFor(ll);
    if (addr && S[which].location === ll){ $(which).value = addr; updateMapLabels(); }
    if (S.lastState && typeof setRiderState === 'function' && !localStorage.getItem('ridersStopState')) setRiderState(S.lastState, true);
  }

  // credit under the place boxes while a chosen place came from Geoapify (also when reused
  // from the recent list or the cache)
  function updatePlaceAttribution(){
    const el = $('place-attr');
    if (!el) return;
    const on = ['from', 'to'].some(w => S[w].provider === 'geoapify');
    if (on && !el.innerHTML) el.innerHTML = ATTR_GEOAPIFY;
    el.hidden = !on;
  }

  function placeMarker(which, ll){
    if (!ll || !S.map) return;
    if (S.markers[which]){ S.markers[which].setLngLat(lngLat(ll)); return; }
    const m = new S.lib.Marker({ color: which === 'from' ? (css('--pickup') || '#65A30D') : (css('--drop') || '#4338CA'), draggable: true })
      .setLngLat(lngLat(ll)).addTo(S.map);
    m.getElement().setAttribute('title', which === 'from' ? 'Pickup — drag to adjust' : 'Drop — drag to adjust');
    m.on('dragend', () => pinAt(which, toLL(m.getLngLat()), false));
    S.markers[which] = m;
  }

  // ---------------------------------------------------------------- routes (Valhalla)
  function scheduleRoutes(delay){
    clearTimeout(S.routeTimer);
    S.routeTimer = setTimeout(computeRoutes, delay);
  }

  // Routes use confirmed points only: a place you picked from the list (recent and saved places
  // included) or a tap / drag / GPS pin. Typed text is never guessed or accepted by itself.
  function resolvePoint(which){
    if (S[which].location) return S[which].location;
    return $(which).value.trim() ? 'unconfirmed' : null;
  }
  const unconfirmed = () => ['from', 'to'].filter(w => resolvePoint(w) === 'unconfirmed');
  // both places chosen: app.js shows "Choose ride" as available only then
  const tripReady = () => ['from', 'to'].every(w => !!S[w].location && !!$(w).value.trim());
  function confirmMessage(list){
    const what = list.length === 2 ? 'your pickup and drop' : list[0] === 'from' ? 'your pickup' : 'your drop';
    return 'Choose ' + what + ' from the suggestions to confirm ' + (list.length === 2 ? 'them' : 'it') + ', or tap the map.';
  }
  function clearShownRoutes(){
    S.routes = [];
    styleRoutes(null);
    $('route-summary').hidden = true;
  }

  // app.js asks before leaving the plan step: both places must be confirmed.
  function confirmTrip(){
    const missing = unconfirmed().concat(['from', 'to'].filter(w => !$(w).value.trim()));
    if (!missing.length) return true;
    const which = missing[0];
    setStatus(!$(which).value.trim()
      ? (which === 'from' ? 'Enter your pickup' : 'Enter your drop') + ', then choose it from the suggestions or tap the map.'
      : confirmMessage(uniq(missing)), 'warn');
    setTapTarget(which);
    $(which).focus();
    return false;
  }

  async function computeRoutes(){
    if (!S.live) return;
    const seq = ++S.routeSeq;
    if (!$('from').value.trim() || !$('to').value.trim()) return;

    const open = unconfirmed();
    if (open.length){
      clearShownRoutes();
      setStatus(confirmMessage(open), 'info');
      return;
    }
    const o = resolvePoint('from'), d = resolvePoint('to');
    if (!o || !d) return;
    setStatus('Finding routes…', 'info');

    let list;
    try{ list = await valhallaRoutes(o, d); }
    catch(e){
      console.warn('Routes failed', e);
      if (seq === S.routeSeq) setStatus(routeError(e), 'warn');
      return;
    }
    if (seq !== S.routeSeq) return;   // a newer request replaced this one
    if (!list.length){ setStatus('No driving route found between these places.', 'warn'); return; }

    setStatus('');
    S.reroute = null;
    // your saved routes for this trip are added after the map's routes (never ranked above them)
    const saved = (window.routeMemory && window.routeMemory.candidatesFor) ? window.routeMemory.candidatesFor(o, d, list) : [];
    const fastest = list.reduce((best, r, i) => r.sec < list[best].sec ? i : best, 0);
    S.routes = list.concat(saved);
    const cards = list.map((r, i) => ({
      id: r.id,
      name: r.name,
      eta: Math.max(1, Math.round(r.sec / 60)),
      dist: (r.meters / 1000).toFixed(1),
      distKm: r.meters / 1000,
      live: true,
      light: null, foot: null,                 // no lighting / footfall data source yet
      dayRank: i === fastest ? 1 : 99,
      nightRank: null,                         // no evening recommendation without rider data
      aiType: i === fastest ? 'fastest-live' : 'alt-live',
    })).concat(saved.map(r => ({
      id: r.id, name: r.name, eta: Math.max(1, Math.round(r.sec / 60)), dist: (r.meters / 1000).toFixed(1), distKm: r.meters / 1000,
      live: true, light: null, foot: null, dayRank: 99, nightRank: null, aiType: 'saved', saved: r.saved,
    })));
    drawRoutes();
    setLiveRoutes(cards);   // app.js: re-renders route cards, vehicle fares, checkpoints
    fitToRoute();
  }

  async function valhallaRoutes(o, d, costing){
    const res = await fetch(M.routingUrl.replace(/\/+$/, '') + '/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locations: [{ lat: o.lat, lon: o.lng }, { lat: d.lat, lon: d.lng }],
        costing: costing || 'auto', alternates: 2, units: 'kilometers',
        directions_type: 'maneuvers', language: 'en-US',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || ('routing ' + res.status)), { code: data.error_code, status: res.status });

    const trips = [data.trip].concat((data.alternates || []).map(a => a.trip)).filter(Boolean);
    const routes = trips.map(t => {
      const leg = (t.legs || [])[0] || {};
      const roads = {};
      (leg.maneuvers || []).forEach(m => {
        const n = (m.street_names || [])[0];
        if (n) roads[n] = (roads[n] || 0) + (m.length || 0);
      });
      return { meters: (t.summary.length || 0) * 1000, sec: t.summary.time || 0, path: decodePolyline6(leg.shape || ''), roads };
    }).filter(r => r.path.length > 1);

    // Name each route after its longest road that the other routes don't share.
    routes.forEach((r, i) => {
      const byLen = Object.keys(r.roads).sort((a, b) => r.roads[b] - r.roads[a]);
      const distinct = byLen.find(n => r.roads[n] > 0.5 && routes.some((o2, j) => j !== i && !(n in o2.roads)));
      const road = (routes.length > 1 ? distinct : null) || byLen[0];
      r.name = road ? 'Via ' + road : (i === 0 ? 'Suggested route' : 'Alternate route ' + i);
      const key = r.name + '|' + Math.round(r.meters / 100);
      let h = 0; for (let k = 0; k < key.length; k++) h = (h * 31 + key.charCodeAt(k)) | 0;
      r.id = 'v' + (h >>> 0).toString(36);
    });
    routes.forEach((r, i) => { if (routes.some((o2, j) => j < i && o2.name === r.name)) r.name += ' (alternate)'; });
    return routes;
  }

  // Valhalla shapes are Google-style encoded polylines with 6-digit precision.
  function decodePolyline6(str){
    const out = [];
    let i = 0, lat = 0, lng = 0;
    while (i < str.length){
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      shift = 0; result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      out.push({ lat: lat / 1e6, lng: lng / 1e6 });
    }
    return out;
  }

  // ---------------------------------------------------------------- recorded / saved routes
  // Valhalla map matching: does a recorded path follow roads this vehicle can use?
  // Returns { trip: summary or null, edges } (edges: road class, surface, use, lanes …).
  async function traceCheck(points, costing){
    const base = M.routingUrl.replace(/\/+$/, '');
    // the public server accepts long shapes, but a few hundred points are plenty to match
    const step = Math.max(1, Math.ceil(points.length / 400));
    const shape = points.filter((p, i) => i % step === 0 || i === points.length - 1).map(p => ({ lat: p.lat, lon: p.lng }));
    const post = async (path, body) => {
      const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || ('trace ' + res.status)), { code: data.error_code, status: res.status });
      return data;
    };
    const opts = { shape, costing: costing || 'auto', shape_match: 'map_snap', units: 'kilometers' };
    let trip = null;
    try{ trip = (await post('/trace_route', opts)).trip; }
    catch(e){ if (!(e.status >= 400 && e.status < 500)) throw e; }   // 4xx: couldn't match (that's a result)
    let edges = [];
    if (trip){
      const ta = await post('/trace_attributes', Object.assign({}, opts, { filters: { action: 'include',
        attributes: ['edge.road_class', 'edge.use', 'edge.surface', 'edge.unpaved', 'edge.length', 'edge.lane_count', 'edge.destination_only'] } }));
      edges = ta.edges || [];
    }
    return { trip: trip ? trip.summary : null, shape: trip && trip.legs && trip.legs[0] ? decodePolyline6(trip.legs[0].shape || '') : null, edges };
  }

  // road routes between two points (gap filling, and other ways from where the ride is)
  async function routesBetween(a, b, costing){
    return valhallaRoutes(a, b, costing);
  }

  function chosenPoints(){ return { from: S.from.location, to: S.to.location, fromLabel: $('from').value.trim(), toLabel: $('to').value.trim() }; }

  // extra lines on the map: a recording, a saved route preview or a suggested other way.
  // parts: [{ src:'gps'|'map'|'none'|'proposal'|'saved', points }]
  function addOverlayLayer(){
    if (S.map.getSource('rs-overlay')) return;
    S.map.addSource('rs-overlay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    S.map.addLayer({ id: 'rs-overlay-casing', type: 'line', source: 'rs-overlay', filter: ['!=', ['get', 'src'], 'none'],
      layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#FFFFFF', 'line-width': 9, 'line-opacity': 0.9 } });
    S.map.addLayer({ id: 'rs-overlay-solid', type: 'line', source: 'rs-overlay', filter: ['in', ['get', 'src'], ['literal', ['gps', 'saved']]],
      layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#059669', 'line-width': 5 } });
    S.map.addLayer({ id: 'rs-overlay-dash', type: 'line', source: 'rs-overlay', filter: ['in', ['get', 'src'], ['literal', ['map', 'proposal']]],
      layout: { 'line-join': 'round' }, paint: { 'line-color': ['case', ['==', ['get', 'src'], 'proposal'], '#EA580C', '#059669'], 'line-width': 5, 'line-dasharray': [1.5, 1.2] } });
    S.map.addLayer({ id: 'rs-overlay-gap', type: 'line', source: 'rs-overlay', filter: ['==', ['get', 'src'], 'none'],
      layout: { 'line-cap': 'round' }, paint: { 'line-color': '#9CA3AF', 'line-width': 2, 'line-dasharray': [0.5, 2] } });
  }
  function drawOverlay(name, parts){
    if (!S.map) return false;
    addOverlayLayer();
    S.overlays = S.overlays || {};
    S.overlays[name] = parts || [];
    const features = [];
    Object.keys(S.overlays).forEach(k => S.overlays[k].forEach(p => {
      if (p.points && p.points.length > 1) features.push({ type: 'Feature', properties: { src: p.src, set: k }, geometry: { type: 'LineString', coordinates: p.points.map(lngLat) } });
    }));
    S.map.getSource('rs-overlay').setData({ type: 'FeatureCollection', features });
    return true;
  }
  function clearOverlay(name){ if (S.overlays && S.overlays[name]){ delete S.overlays[name]; drawOverlay('_', []); delete S.overlays._; } }
  // above: a sheet open over the map (e.g. My saved routes): fit into the map left visible beside it
  function fitPoints(pts, above){
    if (!S.map || !pts || !pts.length) return;
    const b = new S.lib.LngLatBounds(lngLat(pts[0]), lngLat(pts[0]));
    pts.forEach(p => b.extend(lngLat(p)));
    S.map.fitBounds(b, { padding: mapPadding(above), maxZoom: 16, duration: 400 });
  }

  function routeError(e){
    if (e && (e.code === 442 || /no path|no route/i.test(String(e.message))))
      return 'No driving route found between these places.';
    if (e && e.status === 429) return 'The free route service is busy right now. Try again in a minute.';
    if (e && e.code >= 150 && e.code < 200) return 'Those places are too far apart for a route.';
    return 'Couldn\'t get routes right now. Check your connection and try again.';
  }

  function addRouteLayers(){
    S.map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    S.map.addLayer({ id: 'route-casing', type: 'line', source: 'routes',
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['case', ['get', 'selected'], 1, 0] },
      paint: { 'line-color': '#FFFFFF', 'line-width': ['case', ['get', 'selected'], 10, 8], 'line-opacity': ['case', ['get', 'selected'], 1, 0.7] } });
    S.map.addLayer({ id: 'route-line', type: 'line', source: 'routes',
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['case', ['get', 'selected'], 1, 0] },
      paint: { 'line-color': ['case', ['get', 'selected'], css('--accent') || '#4338CA', css('--ink-soft') || '#5F6280'],
               'line-width': ['case', ['get', 'selected'], 6, 5], 'line-opacity': ['case', ['get', 'selected'], 1, 0.55] } });
    S.map.addSource('gps-accuracy', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    S.map.addLayer({ id: 'gps-accuracy', type: 'fill', source: 'gps-accuracy',
      paint: { 'fill-color': '#3B82F6', 'fill-opacity': 0.12, 'fill-outline-color': '#3B82F6' } });
  }

  function drawRoutes(){ styleRoutes(selectedRoute); }   // app.js state

  function styleRoutes(selectedId){
    const src = S.map && S.map.getSource('routes');
    if (!src) return;
    src.setData({ type: 'FeatureCollection', features: S.routes.map(r => ({
      type: 'Feature',
      properties: { id: r.id, selected: r.id === selectedId },
      geometry: { type: 'LineString', coordinates: r.path.map(lngLat) },
    })) });
  }

  function showSummary(){
    const el = $('route-summary');
    const card = routes.find(x => x.id === selectedRoute && x.live);   // app.js state
    if (!card){ el.hidden = true; return; }
    const n = S.routes.length;
    el.innerHTML = `<strong>${esc(card.name)}</strong> · <span class="mono">${card.eta} min · ${card.dist} km</span>`
      + ` <span class="rs-more">est.${n > 1 ? ` · ${n} routes` : ''}</span>`;
    el.hidden = false;
  }

  // Keep the route in the part of the map you can see: below the top bar and
  // above the bottom panel (phones) or beside it (wide screens).
  function mapPadding(over){
    const box = $('live-map').getBoundingClientRect();
    const sheet = over ? over.getBoundingClientRect() : $('sheet') ? $('sheet').getBoundingClientRect() : null;
    const pad = { top: 120, right: 40, bottom: 40, left: 40 };
    if (sheet){
      if (sheet.width > box.width * 0.8) pad.bottom = Math.max(40, box.bottom - sheet.top + 56);   // clear of the map credits line above the panel
      else pad.left = Math.max(40, sheet.right - box.left + 24);
    }
    // MapLibre can't fit into a negative space; leave at least 80px of map
    const room = h => Math.max(0, h - 80);
    if (pad.top + pad.bottom > room(box.height)){ const k = room(box.height) / (pad.top + pad.bottom); pad.top *= k; pad.bottom *= k; }
    if (pad.left + pad.right > room(box.width)){ const k = room(box.width) / (pad.left + pad.right); pad.left *= k; pad.right *= k; }
    return pad;
  }

  function fitToRoute(){
    if (!S.map) return;
    const pts = [];
    S.routes.forEach(r => r.path.forEach(p => pts.push(p)));
    ['from', 'to'].forEach(w => { if (S[w].location) pts.push(S[w].location); });
    if (!pts.length) return;
    const b = new S.lib.LngLatBounds(lngLat(pts[0]), lngLat(pts[0]));
    pts.forEach(p => b.extend(lngLat(p)));
    S.map.fitBounds(b, { padding: mapPadding(), maxZoom: 16, duration: 400 });
  }

  // ---------------------------------------------------------------- captain on the way (demo)
  // p = 0..1 along a straight line from a point ~1 km away to your pickup; p < 0 removes it.
  function moveCaptain(p){
    if (!S.map) return;
    if (p < 0){
      if (S.captain){ S.captain.remove(); S.captain = null; }
      S.captainStart = null;
      return;
    }
    const pick = S.from.location || (S.routes[0] && S.routes[0].path[0]);
    if (!pick) return;
    if (!S.captainStart) S.captainStart = { lat: pick.lat + 0.006, lng: pick.lng - 0.007 };
    const a = S.captainStart;
    const pos = { lat: a.lat + (pick.lat - a.lat) * p, lng: a.lng + (pick.lng - a.lng) * p };
    if (!S.captain){
      const el = document.createElement('div');
      el.className = 'captain-marker';
      el.title = 'Your captain';
      el.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-car"/></svg>';
      S.captain = new S.lib.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat(pos)).addTo(S.map);
      fitCaptain();
    } else {
      S.captain.setLngLat(lngLat(pos));
    }
  }

  function fitCaptain(){
    if (!S.map || !S.captainStart) return;
    const pick = S.from.location || (S.routes[0] && S.routes[0].path[0]);
    if (!pick) return;
    const b = new S.lib.LngLatBounds(lngLat(S.captainStart), lngLat(S.captainStart));
    b.extend(lngLat(pick));
    S.map.fitBounds(b, { padding: mapPadding(), maxZoom: 16, duration: 400 });
  }

  // ---------------------------------------------------------------- the ride (demo)
  // Checkpoints A–D sit along the chosen route (app.js CHECKPOINTS); tapping one, here or
  // in the checkpoint row, moves the car there along the road and brings it into view.
  function ridePath(){
    const r = S.routes.find(x => x.id === selectedRoute) || S.routes[0];   // app.js state
    return r && r.path.length > 1 ? r.path : null;
  }
  // The point at fraction f of the ride. After the rider agrees to another way at fraction
  // at0, the part already travelled stays and the rest follows the new path.
  function ridePoint(path, f){
    const rr = S.reroute;
    if (!rr || rr.routeId !== selectedRoute) return pointAt(path, f);
    if (f <= rr.at0) return pointAt(rr.done, rr.at0 ? f / rr.at0 : 1);
    return pointAt(rr.rest, (f - rr.at0) / (1 - rr.at0));
  }
  function ridePosition(){
    if (!S.ride) return null;
    const path = S.ride.path;
    const rr = S.reroute && S.reroute.routeId === selectedRoute ? S.reroute : null;
    return { at: S.ride.at, here: ridePoint(path, S.ride.at), path: rr ? rr.done.concat(rr.rest) : path, rerouted: !!rr };
  }
  // the rider agreed: from where the car is, follow restPath to the drop
  function rerouteRide(restPath){
    if (!S.ride || !restPath || restPath.length < 2) return false;
    const at0 = S.ride.at, here = ridePoint(S.ride.path, at0);
    const before = S.reroute && S.reroute.routeId === selectedRoute ? S.reroute : null;
    // the travelled part: the route up to here
    const done = [];
    const N = 60;
    for (let i = 0; i <= N; i++) done.push(ridePoint(S.ride.path, at0 * i / N));
    S.reroute = { routeId: selectedRoute, at0: Math.min(0.999, at0), done: done.concat([here]), rest: [here].concat(restPath.slice(1)), previous: before };
    clearOverlay('proposal');
    drawOverlay('ride-rest', [{ src: 'proposal', points: S.reroute.rest }]);
    // move the remaining checkpoint markers onto the new path
    S.ride.markers.forEach((m, i) => m.setLngLat(lngLat(ridePoint(S.ride.path, CHECKPOINTS[i].at))));
    return true;
  }

  // the point a fraction f (0..1) of the way along a path
  function pointAt(path, f){
    const seg = [];
    let total = 0;
    for (let i = 1; i < path.length; i++){
      const a = path[i - 1], b = path[i];
      const k = Math.cos((a.lat + b.lat) / 2 * Math.PI / 180);
      const len = Math.hypot(b.lat - a.lat, (b.lng - a.lng) * k);
      seg.push(len); total += len;
    }
    let want = Math.max(0, Math.min(1, f)) * total;
    for (let i = 0; i < seg.length; i++){
      if (want <= seg[i] || i === seg.length - 1){
        const t = seg[i] ? Math.min(1, want / seg[i]) : 0;
        const a = path[i], b = path[i + 1];
        return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
      }
      want -= seg[i];
    }
    return path[path.length - 1];
  }

  function showRide(){
    clearRide();
    const path = ridePath();
    if (!S.map || !path) return;
    const here = CHECKPOINTS.find(c => c.id === rideAt) || CHECKPOINTS[0];   // app.js
    S.ride = { path, at: here.at, markers: [], car: null, anim: null };
    CHECKPOINTS.forEach((cp, i) => {
      const el = document.createElement('div');
      el.className = 'cp-marker';
      el.textContent = String.fromCharCode(65 + i);
      el.title = cp.name;
      el.addEventListener('click', ev => { ev.stopPropagation(); goToCheckpoint(cp.id); });   // app.js
      S.ride.markers.push(new S.lib.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat(ridePoint(path, cp.at))).addTo(S.map));
    });
    const car = document.createElement('div');
    car.className = 'captain-marker riding';
    car.title = 'Your ride';
    car.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-car"/></svg>';
    S.ride.car = new S.lib.Marker({ element: car, anchor: 'center' }).setLngLat(lngLat(ridePoint(path, S.ride.at))).addTo(S.map);
    if (S.reroute && S.reroute.routeId === selectedRoute) drawOverlay('ride-rest', [{ src: 'proposal', points: S.reroute.rest }]);
    styleRideMarkers();
  }

  function clearRide(){
    clearOverlay('ride-rest');
    if (!S.ride) return;
    if (S.ride.anim) cancelAnimationFrame(S.ride.anim);
    S.ride.markers.forEach(m => m.remove());
    if (S.ride.car) S.ride.car.remove();
    S.ride = null;
  }

  function styleRideMarkers(){
    if (!S.ride) return;
    S.ride.markers.forEach((m, i) => {
      const id = CHECKPOINTS[i].id, el = m.getElement();
      el.classList.toggle('done', i === 0 ? !!rideStarted : !!checkpointDone[id]);   // app.js state
      el.classList.toggle('here', id === rideAt);
    });
  }

  function moveRideTo(at){
    if (!S.ride) return;
    styleRideMarkers();
    const from = S.ride.at, path = S.ride.path;
    const target = ridePoint(path, at);
    S.map.easeTo({ center: lngLat(target), zoom: Math.max(S.map.getZoom ? S.map.getZoom() : 14, 14), padding: mapPadding(), duration: 700 });
    if (S.ride.anim) cancelAnimationFrame(S.ride.anim);
    const t0 = performance.now(), ms = 1100;
    const step = now => {
      const k = Math.min(1, (now - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // ease in-out
      S.ride.at = from + (at - from) * e;
      S.ride.car.setLngLat(lngLat(ridePoint(path, S.ride.at)));
      S.ride.anim = k < 1 ? requestAnimationFrame(step) : null;
    };
    S.ride.anim = requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------- live GPS
  async function hasLocationPermission(){
    try{
      if (Geo){
        const s = await Geo.checkPermissions();
        return s.location === 'granted' || s.coarseLocation === 'granted';
      }
      if (navigator.permissions){
        return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted';
      }
    }catch(e){}
    return false;
  }

  // Returns 'precise', 'approximate' (Android 12+ "Approximate" choice) or false.
  async function askLocationPermission(){
    if (Geo){
      try{
        let s = await Geo.checkPermissions();
        if (s.location !== 'granted' && s.coarseLocation !== 'granted'){
          s = await Geo.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        }
        if (s.location === 'granted') return 'precise';
        if (s.coarseLocation === 'granted') return 'approximate';
        return false;
      }catch(e){ return false; }   // e.g. location services switched off
    }
    return navigator.geolocation ? 'precise' : false;   // the browser asks on first use
  }

  function noteApproximate(level){
    if (level === 'approximate'){
      setStatus('Using approximate location, so your pickup pin may be a few hundred metres off — drag it to the exact spot, or allow precise location in Settings › Apps › Rider\'s Stop › Permissions.', 'info');
      return true;
    }
    return false;
  }

  function startWatch(){
    if (S.gps.watchId != null) return;
    const opts = { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 };
    const onPos = c => {
      S.gps.last = { lat: c.latitude, lng: c.longitude };
      S.gps.accuracy = c.accuracy || 30;
      drawGps();
      S.gps.waiters.splice(0).forEach(f => f(S.gps.last));
    };
    const onErr = e => {
      console.warn('GPS error', e);
      setStatus(gpsError(e), 'warn');
      S.gps.waiters.splice(0).forEach(f => f(null));
    };
    if (Geo){
      S.gps.watchId = 'pending';
      Geo.watchPosition(opts, (pos, err) => { if (err) onErr(err); else if (pos) onPos(pos.coords); })
        .then(id => {
          if (S.gps.watchId === 'pending') S.gps.watchId = id;
          else Geo.clearWatch({ id });   // stopped while starting
        })
        .catch(e => { S.gps.watchId = null; onErr(e); });
    } else if (navigator.geolocation){
      S.gps.watchId = navigator.geolocation.watchPosition(p => onPos(p.coords), onErr, opts);
    }
  }

  function stopWatch(){
    const id = S.gps.watchId;
    if (id == null) return;
    S.gps.watchId = null;
    if (Geo){ if (id !== 'pending') Geo.clearWatch({ id }); }
    else if (navigator.geolocation) navigator.geolocation.clearWatch(id);
  }

  function gpsError(e){
    const m = String(e && (e.message || e.code) || '');
    if (/denied|permission|1$/i.test(m)) return 'Location permission is off. Allow it in Settings › Apps › Rider\'s Stop › Permissions.';
    if (/disabled|not enabled|services/i.test(m)) return 'Location is switched off on this phone. Turn it on to use your position.';
    return 'Couldn\'t get your position yet. Move somewhere with a clearer view of the sky, or set pickup on the map.';
  }

  function circle(center, radiusM){
    const pts = [], n = 48, dLat = radiusM / 111320, dLng = radiusM / (111320 * Math.cos(center.lat * Math.PI / 180));
    for (let i = 0; i <= n; i++){
      const a = (i / n) * 2 * Math.PI;
      pts.push([center.lng + dLng * Math.cos(a), center.lat + dLat * Math.sin(a)]);
    }
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
  }

  function drawGps(){
    if (!S.map) return;
    const ll = S.gps.last;
    if (!S.gps.marker){
      const dot = document.createElement('div');
      dot.className = 'gps-dot';
      dot.title = 'You are here';
      S.gps.marker = new S.lib.Marker({ element: dot, anchor: 'center' }).setLngLat(lngLat(ll)).addTo(S.map);
    } else {
      S.gps.marker.setLngLat(lngLat(ll));
    }
    const src = S.map.getSource('gps-accuracy');
    if (src) src.setData({ type: 'FeatureCollection', features: [circle(ll, Math.min(S.gps.accuracy, 2000))] });
  }

  function nextFix(){
    if (S.gps.last) return Promise.resolve(S.gps.last);
    return new Promise(res => { S.gps.waiters.push(res); setTimeout(() => res(null), 20000); });
  }

  async function useMyLocation(){
    const level = await askLocationPermission();
    if (!level){
      setStatus('Location permission is off. Allow it in Settings › Apps › Rider\'s Stop › Permissions, or set pickup on the map.', 'warn');
      return;
    }
    S.gps.allowed = true;
    startWatch();
    setStatus('Finding your position…', 'info');
    const ll = await nextFix();
    if (!ll) return;   // the GPS error message is already showing
    if (!noteApproximate(level)) setStatus('');
    S.map.easeTo({ center: lngLat(ll) });
    pinAt('from', ll, true);
  }

  async function showMyLocation(){
    const level = await askLocationPermission();
    if (!level){
      setStatus('Location permission is off. Allow it in Settings › Apps › Rider\'s Stop › Permissions.', 'warn');
      return;
    }
    S.gps.allowed = true;
    startWatch();
    const ll = await nextFix();
    if (!ll) return;
    noteApproximate(level);
    S.map.easeTo({ center: lngLat(ll), zoom: Math.max(S.map.getZoom(), 15) });
  }

  init();
})();
