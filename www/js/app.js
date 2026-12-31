  // Sample routes (demo). When the live map is running, js/maps.js replaces
  // this list with real routes via setLiveRoutes().
  let routes = [
    { id:'marigold', name:'Marigold Route', eta:18, dist:'6.4', fare:142,
      light:78, lightLbl:'High', foot:64, footLbl:'Moderate–High',
      dayRank:3, nightRank:1, aiType:'safer' },
    { id:'fastest', name:'Fastest Route', eta:13, dist:'5.9', fare:129,
      light:28, lightLbl:'Low — 2.1 km unlit near the flyover', foot:22, footLbl:'Low after 9 PM',
      dayRank:1, nightRank:3, aiType:'fastest' },
    { id:'sarjapur', name:'Alternate via Sarjapur Rd', eta:22, dist:'7.8', fare:168,
      light:82, lightLbl:'High', foot:74, footLbl:'High — market street',
      dayRank:2, nightRank:2, aiType:null },
  ];

  // Drivers offered for the chosen vehicle. With "Women drivers" on, the second list is used.
  const timedDrivers = [
    { id:'driver1', slot:'Driver 1', name:'Ramesh V.', init:'RV', rides:203, rating:4.9, plate:'KA 05 AB 4521' },
    { id:'driver2', slot:'Driver 2', name:'Suresh K.', init:'SK', rides:128, rating:4.7, plate:'KA 03 MN 7719' },
  ];
  const womenDrivers = [
    { id:'driver3', slot:'Driver 1', name:'Lakshmi R.', init:'LR', rides:176, rating:4.9, woman:true, plate:'KA 01 HC 2208' },
    { id:'driver4', slot:'Driver 2', name:'Fathima S.', init:'FS', rides:94, rating:4.8, woman:true, plate:'KA 51 EF 6034' },
  ];

  // Drivers with complaints aren't offered as a normal choice: they sit under
  // "not suggested" (see renderNearbyDrivers) and are never auto-assigned.
  const nearbyDrivers = [
    { id:'imran', name:'Imran A.', init:'IA', rides:312, rating:4.8, verified:true, plate:'KA 04 JT 9150' },
    { id:'manoj', name:'Manoj T.', init:'MT', rides:64, rating:3.9, verified:false, plate:'KA 02 PL 3387',
      flag:'3 fare complaints · last 30 days' },
  ];
  const nearbyWomenDrivers = [
    { id:'kavya', name:'Kavya N.', init:'KN', rides:41, rating:4.6, verified:true, woman:true, plate:'KA 05 RS 1182' },
  ];

  let womenOnly = false;
  function activeDrivers(){ return womenOnly ? womenDrivers : timedDrivers; }
  function activeNearby(){ return womenOnly ? nearbyWomenDrivers : nearbyDrivers; }
  function vehicleName(){ return (VEHICLES.find(v => v.id === selectedVehicle) || VEHICLES[0]).name; }

  // ---- driver ratings, fair fares and complaints (rules: js/fairness.js; demo data: js/fairness-demo.js) ----
  // DEMO: the rules run on this phone with made-up, labelled demo data. Real enforcement, real
  // discounts and real admin decisions need a server, real sign-in and real driver accounts.
  // Without those two files the app behaves exactly as before.
  const FX = window.RSFairness, FD = window.RSFairnessDemo;
  const fairOn = !!(FX && FD);
  let fairStore = null;
  let currentRideId = null;   // the finished ride on the Rate step (for its rating and complaints)
  function fair(){ if (!fairOn) return null; if (!fairStore) fairStore = FD.load(Date.now()); return fairStore; }
  function fairSave(){ if (fairOn) FD.save(); }
  function allDemoDrivers(){ return timedDrivers.concat(womenDrivers, nearbyDrivers, nearbyWomenDrivers); }
  // The rating shown comes from the valid ratings in the rolling window, not from a fixed number.
  function applyDriverRatings(){
    if (!fairOn) return;
    const now = Date.now();
    allDemoDrivers().forEach(d => {
      const s = FX.driverSummary(fair(), d.id, now, FD.cfg);
      d.fair = s;
      if (s.validCount){
        d.rating = s.display;
        d.validRatings = s.validCount;
        d.demoRatings = FX.validRatings(fair(), d.id, now, FD.cfg).every(r => r.demo);
      }
    });
  }
  applyDriverRatings();
  function isSuspended(d){ return !!(d && d.fair && d.fair.suspended); }
  function ratingCountHtml(d){
    if (d.validRatings == null) return '';
    return ` · ${d.validRatings} ${d.demoRatings ? 'demo ' : ''}rating${d.validRatings === 1 ? '' : 's'}`;
  }
  // Normal fare, Riders Stop discount (only when verified) and what the rider pays. The driver's payout never changes.
  function quoteFor(d){
    const normal = fareFor(selectedVehicle, tripKm());
    if (!fairOn) return { normal, discount: 0, payable: normal, driverPayout: normal, platformFunded: 0, eligible: false };
    return FX.fareQuote(normal, d && d.fair, FD.cfg);
  }
  function discountHtml(d){
    const q = quoteFor(d);
    if (!q.eligible) return '';
    return `
        <div class="fare-break">
          <div><span>Normal fare</span><b class="mono">₹${q.normal}</b></div>
          <div class="disc"><span>Riders Stop discount</span><b class="mono">−₹${q.discount}</b></div>
          <div class="pay"><span>You pay</span><b class="mono">₹${q.payable}</b></div>
          <p class="fare-why">Why: this captain’s recent ratings are low (★ ${d.fair.display} from ${d.fair.validCount} ratings) and were checked, so Riders Stop pays ₹${q.discount} of this ride. The captain still gets the full ₹${q.normal}. Applies when the ride is completed. <span class="ai-chip demo">Demo data</span></p>
        </div>`;
  }

  const TAG_SUGGESTIONS = ['Well-lit','Isolated stretch','Heavy traffic','Market area','Auto stand nearby','CCTV visible','Underpass'];

  let selectedRoute = 'marigold';
  let sosMode = 'text';
  let ratingValue = 0;
  let db = null;

  // live state populated from the shared db; falls back to these seeds if db is unavailable
  // Demo entries. tagCounts = how many riders added each tag.
  const rv = (reviewer, quote, rating, when) => ({ reviewer, quote, rating, when });
  const routeState = {
    marigold: { tags:['Well-lit','Auto stand nearby','CCTV visible','Market area'],
      tagCounts:{ 'Well-lit':14, 'Auto stand nearby':9, 'CCTV visible':6, 'Market area':4 },
      reviews:[
        rv('R.K.', 'Well-lit the whole stretch — the auto stand is right outside my apartment gate.', 4.8, '2 days ago'),
        rv('S.P.', 'Streetlights all the way and shops open till 11. Felt fine at 10:30 PM.', 4.7, '4 days ago'),
        rv('M.N.', 'Police booth near the junction. A little slower but I take this every night.', 4.6, '1 week ago'),
        rv('D.J.', 'One patch near the school is dim, rest is good.', 4.2, '2 weeks ago'),
      ] },
    fastest: { tags:['Isolated stretch','Underpass','Heavy traffic'],
      tagCounts:{ 'Isolated stretch':11, 'Underpass':8, 'Heavy traffic':5 },
      reviews:[
        rv('A.S.', 'Faster, but the flyover underpass is deserted after 9 — felt uneasy waiting at the signal.', 3.2, '3 days ago'),
        rv('K.L.', '2 km with no streetlights near the flyover. Fine in the day.', 3.4, '5 days ago'),
        rv('V.R.', 'Quickest in the afternoon, I avoid it at night.', 3.8, '1 week ago'),
        rv('N.T.', 'Underpass floods a bit in rain and nobody is around.', 2.9, '3 weeks ago'),
      ] },
    sarjapur: { tags:['Busy market','Well-lit','Auto stand nearby'],
      tagCounts:{ 'Busy market':12, 'Well-lit':10, 'Auto stand nearby':3 },
      reviews:[
        rv('P.M.', 'Longer, but the market street stays busy till late — plenty of shops still open.', 4.6, '1 day ago'),
        rv('H.G.', 'Lots of people around even at 10 PM. Traffic is slow near the market.', 4.4, '6 days ago'),
        rv('A.B.', 'Bright and busy, my go-to when I come back late.', 4.7, '2 weeks ago'),
      ] },
  };
  const driverState = {
    driver1: { reviews:[
      rv('Anonymous rider', 'Waited for me to reach the lit entrance before pulling away.', 4.9, '1 day ago'),
      rv('Anonymous rider', 'Followed the route shown in the app, no detours.', 5, '3 days ago'),
      rv('Anonymous rider', 'Polite, asked before turning on the radio.', 4.8, '5 days ago'),
      rv('Anonymous rider', 'Clean auto and charged exactly the app fare.', 4.9, '1 week ago'),
      rv('Anonymous rider', 'Called once to confirm the pickup gate. On time.', 4.8, '2 weeks ago'),
    ] },
    driver2: { reviews:[
      rv('Anonymous rider', 'Took the exact quoted route and dropped right at the gate.', 4.7, '2 days ago'),
      rv('Anonymous rider', 'Safe driving, a few minutes late for pickup.', 4.5, '4 days ago'),
      rv('Anonymous rider', 'Helped with my bags. Fair fare.', 4.8, '1 week ago'),
      rv('Anonymous rider', 'Quiet ride, no issues.', 4.6, '3 weeks ago'),
    ] },
    imran: { reviews:[
      rv('Anonymous rider', 'Very experienced, knows the safe shortcuts.', 4.9, '2 days ago'),
      rv('Anonymous rider', 'Waited till I was inside the building.', 4.8, '1 week ago'),
      rv('Anonymous rider', 'Smooth ride, exact fare.', 4.7, '2 weeks ago'),
    ] },
    manoj: { reviews:[
      rv('Anonymous rider', 'Route matched, but asked for ₹20 extra at drop-off.', 3.9, '4 days ago'),
      rv('Anonymous rider', 'Wanted cash instead of the app fare.', 3.2, '1 week ago'),
      rv('Anonymous rider', 'Took a longer road and charged more.', 3.0, '3 weeks ago'),
    ] },
    driver3: { reviews:[
      rv('Anonymous rider', 'Shared live location without being asked and waited till I was inside.', 4.9, '1 day ago'),
      rv('Anonymous rider', 'Super calm driver, I felt completely safe at 11 PM.', 5, '3 days ago'),
      rv('Anonymous rider', 'Stayed on main roads, exact fare.', 4.9, '1 week ago'),
      rv('Anonymous rider', 'Punctual and friendly.', 4.8, '2 weeks ago'),
    ] },
    driver4: { reviews:[
      rv('Anonymous rider', 'Calm driving, stuck to the main roads after dark.', 4.8, '2 days ago'),
      rv('Anonymous rider', 'Kind and patient while I found the gate.', 4.9, '5 days ago'),
      rv('Anonymous rider', 'Good ride, slightly slow in traffic.', 4.6, '2 weeks ago'),
    ] },
    kavya: { reviews:[
      rv('Anonymous rider', 'Polite and on time.', 4.6, '3 days ago'),
      rv('Anonymous rider', 'New driver but very careful.', 4.5, '1 week ago'),
    ] },
  };

  // Live map routes have no rider reports yet; in demo mode they get sample ones,
  // shown with a "Demo reports" label so they're never mistaken for real ones.
  const DEMO_ROUTE_PROFILES = [
    { light:80, lightLbl:'High', foot:70, footLbl:'Moderate–High',
      tagCounts:{ 'Well-lit':8, 'Market area':5, 'CCTV visible':3 },
      reviews:[ rv('Demo rider', 'Bright road with shops open late.', 4.6, 'demo'),
                rv('Demo rider', 'Busy junctions, felt comfortable at night.', 4.5, 'demo'),
                rv('Demo rider', 'A little slower in evening traffic.', 4.2, 'demo') ] },
    { light:35, lightLbl:'Low — a few dark stretches', foot:40, footLbl:'Low after 9 PM',
      tagCounts:{ 'Isolated stretch':6, 'Heavy traffic':4, 'Well-lit':2 },
      reviews:[ rv('Demo rider', 'Quick in the day, a few dark stretches at night.', 3.5, 'demo'),
                rv('Demo rider', 'Not many people around after 9.', 3.3, 'demo') ] },
    { light:65, lightLbl:'Moderate', foot:60, footLbl:'Moderate',
      tagCounts:{ 'Auto stand nearby':5, 'Well-lit':4 },
      reviews:[ rv('Demo rider', 'Okay road, autos easy to find.', 4.1, 'demo'),
                rv('Demo rider', 'Mostly lit, one quiet patch.', 3.9, 'demo') ] },
  ];
  function seedDemoReports(list){
    if (backendData) return;   // with Firebase, only real reports are shown
    // the fastest route gets the mixed profile, so the demo shows a real trade-off
    const order = list.map((r, i) => i).sort((a, b) => list[a].eta - list[b].eta);
    order.forEach((idx, rank) => {
      const r = list[idx];
      const p = DEMO_ROUTE_PROFILES[rank === 0 ? 1 : (rank === 1 ? 0 : 2)];
      Object.assign(r, { light:p.light, lightLbl:p.lightLbl, foot:p.foot, footLbl:p.footLbl, demo:true });
      if (!routeState[r.id] || !routeState[r.id].seeded){
        routeState[r.id] = { tags:Object.keys(p.tagCounts), tagCounts:Object.assign({}, p.tagCounts),
                             reviews:p.reviews.slice(), seeded:true };
      }
    });
  }

  // ---- live routes + distance-based fares ----
  // Estimated fare = base + per-km, never below the minimum. Demo rates; adjust freely.
  const FARE_RULES = {
    bike:      { base:20,  perKm:8,  min:30 },
    ebike:     { base:15,  perKm:7,  min:25 },
    erickshaw: { base:20,  perKm:10, min:30 },
    auto:      { base:30,  perKm:15, min:40 },
    cab:       { base:50,  perKm:16, min:90 },    // Cab Mini (id kept as 'cab' for saved rides)
    sedan:     { base:60,  perKm:19, min:110 },
    suv:       { base:80,  perKm:24, min:150 },
    premium:   { base:100, perKm:28, min:200 },
  };

  // Trip length used for fares: the live route, or the selected sample route.
  function tripKm(r){
    r = r || routes.find(x => x.id === selectedRoute) || routes[0];
    return r ? (r.live ? r.distKm : Number(r.dist)) : 6;
  }
  function fareFor(vehicleId, km){
    const f = FARE_RULES[vehicleId] || FARE_RULES.auto;
    return Math.max(f.min, Math.round(f.base + f.perKm * km));
  }

  let liveTrip = null;   // { km, min } of the selected live route; null in demo mode

  function updateLiveTrip(){
    const r = routes.find(x => x.id === selectedRoute);
    liveTrip = (r && r.live) ? { km: r.distKm, min: r.eta } : null;
  }

  function setLiveRoutes(list){
    routes = list;
    // saved routes are private: no demo reports, nothing read from or sent to the server
    seedDemoReports(list.filter(r => !r.saved));
    list.filter(r => !r.saved).forEach(r => watchRouteData(r.id));   // live reviews / tags for these routes
    // a new trip starts on its fastest route; a refresh of the same trip keeps your choice
    if (!list.some(r => r.id === selectedRoute)){
      selectedRoute = (list.find(r => r.aiType === 'fastest-live') || list[0]).id;
    }
    updateLiveTrip();
    renderRoutes();
    renderVehicles();
    renderStepper();
    document.dispatchEvent(new CustomEvent('routeselect', { detail: selectedRoute }));
  }

  function shortPlace(id, fallback){
    const v = document.getElementById(id).value.trim();
    return v ? v.split(',')[0] : fallback;
  }

  function meterColor(v){ return v >= 55 ? 'var(--good)' : 'var(--warn)'; }
  function ratingColor(r){ return r >= 4 ? 'var(--good)' : 'var(--warn)'; }

  function openGoogleMaps(){
    const from = document.getElementById('from').value.trim();
    const to = document.getElementById('to').value.trim();
    if (!from || !to) return;
    const url = 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(from) + '&destination=' + encodeURIComponent(to) + '&travelmode=driving';
    // In the Android app, navigating to an outside URL hands it to Android, which opens the Google Maps app.
    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()){
      location.href = url;
      return;
    }
    window.open(url, '_blank', 'noopener');
  }

  // Ride types, like the big ride apps. eta = minutes until pickup (demo values).
  // maxKm: longer trips get a "short trips" note (e-rickshaws are slow and battery-limited).
  const VEHICLES = [
    { id:'bike',      name:'Bike',          icon:'i-bike',     eta:3,  note:'1 seat',             twoWheeler:true },
    { id:'ebike',     name:'Electric bike', icon:'i-scooter',     eta:5,  note:'1 seat · electric',  twoWheeler:true },
    { id:'erickshaw', name:'E-rickshaw',    icon:'i-erick',    eta:6,  note:'4 seats · electric', maxKm:8 },
    { id:'auto',      name:'Auto',          icon:'i-auto',     eta:4,  note:'3 seats' },
    { id:'cab',       name:'Cab Mini',      icon:'i-car',      eta:6,  note:'4 seats · hatchback' },
    { id:'sedan',     name:'Cab Sedan',     icon:'i-car',      eta:7,  note:'4 seats · more legroom' },
    { id:'suv',       name:'Cab XL',        icon:'i-suv',      eta:9,  note:'6 seats · SUV' },
    { id:'premium',   name:'Cab Premium',   icon:'i-premium',  eta:10, note:'4 seats · top-rated drivers' },
  ];
  const WOMEN_EXTRA_WAIT = 4;   // minutes: fewer women drivers are on the road
  let selectedVehicle = 'auto';

  function renderVehicles(){
    const hour = Number(document.getElementById('time').value);
    const isNight = hour >= 20 || hour < 6;
    const pick = vehiclePick();            // js/picks.js
    const recommendedId = pick.id;
    const km = tripKm();

    document.getElementById('vehicle-list').innerHTML = VEHICLES.map(v => {
      const off = !vehicleOffered(v.id);
      const checked = v.id === selectedVehicle && !off;
      const recommended = v.id === recommendedId && !off;
      const eta = v.eta + (womenOnly ? WOMEN_EXTRA_WAIT : 0);
      const cautions = [];
      if (v.twoWheeler && isNight) cautions.push('Less visible at night');
      if (v.maxKm && km > v.maxKm) cautions.push('Best for trips under ' + v.maxKm + ' km');
      if (off) return `
      <div class="vehicle-card unavailable" role="radio" aria-checked="false" aria-disabled="true">
        <div class="v-icon"><svg class="icon" viewBox="0 0 24 24"><use href="#${v.icon}"/></svg></div>
        <div class="v-main">
          <div class="v-name-row"><span class="v-name">${v.name}</span></div>
          <div class="v-note">No women drivers for this ride type</div>
        </div>
        <div class="v-fare"><div class="num mono">₹${fareFor(v.id, km)}</div><div class="lbl">est.</div></div>
      </div>`;
      return `
      <div class="vehicle-card" role="radio" tabindex="0" aria-checked="${checked}" onclick="selectVehicle('${v.id}')"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectVehicle('${v.id}')}">
        <div class="v-icon"><svg class="icon" viewBox="0 0 24 24"><use href="#${v.icon}"/></svg></div>
        <div class="v-main">
          <div class="v-name-row">
            <span class="v-name">${v.name}</span>
            ${recommended ? '<span class="rec-badge smart">Smart pick</span>' : ''}
          </div>
          <div class="v-note">${v.note} · ${eta} min</div>
          ${recommended ? whyHtml(pick) : ''}
          ${cautions.map(c => `<div class="v-caution"><svg class="icon" viewBox="0 0 24 24"><use href="#i-alert"/></svg>${c}</div>`).join('')}
        </div>
        <div class="v-fare">
          <div class="num mono">₹${fareFor(v.id, km)}</div>
          <div class="lbl">est.</div>
        </div>
      </div>`;
    }).join('');
    document.getElementById('women-toggle').checked = womenOnly;
    // ✦ suggestion for women riders (never switched on for them)
    const hint = document.getElementById('women-hint');
    const suggest = riderGender() === 'woman' && !womenOnly;
    hint.hidden = !(suggest || womenOnly);
    hint.textContent = womenOnly
      ? '✦ Demo drivers: women drivers drive Bike, E-rickshaw, Auto and Cab Mini. Pickup can take about ' + WOMEN_EXTRA_WAIT + ' min longer.'
      : '✦ Prefer a woman driver? Turn on Women drivers above (demo drivers). It\'s your choice.';
  }

  // Women drivers are only on these ride types (demo fleet).
  const WOMEN_VEHICLES = ['bike','erickshaw','auto','cab'];
  function vehicleOffered(id){ return !womenOnly || WOMEN_VEHICLES.includes(id); }

  function selectVehicle(id){
    if (!vehicleOffered(id)) return;
    const changed = id !== selectedVehicle;
    selectedVehicle = id;
    if (changed) resetDriverChoice();   // drivers are offered per vehicle type
    renderVehicles(); renderRoutes(); renderStepper();
  }

  // "Women drivers" switches the driver list; a new choice is needed.
  function setWomenOnly(on){
    womenOnly = !!on;
    resetDriverChoice();
    // the chosen ride may have no women drivers: move to the best one that does
    if (!vehicleOffered(selectedVehicle)) selectedVehicle = vehiclePick().id;
    renderVehicles(); renderRoutes(); renderStepper();
  }

  // 'cancelled' sits outside the normal order: only a cancel reaches it
  const WIZARD_STEPS = ['plan','vehicle','compare','drivers','arriving','pickup','ride','rate','cancelled'];
  // once the captain is at your door there's no going back through the steps
  const NO_BACK_STEPS = ['pickup','ride','rate','cancelled'];
  let currentStep = 0;

  function showStep(i){
    currentStep = i;
    WIZARD_STEPS.forEach((id, idx) => {
      document.getElementById(id).style.display = idx === i ? '' : 'none';
    });
    if (WIZARD_STEPS[i] === 'drivers' && !driverChosen && !countdownTimer){
      countdownTimer = setInterval(tickCountdown, 1000);
    }
    const step = WIZARD_STEPS[i];
    if (step === 'arriving') startArrival();
    if (step === 'ride') renderRide();
    if (step === 'rate') renderRouteReview();
    document.getElementById('safety-fab').hidden = step !== 'ride';
    if (step !== 'ride') closeSafety();
    if (!['arriving','pickup','ride'].includes(step)) closeCancel();
    const sheet = document.getElementById('sheet');
    if (sheet){ sheet.scrollTop = 0; sheet.dataset.step = step; }   // css: on a phone, map steps keep ~40% for the panel
    setSheetExpanded(false);   // every step starts balanced
    const toggle = document.getElementById('sheet-toggle');
    if (toggle) toggle.hidden = !BALANCED_STEPS.includes(step);
    updateSheetHeight();
    document.dispatchEvent(new CustomEvent('stepchange', { detail: WIZARD_STEPS[i] }));
  }

  // Phone, map steps (vehicle, routes, drivers, captain, ride): the panel is limited to about 40% of
  // the screen (css .sheet[data-step]) so the route and markers stay visible; it scrolls inside.
  // "Show more" lifts the limit until the next step or until tapped again.
  const BALANCED_STEPS = ['vehicle','compare','drivers','arriving','pickup','ride'];
  function setSheetExpanded(on){
    const sheet = document.getElementById('sheet'), btn = document.getElementById('sheet-toggle');
    if (sheet) sheet.classList.toggle('expanded', !!on);
    if (btn){
      btn.setAttribute('aria-expanded', on ? 'true' : 'false');
      btn.querySelector('.sheet-toggle-text').textContent = on ? 'Show the map' : 'Show more';
    }
  }
  function toggleSheetSize(){
    const sheet = document.getElementById('sheet');
    setSheetExpanded(!sheet.classList.contains('expanded'));
    updateSheetHeight();
  }

  // The map controls sit just above the bottom sheet: share its height as --sheet-h.
  // When the panel's height settles at a new value, the map re-fits the route into the space above it.
  let lastSheetH = 0, refitTimer = null;
  function updateSheetHeight(){
    const sheet = document.getElementById('sheet');
    if (!sheet) return;
    const r = sheet.getBoundingClientRect();
    const coversBottom = r.width > window.innerWidth * 0.8;   // phone: sheet across the bottom
    const h = coversBottom ? Math.round(r.height) : 0;
    document.documentElement.style.setProperty('--sheet-h', h + 'px');
    const step = WIZARD_STEPS[currentStep];
    if (coversBottom && Math.abs(h - lastSheetH) > 24 && !sheet.classList.contains('expanded') && ['vehicle','compare','drivers','arriving','pickup'].includes(step)){
      clearTimeout(refitTimer);
      refitTimer = setTimeout(() => { if (window.liveMaps && window.liveMaps.refit) window.liveMaps.refit(); }, 250);
    }
    lastSheetH = h;
  }
  if (window.ResizeObserver){
    new ResizeObserver(updateSheetHeight).observe(document.getElementById('sheet'));
  }
  window.addEventListener('resize', updateSheetHeight);

  // ---- account drawer ----
  function openAccount(){
    syncGenderButtons();
    renderContactsEditor('drawer-contacts', profile.contacts);
    document.getElementById('drawer-contacts-error').style.display = 'none';
    document.getElementById('drawer-contacts-saved').hidden = true;
    document.getElementById('account-drawer').hidden = false;
    document.getElementById('drawer-scrim').hidden = false;
  }
  function closeAccount(){
    document.getElementById('account-drawer').hidden = true;
    document.getElementById('drawer-scrim').hidden = true;
  }
  function accountOpen(){ return !document.getElementById('account-drawer').hidden; }
  function initials(name){
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || 'R')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  function goNext(){
    // live map: pickup and drop must be places you chose (from the list, or a pin), never a guess
    if (WIZARD_STEPS[currentStep] === 'plan' && window.liveMaps && window.liveMaps.confirmTrip && !window.liveMaps.confirmTrip()) return;
    // without the live map: both boxes must still be filled in (they start empty)
    if (WIZARD_STEPS[currentStep] === 'plan' && !window.liveMaps){
      const empty = ['from', 'to'].find(id => !document.getElementById(id).value.trim());
      if (empty){
        const status = document.getElementById('map-status');
        status.textContent = empty === 'from' ? 'Enter your pickup location first.' : 'Enter your destination first.';
        status.dataset.kind = 'warn';
        status.hidden = false;
        document.getElementById(empty).focus();
        return;
      }
    }
    if (currentStep < WIZARD_STEPS.indexOf('rate')) showStep(currentStep + 1);
  }
  function canGoBack(){ return currentStep > 0 && !NO_BACK_STEPS.includes(WIZARD_STEPS[currentStep]); }
  function goBack(){ if (canGoBack()) showStep(currentStep - 1); }

  const LOCATIONS = ['Whitefield Metro Station','HSR Layout, Sector 2','Indiranagar 100 Feet Road','Koramangala 5th Block','MG Road Metro Station','Electronic City Phase 1','Marathahalli Bridge','BTM Layout 2nd Stage','Jayanagar 4th Block','Sarjapur Road'];

  // ---- state picker: place search stays inside the chosen state ----
  // c = capital or main city [lat, lng]; b = rough bounding box [west, south, east, north]
  const INDIA_STATES = [
    { n:'Andhra Pradesh',    c:[16.506,80.648], b:[76.7,12.6,84.8,19.95] },
    { n:'Arunachal Pradesh', c:[27.084,93.605], b:[91.5,26.6,97.45,29.5] },
    { n:'Assam',             c:[26.144,91.736], b:[89.7,24.1,96.1,28.0] },
    { n:'Bihar',             c:[25.594,85.137], b:[83.3,24.3,88.3,27.55] },
    { n:'Chhattisgarh',      c:[21.251,81.629], b:[80.2,17.75,84.4,24.15] },
    { n:'Goa',               c:[15.490,73.827], b:[73.65,14.85,74.35,15.82] },
    { n:'Gujarat',           c:[23.022,72.571], b:[68.1,20.1,74.5,24.75] },
    { n:'Haryana',           c:[28.459,77.026], b:[74.45,27.65,77.6,30.95] },
    { n:'Himachal Pradesh',  c:[31.105,77.173], b:[75.55,30.35,79.0,33.25] },
    { n:'Jharkhand',         c:[23.344,85.310], b:[83.3,21.95,87.95,25.35] },
    { n:'Karnataka',         c:[12.9716,77.5946], b:[74.0,11.55,78.6,18.5] },
    { n:'Kerala',            c:[9.931,76.267],  b:[74.85,8.15,77.45,12.8] },
    { n:'Madhya Pradesh',    c:[23.259,77.413], b:[74.0,21.05,82.85,26.9] },
    { n:'Maharashtra',       c:[19.076,72.878], b:[72.6,15.6,80.9,22.05] },
    { n:'Manipur',           c:[24.817,93.937], b:[93.0,23.8,94.8,25.7] },
    { n:'Meghalaya',         c:[25.578,91.893], b:[89.8,25.0,92.85,26.15] },
    { n:'Mizoram',           c:[23.727,92.718], b:[92.25,21.9,93.45,24.55] },
    { n:'Nagaland',          c:[25.675,94.110], b:[93.3,25.2,95.25,27.05] },
    { n:'Odisha',            c:[20.296,85.825], b:[81.35,17.8,87.5,22.6], a:['orissa'] },
    { n:'Punjab',            c:[30.901,75.857], b:[73.85,29.5,76.95,32.55] },
    { n:'Rajasthan',         c:[26.912,75.787], b:[69.45,23.05,78.3,30.2] },
    { n:'Sikkim',            c:[27.339,88.607], b:[88.0,27.05,88.95,28.15] },
    { n:'Tamil Nadu',        c:[13.083,80.271], b:[76.2,8.05,80.4,13.6] },
    { n:'Telangana',         c:[17.385,78.487], b:[77.2,15.8,81.35,19.95] },
    { n:'Tripura',           c:[23.831,91.287], b:[91.1,22.9,92.35,24.55] },
    { n:'Uttar Pradesh',     c:[26.847,80.946], b:[77.05,23.85,84.65,30.45] },
    { n:'Uttarakhand',       c:[30.317,78.032], b:[77.55,28.7,81.05,31.5], a:['uttaranchal'] },
    { n:'West Bengal',       c:[22.573,88.364], b:[85.8,21.5,89.9,27.25] },
    { n:'Andaman and Nicobar Islands', ut:true, c:[11.623,92.726], b:[92.2,6.7,94.3,13.7], a:['andamanandnicobar'] },
    { n:'Chandigarh',        ut:true, c:[30.733,76.779], b:[76.68,30.65,76.85,30.8] },
    { n:'Dadra and Nagar Haveli and Daman and Diu', ut:true, c:[20.397,72.832], b:[70.85,20.0,73.25,20.8], a:['dadraandnagarhaveli','damananddiu'] },
    { n:'Delhi',             ut:true, c:[28.6139,77.209], b:[76.83,28.4,77.35,28.89], a:['nationalcapitalterritoryofdelhi','newdelhi'] },
    { n:'Jammu and Kashmir', ut:true, c:[34.084,74.797], b:[73.25,32.25,76.8,35.1] },
    { n:'Ladakh',            ut:true, c:[34.152,77.577], b:[75.3,32.3,80.4,36.0] },
    { n:'Lakshadweep',       ut:true, c:[10.567,72.642], b:[71.7,8.2,74.0,12.4] },
    { n:'Puducherry',        ut:true, c:[11.934,79.830], b:[75.5,10.8,82.3,16.8], a:['pondicherry'] },
  ];
  const STATE_KEY = 'ridersStopState';
  const normState = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
  function findState(name){
    const k = normState(name);
    return k ? INDIA_STATES.find(s => normState(s.n) === k || (s.a || []).includes(k)) || null : null;
  }
  let riderState = (findState(localStorage.getItem(STATE_KEY)) || findState('Karnataka')).n;
  function currentState(){ return findState(riderState); }
  // does a place's state (from a search result) belong to the chosen state? unknown → keep it
  function inChosenState(placeState){ return !placeState || findState(placeState) === currentState(); }

  function renderStatePicker(){
    const sel = document.getElementById('state-select');
    const opt = s => `<option value="${s.n}">${s.n}</option>`;
    sel.innerHTML = `<optgroup label="States">${INDIA_STATES.filter(s => !s.ut).map(opt).join('')}</optgroup>`
      + `<optgroup label="Union territories">${INDIA_STATES.filter(s => s.ut).map(opt).join('')}</optgroup>`;
    sel.value = riderState;
    document.getElementById('state-hint').hidden = !!localStorage.getItem(STATE_KEY);   // shown until you choose once
  }
  function setRiderState(name, auto){
    const s = findState(name);
    if (!s) return;
    const changed = s.n !== riderState;
    riderState = s.n;
    try{ localStorage.setItem(STATE_KEY, s.n); }catch(e){}
    renderStatePicker();
    if (!changed) return;
    // the demo's saved places are in Bengaluru: clear them when you pick another state
    if (!auto){
      ['from', 'to'].forEach(id => {
        const el = document.getElementById(id);
        if (s.n !== 'Karnataka' && LOCATIONS.includes(el.value.trim())) el.value = '';
      });
      updateMapLabels();
    }
    document.dispatchEvent(new CustomEvent('statechange', { detail: { state: s, auto: !!auto } }));
  }

  function renderLocSuggest(inputId, suggestId){
    // live place search (js/maps.js) takes over when the map is running
    if (window.liveMaps && window.liveMaps.suggest(inputId, suggestId)) return;
    const input = document.getElementById(inputId);
    const el = document.getElementById(suggestId);
    const q = input.value.trim().toLowerCase();
    const matches = riderState === 'Karnataka' ? LOCATIONS.filter(l => l.toLowerCase().includes(q)) : [];
    if (!matches.length){ el.classList.remove('show'); el.innerHTML = ''; return; }
    el.innerHTML = matches.map(l => `<button type="button" onclick="pickLocation('${inputId}','${suggestId}',this)">${l}</button>`).join('');
    el.classList.add('show');
  }

  function pickLocation(inputId, suggestId, btn){
    document.getElementById(inputId).value = btn.textContent;
    document.getElementById(suggestId).classList.remove('show');
    updateMapLabels();
  }

  function wireLocationField(inputId, suggestId){
    const input = document.getElementById(inputId);
    // × to clear the box (hidden while it's empty, via :placeholder-shown)
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'loc-clear';
    clear.setAttribute('aria-label', inputId === 'from' ? 'Clear pickup' : 'Clear drop');
    clear.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-close"/></svg>';
    clear.addEventListener('mousedown', e => e.preventDefault());
    clear.addEventListener('click', () => {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      updateMapLabels();
    });
    input.after(clear);
    input.addEventListener('focus', () => renderLocSuggest(inputId, suggestId));
    input.addEventListener('input', () => renderLocSuggest(inputId, suggestId));
    input.addEventListener('blur', () => setTimeout(() => document.getElementById(suggestId).classList.remove('show'), 150));
  }

  function updateMapLabels(){
    const from = document.getElementById('from').value.trim() || 'Pickup location';
    const to = document.getElementById('to').value.trim() || 'Drop location';
    document.getElementById('mp-from-label').textContent = from;
    document.getElementById('mp-to-label').textContent = to;
    // "Choose ride" looks unavailable until both places are chosen (live map: picked from the
    // suggestions or pinned; without the map: both filled in). A tap still explains what's missing.
    document.getElementById('plan-next').setAttribute('aria-disabled', planReady() ? 'false' : 'true');
    renderStepper();
  }
  function planReady(){
    if (window.liveMaps && window.liveMaps.tripReady) return window.liveMaps.tripReady();
    return ['from', 'to'].every(id => document.getElementById(id).value.trim());
  }

  function backendOn(){ return !!(window.backend && window.backend.configured); }

  function showLoginError(id, msg){
    const el = document.getElementById(id);
    el.textContent = msg;
    el.style.display = 'block';
  }

  async function sendOtp(){
    const nameInput = document.getElementById('login-name');
    const name = nameInput.value.trim();
    const phoneInput = document.getElementById('login-phone');
    const phone = phoneInput.value.trim();
    const errorEl = document.getElementById('phone-error');
    document.getElementById('name-error').style.display = 'none';

    if (!/^\d{10}$/.test(phone)){
      showLoginError('phone-error', 'Enter a valid 10-digit phone number.');
      phoneInput.focus();
      return;
    }
    errorEl.style.display = 'none';
    if (!name){
      showLoginError('name-error', 'Enter your name.');
      nameInput.focus();
      return;
    }
    if (!profile.gender){
      showLoginError('gender-error', 'Choose one option.');
      return;
    }

    if (backendOn()){
      // real SMS via Firebase
      const btn = document.getElementById('send-otp-btn');
      btn.disabled = true; btn.textContent = 'Sending…';
      try{
        const full = await window.backend.sendCode(name, phone);
        document.getElementById('otp-hint').textContent = 'We sent a 6-digit code to ' + full + '.';
        document.getElementById('login-step-2').classList.add('show');
        document.getElementById('login-otp').focus();
      }catch(e){
        console.warn('sendCode', e);
        showLoginError('phone-error', window.backend.errorText(e));
      }finally{
        btn.disabled = false; btn.textContent = 'Send OTP';
      }
      return;
    }

    document.getElementById('login-step-2').classList.add('show');
    document.getElementById('login-otp').focus();
  }

  // ---- rider profile: gender + emergency contacts, kept on this phone only (never uploaded) ----
  const PROFILE_KEY = 'ridersStopProfile';
  function loadProfile(){
    const base = { gender:null, contacts:[], setupDone:false };
    try{ return Object.assign(base, JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}')); }catch(e){ return base; }
  }
  const profile = loadProfile();
  function saveProfile(){ try{ localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); }catch(e){} }
  function riderGender(){ return profile.gender || 'none'; }

  function pickGender(g, save){
    profile.gender = g;
    syncGenderButtons();
    document.getElementById('gender-error').style.display = 'none';
    if (save){ saveProfile(); applyGender(); renderContactsUse(); }
  }
  function syncGenderButtons(){
    document.querySelectorAll('[data-gender]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.gender === profile.gender)));
  }
  // Gender only changes suggestions and their wording; every ride type stays open to everyone.
  function applyGender(){
    const man = riderGender() === 'man';
    document.getElementById('women-row').hidden = man;   // women-only rides aren't offered to men
    if (man && womenOnly){ setWomenOnly(false); return; }
    renderVehicles(); renderRoutes();
  }

  // contacts editor (login setup and account drawer)
  function contactRowHtml(c){
    return `<div class="contact-row">
        <input type="text" class="c-name" placeholder="Name" maxlength="30" value="${escapeHtml(c.name || '')}" aria-label="Contact name">
        <input type="tel" class="c-phone" inputmode="numeric" maxlength="10" placeholder="Phone" value="${escapeHtml(c.phone || '')}" aria-label="Contact phone" oninput="this.value=this.value.replace(/\\D/g,'').slice(0,10)">
        <button type="button" class="c-remove" aria-label="Remove contact" onclick="removeContactRow(this)">×</button>
      </div>`;
  }
  function renderContactsEditor(id, list){
    const rows = list && list.length ? list : [{ name:'', phone:'' }];
    document.getElementById(id).innerHTML = rows.map(contactRowHtml).join('')
      + `<button type="button" class="add-contact" onclick="addContactRow('${id}')">+ Add another contact</button>`;
  }
  function addContactRow(id){
    document.getElementById(id).querySelector('.add-contact').insertAdjacentHTML('beforebegin', contactRowHtml({}));
  }
  function removeContactRow(btn){
    const ed = btn.closest('.contacts-editor');
    btn.parentElement.remove();
    if (!ed.querySelector('.contact-row')) addContactRow(ed.id);
  }
  function readContacts(id){
    const out = [];
    for (const row of document.getElementById(id).querySelectorAll('.contact-row')){
      const name = row.querySelector('.c-name').value.trim();
      const phone = row.querySelector('.c-phone').value.trim();
      if (!name && !phone) continue;
      if (!name) return { error:'Add a name for ' + phone + '.' };
      if (!/^\d{10}$/.test(phone)) return { error:'Enter a 10-digit number for ' + name + '.' };
      out.push({ name, phone });
    }
    return { list: out };
  }

  // first sign-in on this phone: ask who to alert (and gender, if not asked yet)
  let pendingName = null;
  function showSetup(){
    document.querySelector('.login-card').classList.add('setup-mode');
    document.getElementById('login-step-3').hidden = false;
    document.getElementById('setup-gender-field').hidden = !!profile.gender;
    syncGenderButtons();
    renderContactsEditor('setup-contacts', profile.contacts);
  }
  function finishSetup(skip){
    const err = document.getElementById('setup-error');
    err.style.display = 'none';
    if (!profile.gender){ showLoginError('setup-error', 'Choose how you’d like to be identified (or Prefer not to say).'); return; }
    if (!skip){
      const r = readContacts('setup-contacts');
      if (r.error){ showLoginError('setup-error', r.error); return; }
      if (!r.list.length){ showLoginError('setup-error', 'Add at least one contact, or tap Skip for now.'); return; }
      profile.contacts = r.list;
    }
    profile.setupDone = true;
    saveProfile();
    enterApp(pendingName || 'Rider');
  }

  function saveDrawerContacts(){
    const r = readContacts('drawer-contacts');
    const err = document.getElementById('drawer-contacts-error');
    const ok = document.getElementById('drawer-contacts-saved');
    ok.hidden = true;
    if (r.error){ err.textContent = r.error; err.style.display = 'block'; return; }
    err.style.display = 'none';
    profile.contacts = r.list;
    saveProfile();
    renderContactsUse();
    ok.hidden = false;
  }

  // recent places + cached search answers on this phone (js/maps.js keeps them)
  function clearRecentSearchesUI(){
    if (typeof window.clearRecentSearches === 'function') window.clearRecentSearches();
    document.getElementById('recent-cleared').hidden = false;
  }

  function contactNames(max){
    const names = profile.contacts.map(c => c.name);
    if (!max || names.length <= max) return names.join(', ');
    return names.slice(0, max).join(', ') + ' +' + (names.length - max);
  }
  // where contacts show up: safety toolkit, SOS text, checkpoint alerts
  function renderContactsUse(){
    const has = profile.contacts.length > 0;
    document.getElementById('checkin-chips').innerHTML = has
      ? profile.contacts.map(c => `<span class="chip">${escapeHtml(c.name)}</span>`).join('')
      : '<button type="button" class="chip add" onclick="closeSafety(); openAccount()">+ Add an emergency contact</button>';
    // simulated: nothing is sent anywhere, so the text must never say it is
    document.getElementById('sos-sub').textContent = 'Demo – no alert is sent'
      + (has ? ' (not to ' + contactNames() + ' or anyone else)' : '') + '. In an emergency call 112.';
    const on = document.getElementById('checkin-toggle').checked;
    // women riders: check-in alerts stand out in the toolkit (nothing is switched on or off for them)
    document.getElementById('checkin-toggle').closest('.toolkit-row').classList.toggle('highlight', riderGender() === 'woman');
    document.getElementById('cp-explain-alerts').textContent = !has
      ? 'Check-in alerts are a demo: no alert is sent. Add an emergency contact from your account to try them.'
      : on ? 'Check-in alerts are a demo: no alert is sent to ' + contactNames() + ' when you check in. In an emergency call 112.'
           : 'Check-in alerts (demo) are off. Turn them on in the Safety toolkit.';
    renderStepper();
  }

  function completeLogin(name){
    pendingName = name;
    if (!profile.setupDone){ showSetup(); return; }
    enterApp(name);
  }

  function enterApp(name){
    document.getElementById('login-gate').style.display = 'none';
    document.getElementById('rider-greeting-text').textContent = name;
    document.getElementById('avatar-initials').textContent = initials(name);
    document.getElementById('avatar-initials-lg').textContent = initials(name);
    document.getElementById('logout-btn').style.display = '';
    updateSheetHeight();
    applyGender();
    renderContactsUse();
    if (backendOn() && window.backend.live) connectBackendData();
    setTimeout(() => { if (window.guideMaybeStart) window.guideMaybeStart(); }, 700);   // first-time tips (js/guide.js)
  }

  async function logout(){
    try{ localStorage.removeItem('ridersStopUser'); localStorage.removeItem(PROFILE_KEY); }catch(e){}   // contacts are personal: clear them too
    if (backendOn()){ try{ await window.backend.signOut(); }catch(e){} }
    location.reload();
  }

  async function verifyLogin(){
    const otpInput = document.getElementById('login-otp');
    const otp = otpInput.value.trim();
    const name = document.getElementById('login-name').value.trim() || 'Rider';
    const errorEl = document.getElementById('otp-error');

    if (backendOn()){
      if (!/^\d{6}$/.test(otp)){
        showLoginError('otp-error', 'Enter the 6-digit code from the SMS.');
        otpInput.focus();
        return;
      }
      const btn = document.getElementById('verify-otp-btn');
      btn.disabled = true; btn.textContent = 'Verifying…';
      try{
        await window.backend.confirmCode(otp);   // the sign-in listener then opens the app
        errorEl.style.display = 'none';
      }catch(e){
        console.warn('confirmCode', e);
        showLoginError('otp-error', window.backend.errorText(e));
        otpInput.focus(); otpInput.select();
      }finally{
        btn.disabled = false; btn.textContent = 'Verify & continue';
      }
      return;
    }

    // DEMO ONLY: this fixed code is NOT authentication. It's used only while Firebase phone
    // sign-in isn't configured; the search Worker treats these riders as anonymous. For the
    // college demo it stays, labelled "Demo Login – Not real authentication" on the sign-in
    // card (RELEASE_CHECKLIST.md).
    if (otp !== '1234'){
      showLoginError('otp-error', 'Incorrect OTP — enter 1234 to continue.');
      otpInput.focus();
      otpInput.select();
      return;
    }
    errorEl.style.display = 'none';
    try{ localStorage.setItem('ridersStopUser', JSON.stringify({ name })); }catch(e){}
    completeLogin(name);
  }

  function escapeHtml(s){
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // The latest 2 reviews, with "See all" for the rest. key remembers the open state across re-renders.
  function reviewListHtml(reviews, key){
    if (!reviews || !reviews.length) return '<div class="db-note">No reviews yet.</div>';
    const all = !!key && openDetails.has('all-' + key);
    const shown = all ? reviews : reviews.slice(0, 2);
    return '<div class="review-list">' + shown.map(r => `
      <div class="review-item">&ldquo;${escapeHtml(r.quote)}&rdquo;
        <div class="r-meta"><span class="stars" style="color:${ratingColor(r.rating)}">★ ${r.rating}</span><span>${escapeHtml(r.reviewer || 'Anonymous rider')}</span>${r.when && r.when !== 'demo' ? `<span>· ${escapeHtml(r.when)}</span>` : ''}</div>
      </div>`).join('') + '</div>'
      + (key && reviews.length > 2
        ? `<button type="button" class="see-all" onclick="event.stopPropagation(); toggleAllReviews('${key}')">${all ? 'Show less' : 'See all ' + reviews.length + ' reviews'}</button>`
        : '');
  }
  function toggleAllReviews(key){
    rememberDetails('all-' + key, !openDetails.has('all-' + key));
    renderRoutes(); renderDriverChoice(); renderNearbyDrivers();
  }
  function reviewPosted(kind){
    const th = document.getElementById('rr-thanks');
    if (kind === 'route' && th) th.hidden = false;
  }

  function reviewFormHtml(kind, id){
    return `
      <div class="review-form" data-rating="0" onclick="event.stopPropagation()">
        <span class="mini-stars" data-kind="${kind}" data-id="${id}">
          ${[1,2,3,4,5].map(n => `<span data-v="${n}" onclick="setMiniStar(this,${n})">★</span>`).join('')}
        </span>
        <input type="text" id="review-text-${kind}-${id}" placeholder="Write a quick review">
        <button type="button" onclick="submitReview('${kind}','${id}')">Post</button>
      </div>`;
  }

  function setMiniStar(el, n){
    const wrap = el.parentElement;
    wrap.parentElement.dataset.rating = n;
    wrap.querySelectorAll('span').forEach(s => s.classList.toggle('on', Number(s.dataset.v) <= n));
  }

  function submitReview(kind, id){
    const form = document.querySelector(`.mini-stars[data-kind="${kind}"][data-id="${id}"]`).parentElement;
    const rating = Number(form.dataset.rating || 0);
    const textEl = document.getElementById(`review-text-${kind}-${id}`);
    const text = textEl.value.trim();
    if (!text || !rating) return;
    const data = { reviewer:'Anonymous rider', quote:text, rating, ts:Date.now() };
    const state = kind === 'route' ? routeState[id] : driverState[id];

    reviewPosted(kind);
    if (backendData){
      textEl.value = '';
      form.dataset.rating = '0';
      window.backend.addReview(kind, id, data).catch(e => {
        console.warn('Review not saved', e);
        const el = document.getElementById(`review-text-${kind}-${id}`);
        if (el && !el.value){ el.value = text; el.placeholder = 'Not posted — check your connection and try again'; }
      });
      return;
    }

    if (!db){
      state.reviews = [Object.assign({ when:'just now' }, data)].concat(state.reviews).slice(0, 20);
      textEl.value = '';
      form.dataset.rating = '0';
      renderRoutes(); renderDriverChoice(); renderNearbyDrivers();
      return;
    }
    const path = kind === 'route' ? `routes/${id}/reviews` : `drivers/${id}/reviews`;
    db.collection(path).add(data).catch(() => {});
    textEl.value = '';
    form.dataset.rating = '0';
  }

  // ---- Firebase data (js/backend.js), once signed in ----
  let backendData = false;
  const routeWatchers = {};

  function dataLive(){ return !!db || backendData; }

  function connectBackendData(){
    if (backendData) return;
    backendData = true;
    Object.keys(routeState).forEach(watchRouteData);
    Object.keys(driverState).forEach(id => {
      window.backend.watchDriver(id, reviews => {
        driverState[id].reviews = reviews;
        renderDriverChoice(); renderNearbyDrivers();
      });
    });
    renderRoutes(); renderDriverChoice(); renderNearbyDrivers();
  }

  function watchRouteData(id){
    if (!backendData || routeWatchers[id]) return;
    routeState[id] = routeState[id] || { tags:[], reviews:[] };
    routeWatchers[id] = window.backend.watchRoute(id,
      tags => { routeState[id].tags = tags; renderRoutes(); },
      reviews => { routeState[id].reviews = reviews; renderRoutes(); });
  }

  function initDb(){
    // `claude.use('db')` only exists on claude.ai. Outside it (browser, Android app) the page
    // runs on the built-in sample data above. Step 7 replaces this with Firebase.
    if (typeof claude === 'undefined' || !claude || typeof claude.use !== 'function') return;
    claude.use('db').then(handle => {
      db = handle;
      if (!db) return;
      Object.keys(routeState).forEach(id => {
        db.doc(`routes/${id}`).onSnapshot(snap => {
          const data = snap.data();
          if (data && Array.isArray(data.tags)) routeState[id].tags = data.tags;
          renderRoutes();
        });
        db.collection(`routes/${id}/reviews`).orderBy('ts','desc').limit(5).onSnapshot(snap => {
          routeState[id].reviews = snap.docs.map(d => d.data());
          renderRoutes();
        });
      });
      Object.keys(driverState).forEach(id => {
        db.collection(`drivers/${id}/reviews`).orderBy('ts','desc').limit(5).onSnapshot(snap => {
          driverState[id].reviews = snap.docs.map(d => d.data());
          renderDriverChoice();
          renderNearbyDrivers();
        });
      });
    }).catch(() => {});
  }

  function renderRoutes(){
    const hour = Number(document.getElementById('time').value);
    const isNight = hour >= 20 || hour < 6;
    const pick = routePick();              // js/picks.js

    document.getElementById('route-list').innerHTML = routes.map(r => {
      const recommended = !!pick && pick.id === r.id;
      const checked = r.id === selectedRoute;
      const state = routeState[r.id] || (routeState[r.id] = { tags:[], reviews:[] });
      const aiChip = r.aiType === 'fastest' ? '<span class="ai-chip">Fastest</span>'
        : r.aiType === 'safer' ? '<span class="ai-chip">Safer pick</span>'
        : r.aiType === 'fastest-live' ? '<span class="ai-chip">Fastest · est.</span>'
        : r.aiType === 'alt-live' ? '<span class="ai-chip">Alternate</span>'
        : r.aiType === 'saved' ? (r.saved && r.saved.status === 'demo' ? '<span class="ai-chip saved demo-route">Demo saved route</span>' : '<span class="ai-chip saved">My saved route</span>')
        : '<span class="ai-chip">Rider favourite</span>';
      const fare = fareFor(selectedVehicle, tripKm(r));
      const short = s => String(s).split(' — ')[0];
      const safety = r.light == null
        ? `<div class="safety-row"><span class="pill no-reports">No safety reports yet</span></div>`
        : `<div class="safety-row">
            <span class="pill ${r.light >= 55 ? 'good' : 'warn'}" title="${escapeHtml(r.lightLbl)}"><svg class="icon" viewBox="0 0 24 24"><use href="#i-light"/></svg>Lighting · ${escapeHtml(short(r.lightLbl))}</span>
            <span class="pill ${r.foot >= 55 ? 'good' : 'warn'}" title="${escapeHtml(r.footLbl)}"><svg class="icon" viewBox="0 0 24 24"><use href="#i-users"/></svg>People · ${escapeHtml(short(r.footLbl))}</span>
          </div>`;
      const details = [r.lightLbl, r.footLbl].filter(s => s && s.includes(' — ')).map(escapeHtml).join(' · ');

      // tags riders already added (most-reported first); adding tags happens during the ride
      const counts = state.tagCounts || {};
      const tagsSorted = state.tags.slice().sort((a, b) => (counts[b] || 0) - (counts[a] || 0));
      const tagRow = tagsSorted.slice(0, 4).map(t =>
          `<span class="tag applied${PICK_TAGS_BAD[t] ? ' bad' : ''}">${escapeHtml(t)}${counts[t] ? ` <b>${counts[t]}</b>` : ''}</span>`).join('')
        + (tagsSorted.length > 4 ? `<span class="tag more">+${tagsSorted.length - 4}</span>` : '');
      const count = state.reviews ? state.reviews.length : 0;
      // compact card: the selected route shows everything; the others show the essentials and a "Details" button
      const full = checked || expandedRoutes.has(r.id);
      const brief = r.saved
        ? (r.saved.status === 'demo' ? 'Demo route, not personally recorded' : '') + (r.saved.verdict ? (r.saved.status === 'demo' ? ' · ' : '') + r.saved.verdict : '')
        : r.light == null ? 'No safety reports yet' : 'Lighting · ' + short(r.lightLbl) + ' · People · ' + short(r.footLbl);
      const badBrief = r.saved ? !r.saved.suitable : (r.light != null && (r.light < 55 || r.foot < 55));

      return `
      <div class="route-card${full ? '' : ' compact'}" role="radio" tabindex="0" aria-checked="${checked}" data-id="${r.id}"
           onclick="selectRoute('${r.id}')" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();selectRoute('${r.id}')}">
        <div class="rc-top">
          <span class="radio-dot"></span>
          <span class="route-name">${escapeHtml(r.name)}</span>
          <span class="rc-fare mono" title="Fare locked to this route"><svg class="icon" viewBox="0 0 24 24"><use href="#i-lock"/></svg>₹${fare}</span>
        </div>
        <div class="rc-meta mono">${r.eta} min · ${r.dist} km</div>
        <div class="badge-row">
          ${aiChip}
          ${recommended ? '<span class="rec-badge smart">Smart pick</span>' : ''}
          ${r.demo ? '<span class="ai-chip demo">Demo reports</span>' : ''}
        </div>
        ${full ? `
        ${recommended ? whyHtml(pick) : ''}
        ${r.saved && window.routeMemory ? window.routeMemory.savedCardHtml(r) : ''}
        ${safety}
        ${tagRow ? `<div class="tag-row card-tags">${tagRow}</div>` : ''}` : `
        <p class="rc-brief${badBrief ? ' warn' : ''}">${escapeHtml(brief)}</p>`}
        ${checked ? '' : `<button type="button" class="rc-expand" aria-expanded="${full}" onclick="event.stopPropagation();toggleRouteDetails('${r.id}')">${full ? 'Fewer details' : 'Details'}</button>`}
        ${full ? `
        <details class="rc-more" ${openDetails.has('route-' + r.id) ? 'open' : ''} onclick="event.stopPropagation()" ontoggle="rememberDetails('route-${r.id}', this.open)">
          <summary>Rider reviews${count ? ' (' + count + ')' : ''}${dataLive() ? ' · live' : ''}<svg class="icon" viewBox="0 0 24 24"><use href="#i-chev"/></svg></summary>
          ${details ? `<p class="rc-detail">${details}</p>` : ''}
          <div class="review-block">
            ${reviewListHtml(state.reviews, 'route-' + r.id)}
          </div>
        </details>` : ''}
      </div>`;
    }).join('');

    document.getElementById('night-note').classList.toggle('show', isNight);
    document.getElementById('return-switch').classList.toggle('ring', isNight);
  }

  // which "Tags & reviews" sections are open, so a re-render keeps them open
  const openDetails = new Set();
  // routes (not selected) whose full details were opened with "Details"
  const expandedRoutes = new Set();
  function toggleRouteDetails(id){
    if (expandedRoutes.has(id)) expandedRoutes.delete(id); else expandedRoutes.add(id);
    renderRoutes();
  }
  function rememberDetails(key, open){ if (open) openDetails.add(key); else openDetails.delete(key); }

  function selectRoute(id){
    selectedRoute = id;
    expandedRoutes.delete(id);
    updateLiveTrip();
    renderRoutes();
    // the selected card grows to show its details: keep its top in view inside the panel
    const card = document.querySelector('#route-list .route-card[data-id="' + id + '"]');
    if (card && card.scrollIntoView && WIZARD_STEPS[currentStep] === 'compare') card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    renderVehicles();
    document.dispatchEvent(new CustomEvent('routeselect', { detail: id }));
  }

  function addTag(routeId, tag){
    tag = tag.trim();
    const state = routeState[routeId];
    if (!state || !tag || state.tags.includes(tag)) return;
    const updated = state.tags.concat([tag]);
    if (String(routeId).startsWith('saved-')){ state.tags = updated; renderRoutes(); return; }   // private: stays on this phone

    if (backendData){
      window.backend.addTag(routeId, tag).catch(e => console.warn('Tag not saved', e));
      return;
    }

    if (!db){
      state.tags = updated;
      renderRoutes();
      return;
    }
    db.doc(`routes/${routeId}`).update({ tags: updated }).catch(() => {});
  }

  function addCustomTag(routeId){
    const input = document.getElementById('custom-' + routeId);
    const val = input.value.trim();
    if (!val) return;
    addTag(routeId, val);
    input.value = '';
  }

  function driverReviewsHtml(id, state){
    const n = state.reviews ? state.reviews.length : 0;
    return `
        <details class="rc-more" ${openDetails.has('driver-' + id) ? 'open' : ''} ontoggle="rememberDetails('driver-${id}', this.open)">
          <summary>Reviews${n ? ' (' + n + ')' : ''}${dataLive() ? ' · live' : ''}<svg class="icon" viewBox="0 0 24 24"><use href="#i-chev"/></svg></summary>
          <div class="review-block">
            ${reviewListHtml(state.reviews, 'driver-' + id)}
            ${reviewFormHtml('driver', id)}
          </div>
        </details>`;
  }

  function smartDriverHtml(d, pick){
    return pick && pick.id === d.id
      ? '<div class="badge-row d-smart"><span class="rec-badge smart">Smart pick</span></div>' + whyHtml(pick) : '';
  }

  function renderDriverChoice(){
    const pick = driverPick();             // js/picks.js
    document.getElementById('driver-choice').innerHTML = activeDrivers().map((d, i) => {
      const state = driverState[d.id] || { reviews:[] };
      if (isReported(d) || isSuspended(d)) return `
      <div class="dc-card quiet" id="dc-${i}">
        <div class="dc-top">
          <div class="d-avatar">${d.init}</div>
          <div class="dc-info">
            <div class="dc-name">${d.name}</div>
            <div class="d-tag">${escapeHtml(vehicleName())} · ★ ${d.rating}</div>
          </div>
          <button class="dc-btn" id="dc-btn-${i}" disabled>${isReported(d) ? 'Reported' : 'Unavailable'}</button>
        </div>
        <div class="d-note">${isReported(d) ? 'You reported this captain · not offered to you' : 'Temporarily unavailable after a review'}</div>
      </div>`;
      return `
      <div class="dc-card" id="dc-${i}">
        <div class="dc-top">
          <div class="d-avatar">${d.init}</div>
          <div class="dc-info">
            <div class="dc-name">${d.name}${d.woman ? '<span class="woman-tag" title="Woman driver"><svg class="icon" viewBox="0 0 24 24"><use href="#i-woman"/></svg></span>' : ''}<span class="v-badge" title="Photo and plate verified"><svg class="icon" viewBox="0 0 24 24"><use href="#i-verified"/></svg></span></div>
            <div class="d-tag">${escapeHtml(vehicleName())} · <span style="color:${ratingColor(d.rating)};font-weight:700">★ ${d.rating}</span>${ratingCountHtml(d)} · ${d.rides} rides</div>
          </div>
          <button class="dc-btn" id="dc-btn-${i}" onclick="chooseDriver(${i})">Choose</button>
        </div>
        ${discountHtml(d)}
        ${smartDriverHtml(d, pick)}
        ${driverReviewsHtml(d.id, state)}
      </div>`;
    }).join('');
  }

  // Drivers with complaints or no verification aren't a normal choice: Smart pick leaves them
  // out, and they sit behind a quiet "not suggested" line (tap to see them and why).
  function notSuggested(d){ return !!d.flag || d.verified === false || isReported(d) || isSuspended(d); }

  function nearbyCardHtml(d, pick){
    const state = driverState[d.id] || { reviews:[] };
    const quiet = notSuggested(d);
    return `
      <div class="driver ${d.verified ? 'verified' : ''}${quiet ? ' quiet' : ''}" id="nearby-${d.id}">
        <div class="dc-top">
          <div class="d-avatar">${d.init}</div>
          <div class="dc-info">
            <div class="dc-name">${d.name}${d.woman ? '<span class="woman-tag" title="Woman driver"><svg class="icon" viewBox="0 0 24 24"><use href="#i-woman"/></svg></span>' : ''}${d.verified ? `<span class="v-badge" title="Photo and plate verified"><svg class="icon" viewBox="0 0 24 24"><use href="#i-verified"/></svg></span>` : ''}</div>
            <div class="d-tag">${escapeHtml(vehicleName())} · <span style="color:${ratingColor(d.rating)};font-weight:700">★ ${d.rating}</span>${ratingCountHtml(d)} · ${d.rides} rides</div>
          </div>
          <button type="button" class="dc-btn" id="nearby-btn-${d.id}" onclick="chooseNearbyDriver('${d.id}')"${isSuspended(d) ? ' disabled' : ''}>${isSuspended(d) ? 'Unavailable' : 'Choose'}</button>
        </div>
        ${quiet ? `<div class="d-note">${escapeHtml([isReported(d) ? 'You reported this captain' : '', isSuspended(d) ? 'Temporarily unavailable after a review' : '', d.verified === false ? 'Not verified' : '', d.flag || ''].filter(Boolean).join(' · '))}</div>` : ''}
        ${isSuspended(d) ? '' : discountHtml(d)}
        ${quiet ? '' : smartDriverHtml(d, pick)}
        ${driverReviewsHtml(d.id, state)}
      </div>`;
  }

  function renderNearbyDrivers(){
    const pick = driverPick();
    const list = activeNearby();
    const shown = list.filter(d => !notSuggested(d));
    const quiet = list.filter(notSuggested);
    document.getElementById('driver-list').innerHTML = shown.map(d => nearbyCardHtml(d, pick)).join('')
      + (quiet.length ? `
      <details class="not-suggested" ${openDetails.has('not-suggested') ? 'open' : ''} ontoggle="rememberDetails('not-suggested', this.open)">
        <summary>${quiet.length} more ${quiet.length === 1 ? 'driver' : 'drivers'} nearby · not suggested<svg class="icon" viewBox="0 0 24 24"><use href="#i-chev"/></svg></summary>
        <p class="ns-why">Smart pick leaves ${quiet.length === 1 ? 'this driver' : 'these drivers'} out because of recent rider complaints, missing verification, or because you reported them.</p>
        ${quiet.map(d => nearbyCardHtml(d, pick)).join('')}
      </details>` : '');
  }

  let countdownLeft = 45;
  let countdownTimer = null;
  let driverChosen = false;

  function tickCountdown(){
    countdownLeft--;
    const m = String(Math.floor(countdownLeft / 60)).padStart(2,'0');
    const s = String(countdownLeft % 60).padStart(2,'0');
    document.getElementById('countdown-clock').textContent = m + ':' + s;
    if (countdownLeft <= 0){
      clearInterval(countdownTimer);
      countdownTimer = null;
      if (!driverChosen){
        // auto-assign the smart pick (js/picks.js); the first offer if there's no pick
        const pick = driverPick();
        if (pick && pick.slot < 0) chooseNearbyDriver(pick.id, true);
        else chooseDriver(pick ? pick.slot : 0, true);
      }
    }
  }

  // Clear the driver choice and restart the 45-second offer (it runs again on the Drivers step).
  function resetDriverChoice(){
    driverChosen = false;
    chosenDriver = null;
    resetArrival();
    countdownLeft = 45;
    clearInterval(countdownTimer);
    countdownTimer = null;
    document.getElementById('countdown-clock').textContent = '00:45';
    document.getElementById('next-drivers').disabled = true;
    renderDriverChoice();
    renderNearbyDrivers();
    if (WIZARD_STEPS[currentStep] === 'drivers') countdownTimer = setInterval(tickCountdown, 1000);
  }

  let chosenDriver = null;   // the driver object picked on the Drivers step

  function chooseDriver(i, auto){
    if (driverChosen) return;
    if (isSuspended(activeDrivers()[i])) return;   // suspended after a review: never assigned
    driverChosen = true;
    chosenDriver = activeDrivers()[i] || null;
    clearInterval(countdownTimer);
    countdownTimer = null;
    document.getElementById('countdown-clock').textContent = auto ? 'Auto-assigned' : 'Confirmed';
    activeDrivers().forEach((d, idx) => {
      const card = document.getElementById('dc-' + idx);
      const btn = document.getElementById('dc-btn-' + idx);
      if (idx === i){
        card.classList.add('chosen');
        btn.textContent = auto ? 'Auto-assigned ✓' : 'Selected ✓';
      } else {
        btn.disabled = true;
        btn.textContent = 'Not selected';
      }
    });
    activeNearby().forEach(d => {
      const btn = document.getElementById('nearby-btn-' + d.id);
      if (btn){ btn.disabled = true; btn.textContent = 'Not selected'; }
    });
    document.getElementById('next-drivers').disabled = false;
  }

  function chooseNearbyDriver(id, auto){
    if (driverChosen) return;
    if (isSuspended(activeNearby().find(d => d.id === id))) return;
    driverChosen = true;
    chosenDriver = activeNearby().find(d => d.id === id) || null;
    clearInterval(countdownTimer);
    countdownTimer = null;
    document.getElementById('countdown-clock').textContent = auto ? 'Auto-assigned' : 'Confirmed';

    activeDrivers().forEach((d, idx) => {
      document.getElementById('dc-btn-' + idx).disabled = true;
      document.getElementById('dc-btn-' + idx).textContent = 'Not selected';
    });
    activeNearby().forEach(d => {
      const card = document.getElementById('nearby-' + d.id);
      const btn = document.getElementById('nearby-btn-' + d.id);
      if (d.id === id){
        card.classList.add('chosen');
        btn.textContent = auto ? 'Auto-assigned ✓' : 'Selected ✓';
        btn.disabled = true;
      } else {
        btn.disabled = true;
        btn.textContent = 'Not selected';
      }
    });
    document.getElementById('next-drivers').disabled = false;
  }

  function setSosMode(mode){
    sosMode = mode;
    document.getElementById('mode-text').classList.toggle('active', mode === 'text');
    document.getElementById('mode-video').classList.toggle('active', mode === 'video');
    if (!sosBtn.classList.contains('armed')){
      document.getElementById('sos-label').textContent = mode === 'text' ? 'Try silent text alert (demo)' : 'Try silent video note (demo)';
    }
  }

  function simulateArrival(){
    const btn = document.getElementById('sim-btn');
    btn.disabled = true;
    btn.textContent = 'Verifying…';

    setTimeout(() => {
      document.getElementById('check-face').classList.add('ok');
      document.getElementById('face-status').textContent = 'Matched 98%';
    }, 500);

    setTimeout(() => {
      document.getElementById('check-otp').classList.add('ok');
      document.getElementById('otp-boxes').innerHTML = '<span>4</span><span>8</span><span>2</span><span>1</span>';
    }, 1100);

    setTimeout(() => {
      document.getElementById('check-plate').classList.add('ok');
      document.getElementById('plate-status').textContent = 'Matched';
    }, 1700);

    setTimeout(() => {
      btn.textContent = 'Verified';
      document.getElementById('ride-status').classList.add('show');
      document.getElementById('next-pickup').disabled = false;
    }, 2200);
  }

  // ---- captain arriving (demo: the countdown runs fast, ~15 seconds in all) ----
  const ARRIVE_DEMO_MS = 15000;
  const arrival = { timer:null, start:0, done:false, etaMin:3 };

  function captainForRide(){ return chosenDriver || activeDrivers()[0]; }

  function fillArriveCard(){
    const d = captainForRide();
    if (!d) return;
    document.getElementById('arrive-init').textContent = d.init;
    document.getElementById('arrive-name').innerHTML = escapeHtml(d.name)
      + (d.woman ? '<span class="woman-tag" title="Woman driver"><svg class="icon" viewBox="0 0 24 24"><use href="#i-woman"/></svg></span>' : '')
      + (d.verified !== false ? '<span class="v-badge" title="Photo and plate verified"><svg class="icon" viewBox="0 0 24 24"><use href="#i-verified"/></svg></span>' : '');
    const q = quoteFor(d);
    document.getElementById('arrive-meta').innerHTML = `${escapeHtml(vehicleName())} · <span style="color:${ratingColor(d.rating)};font-weight:700">★ ${d.rating}</span>${ratingCountHtml(d)} · ${d.rides} rides`
      + (q.eligible ? `<div class="arrive-fare">You pay <b class="mono">₹${q.payable}</b> · Riders Stop discount ₹${q.discount} · normal fare ₹${q.normal}</div>` : '');
    document.getElementById('arrive-plate').textContent = d.plate || 'KA 05 AB 4521';
    document.getElementById('plate-status').textContent = d.plate || 'KA 05 AB 4521';
  }

  function startArrival(){
    fillArriveCard();
    if (arrival.done || arrival.timer) return;
    const v = VEHICLES.find(x => x.id === selectedVehicle) || VEHICLES[0];
    arrival.etaMin = v.eta + (womenOnly ? WOMEN_EXTRA_WAIT : 0);
    arrival.start = Date.now();
    arrival.timer = setInterval(tickArrival, 250);
    tickArrival();
  }

  function tickArrival(){
    const p = Math.min(1, (Date.now() - arrival.start) / ARRIVE_DEMO_MS);
    if (p >= 1){ finishArrival(); return; }
    const left = Math.max(1, Math.ceil((1 - p) * arrival.etaMin));
    document.getElementById('arrive-eta').textContent = left + ' min';
    document.getElementById('arrive-status').textContent = left <= 1 ? 'Almost there · arriving in 1 min' : 'Arriving in ' + left + ' min';
    document.getElementById('arrive-progress').style.width = Math.round(p * 100) + '%';
    document.dispatchEvent(new CustomEvent('captainprogress', { detail: p }));
  }

  function finishArrival(){
    clearInterval(arrival.timer);
    arrival.timer = null;
    arrival.done = true;
    document.getElementById('arrive-title').textContent = 'Captain has arrived';
    document.getElementById('arrive-eta').textContent = 'Here';
    document.getElementById('arrive-pill').classList.add('here');
    document.getElementById('arrive-status').textContent = 'Meet at your pickup point. Check the plate before you get in.';
    document.getElementById('arrive-progress').style.width = '100%';
    document.getElementById('skip-wait').hidden = true;
    document.getElementById('next-arriving').disabled = false;
    document.dispatchEvent(new CustomEvent('captainprogress', { detail: 1 }));
  }

  function resetArrival(){
    clearInterval(arrival.timer);
    arrival.timer = null;
    arrival.done = false;
    document.getElementById('arrive-title').textContent = 'Captain arriving';
    document.getElementById('arrive-eta').textContent = '…';
    document.getElementById('arrive-pill').classList.remove('here');
    document.getElementById('arrive-status').textContent = 'On the way to your pickup';
    document.getElementById('arrive-progress').style.width = '0%';
    document.getElementById('skip-wait').hidden = false;
    document.getElementById('next-arriving').disabled = true;
    document.dispatchEvent(new CustomEvent('captainprogress', { detail: -1 }));   // remove the map marker
  }

  // ---- ride in progress ----
  function startRide(){
    rideStarted = true;
    rideAt = 'step-a';
    rideReachedIdx = 0;
    stopAutoEnd();
    renderStepper();
    goNext();
    showRideStarted();
    document.dispatchEvent(new CustomEvent('ridecheckpoint', { detail: { id:'step-a', at:0, index:0 } }));
  }

  function renderRide(){
    const r = routes.find(x => x.id === selectedRoute) || routes[0];
    const d = captainForRide();
    document.getElementById('ride-info').innerHTML = `
      <div class="ri-main"><strong>Drop in ${r ? r.eta : '–'} min</strong> · ${escapeHtml(shortPlace('to', 'Drop-off'))}</div>
      <div class="ri-sub">${d ? escapeHtml(d.name) + ' · <span class="mono">' + escapeHtml(d.plate || '') + '</span> · ' : ''}${r ? escapeHtml(r.name) : ''}</div>
      <div class="ri-pos"><span class="live-dot"></span><span id="ride-pos"></span></div>`;
    renderStepper();
    renderRidePosition();
    renderRoadTags();
  }

  // "How's this road?": tags the rider adds while riding go onto the chosen route
  const rideTags = new Set();
  function renderRoadTags(){
    const extra = [...rideTags].filter(t => !TAG_SUGGESTIONS.includes(t));
    document.getElementById('road-tag-row').innerHTML = TAG_SUGGESTIONS.concat(extra).map(t => rideTags.has(t)
      ? `<button type="button" class="tag applied" disabled>✓ ${escapeHtml(t)}</button>`
      : `<button type="button" class="tag" onclick="addRoadTag('${t.replace(/'/g, "\\'")}')">+ ${escapeHtml(t)}</button>`).join('');
  }
  function addRoadTag(tag){
    tag = String(tag || '').trim().slice(0, 40);
    if (!tag || rideTags.has(tag)) return;
    rideTags.add(tag);
    const st = routeState[selectedRoute] || (routeState[selectedRoute] = { tags:[], reviews:[] });
    st.tagCounts = st.tagCounts || {};
    st.tagCounts[tag] = (st.tagCounts[tag] || 0) + 1;
    addTag(selectedRoute, tag);
    renderRoadTags();
    renderRoutes();
  }
  function addRoadTagCustom(){
    const input = document.getElementById('road-tag-input');
    addRoadTag(input.value);
    input.value = '';
  }

  // ---- safety toolkit sheet ----
  function openSafety(){
    document.getElementById('safety-sheet').hidden = false;
    document.getElementById('safety-scrim').hidden = false;
    document.dispatchEvent(new CustomEvent('safetyopen'));
  }
  function closeSafety(){
    document.getElementById('safety-sheet').hidden = true;
    document.getElementById('safety-scrim').hidden = true;
  }
  function safetyOpen(){ return !document.getElementById('safety-sheet').hidden; }

  // ---- rate: review the route you took ----
  function renderRouteReview(){
    const box = document.getElementById('route-review');
    const r = routes.find(x => x.id === selectedRoute) || routes[0];
    if (!r){ box.innerHTML = ''; return; }
    if (r.saved){
      box.innerHTML = '<div class="lbl-row"><span>Your saved route</span></div><div class="rr-name">' + escapeHtml(r.name)
        + '</div><p class="rm-small">Reviews of your own saved routes aren’t posted. To warn others, share the route with its notes, or mark it “Not passable now” in My saved routes.</p>';
      return;
    }
    box.innerHTML = `
      <div class="lbl-row"><span>Review the route</span></div>
      <div class="rr-name">${escapeHtml(r.name)}</div>
      ${reviewFormHtml('route', r.id)}
      <div class="rr-thanks" id="rr-thanks" hidden>Thanks! Riders will see this on the route.</div>`;
  }

  let rideStarted = false;
  const checkpointDone = { 'step-b': false, 'step-c': false };

  function renderStepper(){
    const legs = [
      { id:'step-a', label:'Pickup', sub:escapeHtml(shortPlace('from', 'Pickup')), fareAmt:null, checkin:false },
      { id:'step-b', label:'Check B', sub:'Check-in', fareAmt:54, checkin:true },
      { id:'step-c', label:'Check C', sub:'Check-in', fareAmt:46, checkin:true },
      { id:'step-d', label:'Drop', sub:escapeHtml(shortPlace('to', 'Drop-off')), fareAmt:42, checkin:false },
    ];
    // Amount owed if the ride ends at this checkpoint (captain stops, breakdown): cumulative share of the fare.
    // Same split as the checkpoint positions: B at 38% of the way, C at 70%, D the full fare.
    {
      const total = fareFor(selectedVehicle, tripKm());
      legs[1].fareAmt = Math.round(total * 0.38);
      legs[2].fareAmt = Math.round(total * 0.70);
      legs[3].fareAmt = total;
    }

    const hereIdx = Math.max(0, legs.findIndex(l => l.id === rideAt));
    const notifyOn = document.getElementById('checkin-toggle') ? document.getElementById('checkin-toggle').checked : true;
    const told = (notifyOn && profile.contacts.length) ? 'Demo – no alert to ' + contactNames(2) : '';
    const ifEnds = amt => `<div class="fare"><span class="fare-lbl">If the ride ends here</span>₹${amt}</div>`;
    document.getElementById('stepper').innerHTML = legs.map((l, i) => {
      let stateClass = 'pending';
      let subHtml = l.sub;
      let fareHtml = '';

      if (l.id === 'step-a'){
        stateClass = rideStarted ? 'done' : 'pending';
        subHtml = rideStarted ? 'Verified ✓' : l.sub;
        fareHtml = `<div class="fare"><span class="fare-lbl">Ends here</span>₹0</div>`;
      } else if (l.checkin){
        const done = checkpointDone[l.id];
        if (done){
          stateClass = 'done';
          subHtml = 'Checked in ✓' + (told ? `<div class="step-notify">${escapeHtml(told)}</div>` : '');
          fareHtml = `<div class="fare covered"><span class="fare-lbl">Covered ✓ up to</span>₹${l.fareAmt}</div>`;
        } else if (rideStarted){
          stateClass = 'pending';
          subHtml = `<button type="button" class="step-checkin-btn" onclick="event.stopPropagation(); checkInLeg('${l.id}')">Check in</button>`;
          fareHtml = ifEnds(l.fareAmt);
        } else {
          stateClass = 'pending';
          subHtml = 'Upcoming';
          fareHtml = ifEnds(l.fareAmt);
        }
      } else {
        fareHtml = `<div class="fare"><span class="fare-lbl">Full fare</span>₹${l.fareAmt}</div>`;
      }

      // during the ride, tap a checkpoint to move the car pointer there (here and on the map)
      const tap = rideStarted
        ? ` role="button" tabindex="0" aria-label="Go to checkpoint ${String.fromCharCode(65+i)}" onclick="goToCheckpoint('${l.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();goToCheckpoint('${l.id}')}"`
        : '';
      return `
      <div class="step-node ${stateClass}${rideStarted ? ' tappable' : ''}${rideStarted && i === hereIdx ? ' here' : ''}" id="${l.id}"${tap}>
        <div class="step-dot">${String.fromCharCode(65+i)}</div>
        <div class="label">${l.label}</div>
        <div class="sub">${subHtml}</div>
        ${fareHtml}
      </div>`;
    }).join('');
    placeRidePointer(hereIdx, legs.length);
  }

  // ---- where the ride is: the car pointer over the checkpoints ----
  // position along the route, matching the fare split: A start, B 38%, C 70%, D drop
  const CHECKPOINTS = [
    { id:'step-a', at:0,    name:'Pickup' },
    { id:'step-b', at:0.38, name:'Check B' },
    { id:'step-c', at:0.70, name:'Check C' },
    { id:'step-d', at:1,    name:'Drop' },
  ];
  let rideAt = 'step-a';

  function placeRidePointer(idx, n){
    const p = document.getElementById('ride-pointer');
    if (!p) return;
    p.hidden = !rideStarted;
    p.style.left = ((idx + 0.5) * 100 / n) + '%';
  }

  function goToCheckpoint(id){
    if (!rideStarted) return;
    const cp = CHECKPOINTS.find(c => c.id === id);
    if (!cp) return;
    const idx = CHECKPOINTS.indexOf(cp);
    rideAt = id;
    rideReachedIdx = Math.max(rideReachedIdx, idx);
    renderStepper();
    renderRidePosition();
    document.dispatchEvent(new CustomEvent('ridecheckpoint', { detail: { id, at: cp.at, index: idx } }));
    // reaching the drop ends the ride by itself; moving back (demo taps) stops that
    if (id === 'step-d') startAutoEnd(); else stopAutoEnd();
  }

  function renderRidePosition(){
    const el = document.getElementById('ride-pos');
    if (!el) return;
    const cp = CHECKPOINTS.find(c => c.id === rideAt) || CHECKPOINTS[0];
    el.textContent = rideAt === 'step-a' ? 'At pickup · ride started'
      : rideAt === 'step-d' ? 'Reached your drop · the ride ends by itself'
      : 'At ' + cp.name + (checkpointDone[rideAt] ? ' · checked in' : ' · tap Check in');
  }

  function checkInLeg(id){
    checkpointDone[id] = true;
    goToCheckpoint(id);
  }

  // a clear "Ride started" moment when the ride begins
  let rideBannerTimer = null;
  function showRideStarted(){
    const b = document.getElementById('ride-banner');
    if (!b) return;
    const r = routes.find(x => x.id === selectedRoute) || routes[0];
    document.getElementById('ride-banner-sub').textContent =
      'Captain verified · drop in ' + (r ? r.eta : '–') + ' min · ' + shortPlace('to', 'Drop-off');
    b.hidden = false;
    b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
    clearTimeout(rideBannerTimer);
    rideBannerTimer = setTimeout(() => { b.classList.remove('show'); b.hidden = true; }, 3200);
  }

  function submitRating(){
    const comment = document.getElementById('rate-text').value.trim();
    if (backendData && ratingValue){
      window.backend.addRide({
        rating: ratingValue, comment: comment.slice(0, 1000),
        route: selectedRoute, vehicle: selectedVehicle,
        from: document.getElementById('from').value.trim().slice(0, 200),
        to: document.getElementById('to').value.trim().slice(0, 200),
        fare: fareFor(selectedVehicle, tripKm()),
        womenDriver: womenOnly,
      }).catch(e => console.warn('Rating not saved', e));
    } else if (db && ratingValue){
      db.collection('rides').add({ rating: ratingValue, comment, ts: Date.now() }).catch(() => {});
    }
    // one rating per finished ride, checked by the rules (js/fairness.js)
    const res = fairRate(comment);
    const thanks = document.getElementById('rate-thanks');
    thanks.textContent = !res || (res.ok && res.rating.moderation !== 'flagged') ? 'Thanks! This helps the next rider.'
      : res.ok ? 'Thanks! Your rating is saved and will be checked before it counts.'
      : res.error === 'rating-locked' ? 'This ride’s rating can’t be changed any more.' : 'Your rating couldn’t be saved.';
    document.getElementById('rate-change').hidden = !(res && res.ok && FX.canChangeRating(fair(), currentRideId, Date.now(), FD.cfg));
    document.getElementById('rate-submit').style.display = 'none';
    thanks.style.display = 'inline';
    document.getElementById('restart-btn').style.display = '';
  }

  function restartDemo(){
    resetRideState();
    showStep(0);
  }

  // ---- cancel ride (while the captain is coming, until the ride starts) ----
  // fault:'captain' → never a fee. Otherwise ₹CANCEL_FEE once the captain has arrived (they came to you).
  const CANCEL_FEE = 20;
  const CANCEL_REASONS = [
    { id:'long',     label:'Captain is taking too long' },
    { id:'notmoving',label:'Captain isn’t moving towards me', fault:'captain' },
    { id:'asked',    label:'Captain asked me to cancel', fault:'captain' },
    { id:'money',    label:'Captain asked for extra money or cash only', fault:'captain' },
    { id:'unsafe',   label:'I don’t feel safe with this captain', fault:'captain' },
    { id:'pickup',   label:'Wrong pickup location' },
    { id:'plans',    label:'Changed my plans / booked by mistake' },
    { id:'other_ride', label:'Found another ride' },
    { id:'other',    label:'Other' },
  ];
  let cancelReason = null;
  let lastCancel = null;   // { reason, fee, driver }

  function cancelFee(reasonId){
    const r = CANCEL_REASONS.find(x => x.id === reasonId);
    if (!r || r.fault === 'captain') return 0;
    return arrival.done ? CANCEL_FEE : 0;
  }
  // ---- ending a ride early (after it has started) ----
  // Who pays what depends on why: the rider's own choice → full fare (the captain was ready to go on);
  // the captain's fault or a safety problem → only up to the last checkpoint reached.
  const EARLY_REASONS = [
    { id:'e_plans',     label:'I changed my plans / wanted to get out here', fault:'rider' },
    { id:'e_traffic',   label:'Stuck in traffic, so I walked the rest', fault:'rider' },
    { id:'e_breakdown', label:'The vehicle broke down', fault:'captain' },
    { id:'e_refused',   label:'The captain refused to go further', fault:'captain' },
    { id:'e_money',     label:'The captain asked for extra money', fault:'captain' },
    { id:'unsafe',      label:'I didn’t feel safe', fault:'safety' },
    { id:'other',       label:'Other', fault:'rider' },
  ];
  let cancelMode = 'cancel';   // 'cancel' (before the ride) | 'early' (during the ride)
  function reasonList(){ return cancelMode === 'early' ? EARLY_REASONS : CANCEL_REASONS; }

  // furthest checkpoint the ride has reached, and what's owed if it ends there
  let rideReachedIdx = 0;
  function checkpointAmount(idx){
    const total = fareFor(selectedVehicle, tripKm());
    return [0, Math.round(total * 0.38), Math.round(total * 0.70), total][idx];
  }
  function earlyCharge(reasonId){
    const r = EARLY_REASONS.find(x => x.id === reasonId);
    const total = fareFor(selectedVehicle, tripKm());
    if (!r || r.fault === 'rider') return { amount: total, full: true };
    return { amount: checkpointAmount(rideReachedIdx), full: false };
  }

  function openCancel(mode){
    cancelMode = mode === 'early' ? 'early' : 'cancel';
    cancelReason = null;
    const early = cancelMode === 'early';
    document.getElementById('cancel-title').textContent = early ? 'Why did the ride end early?' : 'Why are you cancelling?';
    document.getElementById('cancel-sub').textContent = early
      ? 'What you pay depends on why. Pick the reason that fits.'
      : 'Your answer helps us improve captains and routes.';
    document.getElementById('keep-ride-btn').textContent = early ? 'Continue my ride' : 'Keep my ride';
    document.getElementById('confirm-cancel').textContent = early ? 'End ride here' : 'Confirm cancel';
    document.getElementById('reason-list').innerHTML = reasonList().map(r => `
      <label class="reason">
        <input type="radio" name="cancel-reason" value="${r.id}" onchange="pickCancelReason('${r.id}')">
        <span>${r.label}</span>
      </label>`).join('');
    const other = document.getElementById('cancel-other');
    other.value = ''; other.hidden = true;
    document.getElementById('confirm-cancel').disabled = true;
    renderFeeNote();
    document.getElementById('cancel-sheet').hidden = false;
    document.getElementById('cancel-scrim').hidden = false;
  }
  function closeCancel(){
    const s = document.getElementById('cancel-sheet');
    if (!s) return;
    s.hidden = true;
    document.getElementById('cancel-scrim').hidden = true;
  }
  function cancelOpen(){ return !document.getElementById('cancel-sheet').hidden; }
  function pickCancelReason(id){
    cancelReason = id;
    const other = document.getElementById('cancel-other');
    other.hidden = id !== 'other';
    if (id === 'other') other.focus();
    document.getElementById('confirm-cancel').disabled = false;
    renderFeeNote();
  }
  function renderFeeNote(){
    const el = document.getElementById('fee-note');
    if (cancelMode === 'early'){
      const r = EARLY_REASONS.find(x => x.id === cancelReason);
      const total = fareFor(selectedVehicle, tripKm());
      const cp = CHECKPOINTS[rideReachedIdx];
      const upTo = '₹' + checkpointAmount(rideReachedIdx) + (rideReachedIdx ? ' (up to ' + cp.name + ')' : ' (you hadn’t passed a checkpoint yet)');
      if (!r){
        el.className = 'fee-note';
        el.innerHTML = '✦ By your own choice: full fare, ₹' + total + '. If the captain stopped the ride or the vehicle broke down: only ' + escapeHtml(upTo) + '.';
      } else if (r.fault === 'rider'){
        el.className = 'fee-note fee';
        el.innerHTML = '✦ You pay the full fare, ₹' + total + '. The fare was locked and the captain was ready to take you all the way.'
          + (r.id === 'other' ? ' Tell us what happened, and we’ll review it.' : '');
      } else if (r.fault === 'captain'){
        el.className = 'fee-note free';
        el.innerHTML = '✦ You pay only ' + escapeHtml(upTo) + ', not the full ₹' + total + '. Under review: the captain can respond.';
      } else {
        el.className = 'fee-note free';
        el.innerHTML = '✦ You pay only ' + escapeHtml(upTo) + '. Your safety comes first. Need help right now?'
          + '<button type="button" class="fee-sos" onclick="closeCancel(); openSafety()">Open Silent SOS</button>';
      }
      return;
    }
    const r = CANCEL_REASONS.find(x => x.id === cancelReason);
    const fee = cancelFee(cancelReason);
    if (r && r.fault === 'captain'){
      el.className = 'fee-note free';
      el.textContent = '✦ Free: this is on the captain, so you pay nothing. We\'ll look into it.';
    } else if (!arrival.done){
      el.className = 'fee-note free';
      el.textContent = '✦ Free: the captain hasn\'t reached you yet.';
    } else {
      el.className = 'fee-note fee';
      el.textContent = '✦ ₹' + (r ? fee : CANCEL_FEE) + ' cancellation fee: the captain has already come to your pickup. It\'s free if the captain caused the problem.';
    }
  }
  function confirmCancel(){
    if (!cancelReason) return;
    const r = reasonList().find(x => x.id === cancelReason);
    const note = cancelReason === 'other' ? document.getElementById('cancel-other').value.trim().slice(0, 200) : '';
    if (cancelMode === 'early'){ endRideEarly(r, note); return; }
    lastCancel = { reason: r, note, fee: cancelFee(cancelReason), driver: captainForRide() };
    closeCancel();
    clearInterval(arrival.timer); arrival.timer = null;
    document.dispatchEvent(new CustomEvent('captainprogress', { detail: -1 }));
    const d = lastCancel.driver;
    document.getElementById('cancel-summary').innerHTML = `
      <div><span>Reason</span><b>${escapeHtml(note ? 'Other: ' + note : r.label)}</b></div>
      ${d ? `<div><span>Captain</span><b>${escapeHtml(d.name)}</b></div>` : ''}
      <div><span>Charge</span><b class="${lastCancel.fee ? 'warn' : 'good'}">${lastCancel.fee ? '₹' + lastCancel.fee + ' cancellation fee' : 'No charge'}</b></div>`;
    const reportBox = document.getElementById('report-box');
    reportBox.hidden = cancelReason !== 'unsafe' || !d;
    const btn = document.getElementById('report-btn');
    btn.disabled = false;
    btn.textContent = 'Report this captain';
    showStep(WIZARD_STEPS.indexOf('cancelled'));
  }

  function endRideEarly(r, note){
    const charge = earlyCharge(r.id);
    const d = captainForRide();
    lastCancel = { reason: r, note, driver: d };
    closeCancel();
    const cp = CHECKPOINTS[rideReachedIdx];
    finishRide({
      title: 'Ride ended early',
      rows: [
        ['Reason', note ? 'Other: ' + note : r.label],
        ['Ended near', rideReachedIdx ? 'after ' + cp.name : 'before the first checkpoint'],
        ['Charged', charge.amount === 0 ? 'No charge'
          : '₹' + charge.amount + (charge.full ? ' · full fare' : ' · up to the last checkpoint'), charge.full ? 'warn' : 'good'],
        ...(r.fault === 'captain' ? [['Status', 'Under review: the captain can respond']] : []),
      ],
      report: r.fault === 'safety' && !!d,
      status: 'ended-early', charged: charge.amount,
    });
  }

  // ---- the ride ends by itself at the drop ----
  const AUTO_END_MS = 4000;
  let autoEndTimer = null;
  function startAutoEnd(){
    if (autoEndTimer) return;
    const total = fareFor(selectedVehicle, tripKm());
    const q = quoteFor(captainForRide());          // discount only for an eligible, completed ride
    const banner = document.getElementById('drop-banner');
    document.getElementById('drop-banner-title').textContent = 'You’ve arrived at ' + shortPlace('to', 'your drop');
    document.getElementById('drop-banner-sub').textContent = '₹' + q.payable + ' · completing your ride…';
    document.getElementById('ride-end-row').hidden = true;
    banner.hidden = false;
    const bar = document.getElementById('drop-progress');
    bar.style.transition = 'none'; bar.style.width = '0%';
    void bar.offsetWidth;
    bar.style.transition = 'width ' + AUTO_END_MS + 'ms linear'; bar.style.width = '100%';
    closeCancel();
    autoEndTimer = setTimeout(() => {
      autoEndTimer = null;
      finishRide({
        title: 'Ride completed',
        rows: q.eligible
          ? [['Drop', shortPlace('to', 'Drop-off')], ['Normal fare', '₹' + q.normal], ['Riders Stop discount', '−₹' + q.discount, 'good'], ['You pay', '₹' + q.payable, 'good']]
          : [['Drop', shortPlace('to', 'Drop-off')], ['Fare', '₹' + total, 'good']],
        status: 'completed', quote: q,
      });
    }, AUTO_END_MS);
  }
  function stopAutoEnd(){
    clearTimeout(autoEndTimer); autoEndTimer = null;
    const banner = document.getElementById('drop-banner');
    if (banner) banner.hidden = true;
    const row = document.getElementById('ride-end-row');
    if (row) row.hidden = false;
  }
  function finishRide(summary){
    stopAutoEnd();
    recordFairRide(summary);
    const box = document.getElementById('ride-summary');
    box.innerHTML = `<div class="rs-title"><b>${escapeHtml(summary.title)}</b></div>`
      + summary.rows.map(([k, v, cls]) => `<div><span>${escapeHtml(k)}</span><b class="${cls || ''}">${escapeHtml(v)}</b></div>`).join('');
    box.hidden = false;
    const rep = document.getElementById('rate-report-box');
    rep.hidden = !summary.report;
    const btn = document.getElementById('rate-report-btn');
    btn.disabled = false; btn.textContent = 'Report this captain';
    showStep(WIZARD_STEPS.indexOf('rate'));
  }

  // Reported captains are kept on this phone and never suggested again.
  function reportedIds(){
    try{ return JSON.parse(localStorage.getItem('ridersStopReported') || '[]'); }catch(e){ return []; }
  }
  function isReported(d){ return !!d && reportedIds().includes(d.id || d.name); }
  function reportCaptain(btnEl){
    const d = lastCancel && lastCancel.driver;
    if (!d) return;
    const ids = reportedIds();
    const key = d.id || d.name;
    if (!ids.includes(key)) ids.push(key);
    try{ localStorage.setItem('ridersStopReported', JSON.stringify(ids)); }catch(e){}
    const btn = btnEl || document.getElementById('report-btn');
    btn.disabled = true;
    btn.textContent = 'Reported ✓ · you won’t be matched with ' + d.name.split(' ')[0] + ' again';
    renderDriverChoice(); renderNearbyDrivers();
  }  // Same trip, new captain: back to the Drivers step with a fresh offer.
  function rebookDriver(){
    resetRideState();
    showStep(WIZARD_STEPS.indexOf('drivers'));
  }

  // ---- ratings and complaints for the finished ride (demo rules: js/fairness.js) ----
  function recordFairRide(summary){
    currentRideId = null;
    const d = captainForRide();
    if (!fairOn || !d || !summary.status) return;
    const q = summary.quote;
    const ride = FX.recordRide(fair(), {
      passengerId: FD.riderId(), driverId: d.id, status: summary.status, vehicle: selectedVehicle,
      fare: summary.status === 'completed' && q
        ? { normal: q.normal, discount: q.discount, payable: q.payable, driverPayout: q.driverPayout, platformFunded: q.platformFunded }
        : { charged: summary.charged || 0, discount: 0 },                 // early end: existing charge, no discount
    }, Date.now());
    currentRideId = ride.id;
    fairSave();
    fillComplaintCategories();
    document.getElementById('complaint-box').hidden = false;
  }

  function fairRate(comment){
    if (!fairOn || !currentRideId || !ratingValue) return null;
    const res = FX.rateRide(fair(), { rideId: currentRideId, passengerId: FD.riderId(), stars: ratingValue, comment }, Date.now(), FD.cfg);
    fairSave();
    applyDriverRatings();
    return res;
  }

  function changeRating(){
    document.getElementById('rate-submit').style.display = '';
    document.getElementById('rate-thanks').style.display = 'none';
    document.getElementById('rate-change').hidden = true;
    ratingValue = 0;
    document.querySelectorAll('#star-input span').forEach(s => s.classList.remove('on'));
  }

  const COMPLAINT_STATUS = {
    'pending': 'Waiting for review', 'under-review': 'Being reviewed', 'verified': 'Upheld after review',
    'unsubstantiated': 'Not upheld: not enough evidence', 'rejected': 'Rejected after review', 'escalated': 'Sent for senior review',
  };

  function fillComplaintCategories(){
    const sel = document.getElementById('complaint-cat');
    if (!fairOn || !sel || sel.options.length) return;
    sel.innerHTML = '<option value="">Choose one</option>' + FD.cfg.complaints.categories
      .map(c => `<option value="${c}">${escapeHtml(FX.CATEGORY_LABELS[c] || c)}</option>`).join('');
  }

  function submitComplaint(){
    const done = document.getElementById('complaint-done');
    const show = (text, kind) => { done.textContent = text; done.dataset.kind = kind; done.hidden = false; };
    if (!fairOn || !currentRideId) return show('Complaints can be sent only for a ride you took.', 'warn');
    const category = document.getElementById('complaint-cat').value;
    if (!category) return show('Choose what happened.', 'warn');
    const file = document.getElementById('complaint-file').files[0];
    const res = FX.fileComplaint(fair(), {
      rideId: currentRideId, passengerId: FD.riderId(), category,
      description: document.getElementById('complaint-text').value.trim(),
      // DEMO: the photo itself isn't uploaded (no free storage set up); only its name and size are noted
      evidence: file ? { name: file.name, type: file.type, size: file.size, kept: 'on-device' } : null,
    }, Date.now(), FD.cfg);
    if (!res.ok) return show(res.error === 'duplicate' ? 'You’ve already reported this for this ride.' : 'That couldn’t be sent. Try again.', 'warn');
    fairSave();
    document.getElementById('complaint-text').value = '';
    document.getElementById('complaint-file').value = '';
    document.getElementById('complaint-cat').value = '';
    show('Sent ✓ · ' + COMPLAINT_STATUS[res.complaint.status] + '. Follow it in Account → My complaints. The captain never sees who complained.', 'good');
  }

  // ---- My complaints (account drawer) ----
  function openComplaints(){
    closeAccount();
    renderComplaints();
    document.getElementById('complaints-sheet').hidden = false;
    document.getElementById('complaints-scrim').hidden = false;
  }
  function closeComplaints(){
    document.getElementById('complaints-sheet').hidden = true;
    document.getElementById('complaints-scrim').hidden = true;
  }
  function complaintsOpen(){ const el = document.getElementById('complaints-sheet'); return !!el && !el.hidden; }
  function renderComplaints(){
    const box = document.getElementById('complaints-list');
    if (!fairOn){ box.innerHTML = '<p class="explain-line">Complaints aren’t available in this version.</p>'; return; }
    const me = FD.riderId(), s = fair();
    const hist = FX.passengerHistory(s, me, Date.now(), FD.cfg);
    const mine = s.complaints.filter(c => c.passengerId === me).sort((a, b) => b.createdAt - a.createdAt);
    const notice = hist.restriction ? `<p class="complaints-notice warn">An admin restricted your account after a review: ${escapeHtml(hist.restriction.reason)}. You can appeal below.</p>`
      : hist.warning ? `<p class="complaints-notice warn">An admin sent you a warning after a review: ${escapeHtml(hist.warning.reason)}</p>` : '';
    const actionAppeals = [hist.restriction, hist.warning].filter(Boolean).map(a => {
      const ap = s.appeals.find(x => x.kind === 'passenger-action' && x.targetId === a.id);
      return ap ? `<p class="complaint-appeal">Your appeal: ${escapeHtml(ap.status === 'pending' ? 'waiting for review' : ap.status)}</p>`
        : appealFormHtml('passenger-action', a.id);
    }).join('');
    box.innerHTML = notice + actionAppeals + (mine.length ? mine.map(c => {
      const last = c.decisions[c.decisions.length - 1];
      const ap = s.appeals.find(x => x.kind === 'complaint' && x.targetId === c.id);
      const canAppeal = !ap && (c.status === 'unsubstantiated' || c.status === 'rejected');
      return `
      <div class="complaint-item" data-id="${c.id}">
        <div class="ci-top"><b>${escapeHtml(FX.CATEGORY_LABELS[c.category] || c.category)}</b><span class="ci-date">${new Date(c.createdAt).toLocaleDateString()}</span></div>
        <div class="ci-status" data-status="${c.status}">${escapeHtml(COMPLAINT_STATUS[c.status] || c.status)}</div>
        ${c.description ? `<p class="ci-text">${escapeHtml(c.description)}</p>` : ''}
        ${c.evidence ? `<p class="ci-ev">Attached: ${escapeHtml(c.evidence.name)} (kept on this phone)</p>` : ''}
        ${last && last.note ? `<p class="ci-note">Review note: ${escapeHtml(last.note)}</p>` : ''}
        ${ap ? `<p class="complaint-appeal">Your appeal: ${escapeHtml(ap.status === 'pending' ? 'waiting for review' : ap.status)}${ap.decision ? ' · ' + escapeHtml(ap.decision.note) : ''}</p>` : ''}
        ${canAppeal ? appealFormHtml('complaint', c.id) : ''}
      </div>`;
    }).join('') : '<p class="explain-line">No complaints yet. After a ride, use “Report a problem with this ride”.</p>');
  }
  function appealFormHtml(kind, id){
    return `
        <div class="appeal-form" data-kind="${kind}" data-id="${id}">
          <textarea maxlength="1000" placeholder="Why is this decision wrong?"></textarea>
          <button type="button" class="drawer-link" onclick="sendAppeal('${kind}', '${id}', this)">Appeal this decision</button>
        </div>`;
  }
  function sendAppeal(kind, id, btn){
    const reason = btn.parentElement.querySelector('textarea').value.trim();
    if (!reason){ btn.parentElement.querySelector('textarea').focus(); return; }
    const res = FX.appeal(fair(), { kind, targetId: id, by: { role: 'passenger', id: FD.riderId() }, reason }, Date.now());
    if (res.ok) fairSave();
    renderComplaints();
  }

  function resetRideState(){
    if (window.routeMemory) window.routeMemory.closeReroute();
    document.getElementById('rate-submit').style.display = '';
    document.getElementById('rate-thanks').style.display = 'none';
    document.getElementById('restart-btn').style.display = 'none';
    document.getElementById('rate-text').value = '';
    ratingValue = 0;
    document.querySelectorAll('#star-input span').forEach(s => s.classList.remove('on'));
    currentRideId = null;
    const rc = document.getElementById('rate-change');
    if (rc) rc.hidden = true;
    const cb = document.getElementById('complaint-box');
    if (cb){
      cb.hidden = true; cb.open = false;
      document.getElementById('complaint-done').hidden = true;
      document.getElementById('complaint-text').value = '';
      document.getElementById('complaint-cat').value = '';
      document.getElementById('complaint-file').value = '';
    }

    resetDriverChoice();

    document.getElementById('next-pickup').disabled = true;
    ['check-face','check-otp','check-plate'].forEach(id => document.getElementById(id).classList.remove('ok'));
    document.getElementById('face-status').textContent = 'Waiting';
    document.getElementById('otp-boxes').innerHTML = '<span>&middot;</span><span>&middot;</span><span>&middot;</span><span>&middot;</span>';
    document.getElementById('plate-status').textContent = 'KA 05 AB 4521';
    document.getElementById('sim-btn').disabled = false;
    document.getElementById('sim-btn').textContent = 'Start verification';
    document.getElementById('ride-status').classList.remove('show');
    rideStarted = false;
    checkpointDone['step-b'] = false;
    checkpointDone['step-c'] = false;
    rideTags.clear();
    rideAt = 'step-a';
    rideReachedIdx = 0;
    stopAutoEnd();
    document.getElementById('ride-summary').hidden = true;
    document.getElementById('rate-report-box').hidden = true;
    renderStepper();
    closeSafety();
    closeCancel();
  }

  // ---- ride time: Now, or schedule Today / Tomorrow at any time ----
  // The hidden #time keeps the hour (0–23) that night rules and smart picks read.
  let rideDay = 'now';
  function fmtTime(h, m){ return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h >= 12 ? ' PM' : ' AM'); }
  function parseTime(v, fallback){
    const m = /^(\d{1,2}):(\d{2})/.exec(v || '') || /^(\d{1,2}):(\d{2})/.exec(fallback);
    return { h: Number(m[1]), m: Number(m[2]) };
  }
  function isNightHour(h){ return h >= 20 || h < 6; }

  function toggleTimePanel(open){
    const p = document.getElementById('time-panel');
    if (open === undefined) open = p.hidden;
    p.hidden = !open;
    document.getElementById('time-chip').setAttribute('aria-expanded', String(open));
    if (open) syncDaySeg();
    updateSheetHeight();
  }
  function syncDaySeg(){
    document.querySelectorAll('#time-panel [data-day]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.day === rideDay)));
    document.getElementById('time-row').hidden = rideDay === 'now';
  }
  function setRideDay(day){
    rideDay = day;
    syncDaySeg();
    applyRideTime();
  }
  function applyRideTime(){
    const hint = document.getElementById('time-hint');
    hint.hidden = true;
    const now = new Date();
    let hour, label;
    if (rideDay === 'now'){
      hour = now.getHours();
      label = 'Now';
    } else {
      const t = parseTime(document.getElementById('time-input').value, '21:40');
      if (rideDay === 'today' && t.h * 60 + t.m < now.getHours() * 60 + now.getMinutes()){
        rideDay = 'tomorrow';
        syncDaySeg();
        hint.textContent = 'That time has already passed today, so it’s set for tomorrow.';
        hint.hidden = false;
      }
      hour = t.h;
      label = (rideDay === 'today' ? 'Today ' : 'Tomorrow ') + fmtTime(t.h, t.m);
    }
    document.getElementById('time').value = String(hour);
    document.getElementById('time-label').textContent = label;
    renderRoutes(); renderVehicles(); renderReturnInfo();
  }

  // ---- return trip: when you're coming back, and what that means ----
  function returnInfo(){
    const on = document.getElementById('return-toggle').checked;
    const t = parseTime(document.getElementById('return-time').value, '22:30');
    return { on, night: isNightHour(t.h), label: fmtTime(t.h, t.m) };
  }
  function renderReturnInfo(){
    const ret = returnInfo();
    document.getElementById('return-panel').hidden = !ret.on;
    if (ret.on){
      const spark = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-spark"/></svg>';
      document.getElementById('return-why').innerHTML = spark + '<span>' + (ret.night
        ? `<b>Back at ${ret.label}, after dark.</b> For the ride back, Smart pick suggests a cab: enclosed, with extra driver and vehicle checks, and the best-lit, busiest roads ranked first.`
        : `<b>Back at ${ret.label}, in daylight.</b> Any ride works for the way back; a bike is quickest.`)
        + ' We judge the ride back on the time you return, not when you leave.</span>';
    }
    updateSheetHeight();
  }

  document.getElementById('time').addEventListener('change', () => { renderRoutes(); renderVehicles(); });
  document.getElementById('return-toggle').addEventListener('change', () => { renderReturnInfo(); renderVehicles(); });

  document.getElementById('checkin-toggle').addEventListener('change', e => {
    document.getElementById('checkin-chips').style.opacity = e.target.checked ? '1' : '.4';
    renderContactsUse();
  });

  document.getElementById('companion-toggle').addEventListener('change', e => {
    document.getElementById('companion-text').textContent = e.target.checked
      ? 'Demo – 2 sample riders · 9:30–10:00 PM. Not real people; nobody is contacted.'
      : 'Demo – shows sample riders going your way. Nobody real is matched.';
  });

  const sosBtn = document.getElementById('sos-btn');
  sosBtn.addEventListener('click', () => {
    const armed = sosBtn.classList.toggle('armed');
    if (armed){
      document.getElementById('sos-label').textContent = sosMode === 'text' ? 'Demo – no alert was sent' : 'Demo – nothing is recorded or sent';
    } else {
      document.getElementById('sos-label').textContent = sosMode === 'text' ? 'Try silent text alert (demo)' : 'Try silent video note (demo)';
    }
  });

  document.getElementById('star-input').addEventListener('click', e => {
    const v = e.target.getAttribute('data-v');
    if (!v) return;
    ratingValue = Number(v);
    document.querySelectorAll('#star-input span').forEach(s => {
      s.classList.toggle('on', Number(s.getAttribute('data-v')) <= ratingValue);
    });
  });

  syncDaySeg();
  applyRideTime();          // starts as "Now"; also renders routes and vehicles
  renderDriverChoice();
  renderNearbyDrivers();
  renderStepper();
  initDb();
  wireLocationField('from', 'from-suggest');
  wireLocationField('to', 'to-suggest');
  document.getElementById('from').addEventListener('input', updateMapLabels);
  document.getElementById('to').addEventListener('input', updateMapLabels);
  showStep(0);
  renderStatePicker();
  syncGenderButtons();
  renderContactsUse();

  document.getElementById('login-phone').addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 10);
    document.getElementById('phone-error').style.display = 'none';
  });

  document.getElementById('login-otp').addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, e.target.maxLength > 0 ? e.target.maxLength : 6);
    document.getElementById('otp-error').style.display = 'none';
  });
  document.getElementById('login-name').addEventListener('input', () => {
    document.getElementById('name-error').style.display = 'none';
  });

  document.getElementById('complaints-group').hidden = !fairOn;

  if (backendOn()){
    // Firebase: 6-digit SMS codes; the saved Firebase session decides whether you're signed in.
    const otpInput = document.getElementById('login-otp');
    otpInput.maxLength = 6;
    otpInput.placeholder = '••••••';
    document.getElementById('otp-hint').textContent = 'Enter the 6-digit code from the SMS.';
    document.getElementById('demo-login-note').hidden = true;   // real sign-in: not a demo login
    window.backend.onAutoSignIn(code => { otpInput.value = code; });
    window.backend.onAuthChange((name, loadError) => {
      if (name) completeLogin(name);
      else if (loadError) showLoginError('phone-error', 'Couldn\'t reach the sign-in service. Check your internet connection and reopen the app.');
    });
  } else {
    try{
      const saved = JSON.parse(localStorage.getItem('ridersStopUser') || 'null');
      if (saved && saved.name) completeLogin(saved.name);
    }catch(e){}
  }
