// Live map with OpenStreetMap services: free, no API key, no card.
//   Map display:   MapLibre GL JS (bundled in vendor/maplibre) + OpenFreeMap styles
//   Place search:  Photon (search as you type, and "address of this point"); if it is down,
//                  saved demo places and OpenStreetMap's Nominatim (one-off lookups only)
//   Routes:        Valhalla (up to 3 routes, distance, estimated time)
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

  if (!M.enabled){
    setStatus('Live map is switched off (www/js/config.js).', 'info');
    return;
  }

  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const Geo = isNative ? Cap.registerPlugin('Geolocation') : null;

  const S = {
    live: false, lib: null, map: null,
    from: { location: null }, to: { location: null },
    tapTarget: 'from',
    markers: { from: null, to: null },
    routes: [],
    suggestTimer: null, suggestAbort: null,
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
    window.liveMaps = { suggest };
    $('use-my-location').hidden = false;
    $('map-tap-row').hidden = false;
    $('night-note-text').textContent = 'Night trip · check rider reviews';
    setStatus('');
    wireControls();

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
      input.addEventListener('input', () => { S[which].location = null; });   // typed text replaces a picked place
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
    $('map-tap-row').hidden = !(step === 'plan' || step === 'vehicle' || step === 'compare');
    if (!captainStep) moveCaptain(-1);
    if (step === 'ride') setTimeout(showRide, 140); else clearRide();
    setTimeout(captainStep && S.captain ? fitCaptain : fitToRoute, 120);
    if (step === 'plan' || step === 'vehicle' || step === 'compare'){ if (S.gps.allowed) startWatch(); }
    else stopWatch();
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

  // ---------------------------------------------------------------- place search (Photon)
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

  function inRegion(f){
    return !REGION || String((f.properties && f.properties.countrycode) || '').toUpperCase() === REGION;
  }

  // Photon is a free public server with no uptime promise: give it 5 seconds, and after a
  // failure skip it for 2 minutes so the app stays quick while it's down.
  const PHOTON_TIMEOUT_MS = 5000, PHOTON_RETRY_MS = 120000;
  let photonDownUntil = 0;

  async function photonSearch(q, signal, limit){
    if (Date.now() < photonDownUntil) throw new Error('search unavailable');
    const near = S.gps.last || toLL(S.map.getCenter());
    const url = M.searchUrl.replace(/\/+$/, '') + '/api/?q=' + encodeURIComponent(q) + '&limit=' + (limit || 8) + '&lang=en'
      + (near ? '&lat=' + near.lat.toFixed(5) + '&lon=' + near.lng.toFixed(5) : '')
      + (stateBbox() ? '&bbox=' + stateBbox() : '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PHOTON_TIMEOUT_MS);
    const onOuterAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onOuterAbort);
    try{
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('search ' + res.status);
      const data = await res.json();
      return (data.features || []).filter(f => inRegion(f) && inState(f));
    }catch(e){
      if (signal && signal.aborted) throw e;           // the rider typed more: not a failure
      photonDownUntil = Date.now() + PHOTON_RETRY_MS;
      throw new Error('search unavailable');
    }finally{
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }

  // Backup: OpenStreetMap's own search (Nominatim). Its rules allow one-off lookups but not
  // search-as-you-type, so it's used only to resolve a typed place when routes are needed.
  async function nominatimSearch(q){
    const box = stateBbox();
    const v = box ? box.split(',') : null;   // Nominatim wants left,top,right,bottom
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=3&addressdetails=1&accept-language=en&q=' + encodeURIComponent(q)
      + (REGION ? '&countrycodes=' + REGION.toLowerCase() : '')
      + (v ? '&bounded=1&viewbox=' + [v[0], v[3], v[2], v[1]].join(',') : '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try{
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('nominatim ' + res.status);
      const r = (await res.json()).find(x => typeof inChosenState !== 'function' || inChosenState(x.address && x.address.state));
      return r ? { lat: Number(r.lat), lng: Number(r.lon) } : null;
    }catch(e){ throw new Error('search unavailable'); }
    finally{ clearTimeout(timer); }
  }

  // The demo's suggested places, with fixed points (approximate), so the default trip works
  // even when no search service answers.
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
  // Called by app.js renderLocSuggest() while the live map is running.
  function suggest(inputId, suggestId){
    const input = $(inputId), box = $(suggestId);
    const q = input.value.trim();
    clearTimeout(S.suggestTimer);
    if (q.length < 3){ box.classList.remove('show'); box.innerHTML = ''; return true; }

    S.suggestTimer = setTimeout(async () => {
      if (S.suggestAbort) S.suggestAbort.abort();
      const ctrl = S.suggestAbort = new AbortController();
      try{
        const found = (await photonSearch(q, ctrl.signal, 8)).slice(0, 5);
        if (ctrl.signal.aborted || document.activeElement !== input) return;
        if (!found.length){ box.classList.remove('show'); box.innerHTML = ''; return; }
        box.innerHTML = found.map((f, i) => {
          const { main, sub } = photonLabel(f.properties || {});
          return `<button type="button" data-i="${i}"><span class="loc-main">${esc(main)}</span>${sub ? `<span class="loc-sub">${esc(sub)}</span>` : ''}</button>`;
        }).join('');
        box.querySelectorAll('button').forEach(b => {
          b.addEventListener('mousedown', ev => ev.preventDefault());   // keep the box focused until the pick
          b.addEventListener('click', () => {
            const f = found[Number(b.dataset.i)];
            const { main, sub } = photonLabel(f.properties || {});
            box.classList.remove('show');
            const [lng, lat] = f.geometry.coordinates;
            setPoint(inputId, { lat, lng }, sub ? main + ', ' + sub.split(', ')[0] : main);
            if (inputId === 'from') setTapTarget('to');
          });
        });
        box.classList.add('show');
      }catch(e){
        if (e && e.name === 'AbortError') return;
        console.warn('Place search failed', e);
        offlineSuggest(inputId, suggestId, q);
      }
    }, 300);
    return true;
  }

  // Street address for a tapped / dragged / GPS point: Photon, else Nominatim (one lookup per tap).
  async function addressFor(ll){
    if (Date.now() >= photonDownUntil){
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PHOTON_TIMEOUT_MS);
      try{
        const res = await fetch(M.searchUrl.replace(/\/+$/, '') + '/reverse?lat=' + ll.lat + '&lon=' + ll.lng + '&lang=en', { signal: ctrl.signal });
        if (res.ok){
          const f = ((await res.json()).features || [])[0];
          if (!f) return null;
          const p = f.properties || {};
          S.lastState = p.state || null;
          const first = p.name || [p.housenumber, p.street].filter(Boolean).join(' ');
          return uniq([first, p.locality || p.district, p.city || p.county]).join(', ') || null;
        }
      }catch(e){ photonDownUntil = Date.now() + PHOTON_RETRY_MS; }
      finally{ clearTimeout(timer); }
    }
    try{
      const res = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=' + ll.lat + '&lon=' + ll.lng);
      if (!res.ok) return null;
      const r = await res.json();
      const a = r.address || {};
      S.lastState = a.state || null;
      const first = r.name || [a.house_number, a.road].filter(Boolean).join(' ');
      return uniq([first, a.suburb || a.neighbourhood || a.city_district, a.city || a.town || a.county]).join(', ') || null;
    }catch(e){ return null; }
  }
  // When search is down, suggest the built-in places that match (picked ones have fixed points).
  function offlineSuggest(inputId, suggestId, q){
    const box = $(suggestId);
    const ql = q.toLowerCase();
    const inKarnataka = !chosenState() || chosenState().n === 'Karnataka';
    const names = inKarnataka ? (typeof LOCATIONS !== 'undefined' ? LOCATIONS : Object.keys(KNOWN_PLACES)).filter(n => n.toLowerCase().includes(ql)) : [];
    if (!names.length || document.activeElement !== $(inputId)){ box.classList.remove('show'); box.innerHTML = ''; return; }
    box.innerHTML = '<div class="loc-note">Place search is slow right now · showing saved places</div>'
      + names.map(n => `<button type="button"><span class="loc-main">${esc(n)}</span></button>`).join('');
    box.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('mousedown', ev => ev.preventDefault());
      btn.addEventListener('click', () => {
        box.classList.remove('show');
        const name = btn.textContent;
        const ll = knownPlace(name);
        if (ll) setPoint(inputId, ll, name); else { $(inputId).value = name; updateMapLabels(); scheduleRoutes(0); }
        if (inputId === 'from') setTapTarget('to');
      });
    });
    box.classList.add('show');
  }

  // Returns { ll } when found, { ll:null } when the services answered with no match,
  // or { unreachable:true } when no search service answered.
  async function geocode(text){
    const known = knownPlace(text);
    if (known) return { ll: known };
    try{
      const f = (await photonSearch(text, undefined, 3))[0];
      if (f){ const [lng, lat] = f.geometry.coordinates; return { ll: { lat, lng } }; }
      return { ll: null };
    }catch(e){ /* Photon down: try the backup */ }
    try{ return { ll: await nominatimSearch(text) }; }
    catch(e){ return { unreachable: true }; }
  }
  // ---------------------------------------------------------------- points + markers
  function setPoint(which, ll, label){
    S[which].location = ll;
    if (label != null) $(which).value = label;
    updateMapLabels();   // app.js
    placeMarker(which, ll);
    scheduleRoutes(0);
  }

  // Tap, drag or GPS: set the point now, then fill in the street address.
  async function pinAt(which, ll, fromTap){
    setPoint(which, ll, 'Pinned location');
    if (fromTap && which === 'from') setTapTarget('to');
    S.lastState = null;
    const addr = await addressFor(ll);
    if (addr && S[which].location === ll){ $(which).value = addr; updateMapLabels(); }
    if (S.lastState && typeof setRiderState === 'function' && !localStorage.getItem('ridersStopState')) setRiderState(S.lastState, true);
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

  // A typed place that wasn't picked from the list is looked up first.
  async function resolvePoint(which){
    if (S[which].location) return S[which].location;
    const text = $(which).value.trim();
    if (!text) return null;
    const g = await geocode(text);
    if (g.ll && !S[which].location && $(which).value.trim() === text){
      S[which].location = g.ll;
      placeMarker(which, g.ll);
    }
    return g.ll || (g.unreachable ? 'unreachable' : null);
  }

  async function computeRoutes(){
    if (!S.live) return;
    const seq = ++S.routeSeq;
    if (!$('from').value.trim() || !$('to').value.trim()) return;
    setStatus('Finding routes…', 'info');

    const [o, d] = await Promise.all([resolvePoint('from'), resolvePoint('to')]);
    if (seq !== S.routeSeq) return;
    if (o === 'unreachable' || d === 'unreachable'){
      setStatus('Place search isn\'t responding right now. Tap the map to set your ' + (o === 'unreachable' ? 'pickup' : 'drop') + ', or pick a saved place.', 'warn');
      return;
    }
    if (!o || !d){
      setStatus('Couldn\'t find ' + (!o ? 'the pickup' : 'the drop') + ' place. Pick it from the suggestions or tap the map.', 'warn');
      return;
    }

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
    S.routes = list;
    const fastest = list.reduce((best, r, i) => r.sec < list[best].sec ? i : best, 0);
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
    }));
    drawRoutes();
    setLiveRoutes(cards);   // app.js: re-renders route cards, vehicle fares, checkpoints
    fitToRoute();
  }

  async function valhallaRoutes(o, d){
    const res = await fetch(M.routingUrl.replace(/\/+$/, '') + '/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locations: [{ lat: o.lat, lon: o.lng }, { lat: d.lat, lon: d.lng }],
        costing: 'auto', alternates: 2, units: 'kilometers',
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
  function mapPadding(){
    const box = $('live-map').getBoundingClientRect();
    const sheet = $('sheet') ? $('sheet').getBoundingClientRect() : null;
    const pad = { top: 120, right: 40, bottom: 40, left: 40 };
    if (sheet){
      if (sheet.width > box.width * 0.8) pad.bottom = Math.max(40, box.bottom - sheet.top + 24);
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
      S.ride.markers.push(new S.lib.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat(pointAt(path, cp.at))).addTo(S.map));
    });
    const car = document.createElement('div');
    car.className = 'captain-marker riding';
    car.title = 'Your ride';
    car.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-car"/></svg>';
    S.ride.car = new S.lib.Marker({ element: car, anchor: 'center' }).setLngLat(lngLat(pointAt(path, S.ride.at))).addTo(S.map);
    styleRideMarkers();
  }

  function clearRide(){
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
    const target = pointAt(path, at);
    S.map.easeTo({ center: lngLat(target), zoom: Math.max(S.map.getZoom ? S.map.getZoom() : 14, 14), padding: mapPadding(), duration: 700 });
    if (S.ride.anim) cancelAnimationFrame(S.ride.anim);
    const t0 = performance.now(), ms = 1100;
    const step = now => {
      const k = Math.min(1, (now - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // ease in-out
      S.ride.at = from + (at - from) * e;
      S.ride.car.setLngLat(lngLat(pointAt(path, S.ride.at)));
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
