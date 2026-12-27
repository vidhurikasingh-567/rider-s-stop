// Route recording, saved routes, another way during the ride, and share links (jsdom).
//   node test16.js <path to www>
// What is real and what is simulated here:
//   * the app code, the page and the Worker code are the real ones; share links go to the
//     real Worker running locally (wrangler dev, local SQLite), nothing deployed
//   * GPS readings are SIMULATED, generated along a real road route saved from Valhalla
//     (tests/routes/fixtures); the map (MapLibre) is mocked; route and map-matching answers
//     are built from that saved real geometry. Real Valhalla is checked by test17 (--live).
//   * the Android share sheet isn't available in jsdom: the browser share path is tested.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn, execSync } = require('child_process');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const RS = require(path.join(root, 'js', 'route-memory.js'));
const FIX = require(path.join(__dirname, '..', 'routes', 'fixtures', 'mg-road-cubbon-park.json'));
const ROADS = FIX.routes.map(r => ({ path: RS.decode(r.shape), sec: r.sec }));
const ROAD = ROADS[0].path, ROAD_M = RS.pathLength(ROAD);
const sleep = ms => new Promise(r => setTimeout(r, ms));
// wait for something the local Worker answers (up to 5 s; a busy computer can be slower than a fixed pause)
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end){ try{ if (fn()) return true; }catch(e){} await sleep(50); } return false; };
const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : '(none)';
// My saved routes: open "Details" on the first item (or the first whose text matches re)
const openDet = (doc, re) => { const it = [...doc.querySelectorAll('.rm-item')].find(e => !re || re.test(e.textContent)); const b = it && [...it.querySelectorAll('button')].find(x => x.textContent === 'Details'); if (b) b.click(); };
const WORKER_DIR = path.join(root, '..', 'worker'), WPORT = 8798, WORKER = `http://127.0.0.1:${WPORT}`;
const ORIGIN = 'http://localhost:8080';

const results = []; let group = '';
function check(name, ok, detail){ results.push({ ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail).slice(0, 400) : ''}`); }

// ---------------------------------------------------------------- the local Worker
let worker = null, wlogs = '';
async function startWorker(dir){
  const vars = { IP_SALT: 'SIMULATED-ip-salt-0123456789abcdef0123456', ADMIN_TOKEN: 'SIMULATED-admin-token-0123456789abcdef0123', GEOAPIFY_KEY: 'SIMULATED', GEOAPIFY_BASE: 'http://127.0.0.1:9' };
  const args = [path.join(WORKER_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(WPORT),
    '--persist-to', dir, '--show-interactive-dev-session=false', '--log-level', 'log'];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  worker = spawn(process.execPath, args, { cwd: WORKER_DIR, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1' }) });
  worker.stdout.on('data', d => { wlogs += d; }); worker.stderr.on('data', d => { wlogs += d; });
  for (let i = 0; i < 120; i++){ await sleep(500); try{ if ((await fetch(WORKER + '/v1/health')).ok) return; }catch(e){} }
  throw new Error('local Worker did not start: ' + wlogs.slice(-800));
}
function stopWorker(){ if (!worker) return; try{ execSync(`taskkill /pid ${worker.pid} /T /F`, { stdio: 'ignore' }); }catch(e){ worker.kill('SIGKILL'); } worker = null; }

// ---------------------------------------------------------------- mocks
function mockLib(w, log){
  class Ev { constructor(){ this._l = {}; } on(e, f){ (this._l[e] = this._l[e] || []).push(f); return this; } once(e, f){ return this.on(e, f); } fire(e, a){ (this._l[e] || []).forEach(f => f(a)); } }
  class Map extends Ev {
    constructor(o){ super(); this.c = { lng: o.center[0], lat: o.center[1] }; this.z = o.zoom; this.sources = {}; this.layers = []; this.touchZoomRotate = { disableRotation(){} }; log.maps = (log.maps || 0) + 1; log.map = this; setTimeout(() => this.fire('load'), 5); }
    addControl(){} addSource(id, s){ const src = { data: s.data, setData(d){ this.data = d; } }; this.sources[id] = src; } getSource(id){ return this.sources[id]; }
    addLayer(l){ this.layers.push(l.id); } getCenter(){ return this.c; } getZoom(){ return this.z; } easeTo(o){ log.ease = o; } fitBounds(){ log.fit = (log.fit || 0) + 1; }
    resize(){} remove(){} setStyle(){} queryRenderedFeatures(){ return []; }
  }
  class Marker extends Ev { constructor(o = {}){ super(); this.o = o; this.el = o.element || w.document.createElement('div'); (log.markers = log.markers || []).push(this); }
    setLngLat(ll){ this.ll = ll; return this; } getLngLat(){ return { lng: this.ll[0], lat: this.ll[1] }; } addTo(){ w.document.body.appendChild(this.el); return this; } remove(){ this.el.remove(); } getElement(){ return this.el; } }
  class LngLatBounds { constructor(a){ this.pts = [a]; } extend(p){ this.pts.push(p); return this; } }
  w.maplibregl = { Map, Marker, LngLatBounds, NavigationControl: class{}, AttributionControl: class{} };
}
// sub-path of a road between the points nearest to a and b (forward only), or null.
// A start up to 800 m off the road is joined to it first, as a router would (e.g. from the
// middle of another route during the ride).
function between(road, a, b){
  const na = RS.nearest(road, a), nb = RS.nearest(road, b);
  if (na.offM > 800 || nb.offM > 60 || nb.alongM <= na.alongM) return null;
  return (na.offM > 5 ? [a] : []).concat([na.point], road.slice(na.index + 1, nb.index + 1), [nb.point]);
}
function mockFetch(w, log){
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    const method = opts.method || 'GET';
    (log.fetches = log.fetches || []).push(method + ' ' + url.replace(/\?.*/, ''));
    (log.bodies = log.bodies || []).push(String(opts.body || ''));
    const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    if (url.startsWith(WORKER)){   // the real local Worker, as the browser would call it
      const h = Object.assign({}, opts.headers || {}, { Origin: ORIGIN, 'CF-Connecting-IP': log.ip || '198.18.9.1' });
      const r = await fetch(url, { method, headers: h, body: opts.body });
      const body = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, json: async () => body };
    }
    if (url.endsWith('/route')){
      const b = JSON.parse(opts.body); (log.routeReqs = log.routeReqs || []).push(b);
      if (log.routeFail) return json({ error: 'No path could be found for input', error_code: 442 }, 400);
      const [a, z] = b.locations.map(l => ({ lat: l.lat, lng: l.lon }));
      const trips = ROADS.map((r, i) => {
        const p = between(r.path, a, z);
        if (!p) return null;
        const m = RS.pathLength(p), frac = m / RS.pathLength(r.path);
        return { summary: { length: m / 1000, time: r.sec * frac }, legs: [{ shape: RS.encode(p), maneuvers: [{ street_names: [i ? 'Kasturba Road' : 'Mahatma Gandhi Road'], length: m / 1000 }] }] };
      }).filter(Boolean);
      if (!trips.length) return json({ error: 'No path could be found for input', error_code: 442 }, 400);
      return json({ trip: trips[0], alternates: trips.slice(1).map(trip => ({ trip })) });
    }
    if (url.endsWith('/trace_route') || url.endsWith('/trace_attributes')){
      const b = JSON.parse(opts.body); (log.traceReqs = log.traceReqs || []).push(url.endsWith('/trace_route') ? 'route:' + b.costing : 'attributes');
      if (log.traceFail) return json({ error: 'Map Match algorithm failed to find path', error_code: 443 }, 400);
      const pts = b.shape.map(p => ({ lat: p.lat, lng: p.lon })), m = RS.pathLength(pts);
      if (url.endsWith('/trace_route')) return json({ trip: { summary: { length: m / 1000, time: m / 4.7 }, legs: [{ shape: RS.encode(pts) }] } });
      return json({ edges: [{ road_class: 'residential', use: 'road', surface: 'paved_smooth', length: m / 1000, lane_count: 1 }], units: 'kilometers' });
    }
    if (url.includes('photon') || url.includes('nominatim')) return json({ features: [] });
    return json({}, 404);
  };
}

function load(page, hash){
  const errors = [], log = {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|Could not load link|stylesheet|navigation to another Document/i.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
  const cfg = `window.RIDERS_STOP_CONFIG={map:{enabled:true,searchProxyUrl:${JSON.stringify(WORKER)}},siteUrl:${JSON.stringify(ORIGIN)},region:'IN',defaultCenter:{lat:12.9716,lng:77.5946}}`;
  let html = read(page).replace(/<link rel="stylesheet"[^>]*>/g, '');
  for (const s of ['js/theme.js', 'vendor/capacitor.js', 'js/config.js', 'js/backend.js', 'js/picks.js', 'js/fairness.js', 'js/fairness-demo.js', 'js/app.js', 'js/guide.js', 'js/native.js', 'js/route-memory.js', 'js/route-ui.js', 'js/maps.js', 'js/route-page.js'])
    html = html.replace(`<script src="${s}"></script>`, '<script>' + (s === 'js/config.js' ? cfg : read(s)) + '</script>');
  let watcher = null;
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: ORIGIN + '/' + (page === 'index.html' ? '' : page.replace('.html', '')) + (hash || ''), pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function(){};
      w.matchMedia = () => ({ matches: false, addEventListener(){}, addListener(){} });
      w.localStorage.setItem('ridersStopUser', JSON.stringify({ name: 'Asha' }));
      w.localStorage.setItem('ridersStopProfile', JSON.stringify({ gender: 'none', contacts: [], setupDone: true, name: 'Asha' }));
      w.localStorage.setItem('ridersStopGuide', JSON.stringify({ plan: 1, vehicle: 1, compare: 1, drivers: 1, arriving: 1, pickup: 1, ride: 1, safety: 1, rate: 1 }));
      mockLib(w, log); mockFetch(w, log);
      w.confirm = () => (log.confirms = (log.confirms || 0) + 1, true);
      w.prompt = (q, d) => { log.prompts = (log.prompts || []).concat([[q, d]]); return log.promptAnswer !== undefined ? log.promptAnswer : d; };
      Object.defineProperty(w.navigator, 'geolocation', { value: {
        watchPosition: (ok, err, opts) => { watcher = { ok, err, opts }; log.watchOpts = opts; return 41; },
        clearWatch: id => { log.cleared = id; watcher = null; } } });
      w.navigator.share = async data => { log.shared = data; };
    } });
  const w = dom.window, d = w.document;
  return { w, d, errors, log, $: id => d.getElementById(id), run: js => w.eval(js), gps: () => watcher };
}

// SIMULATED GPS readings along a road, one a second from t0
function drive(road, { from = 0, to = 1, speed = 6, noise = 3, acc = 8, t0, seed = 1 }){
  let s = seed; const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const L = RS.pathLength(road), n = Math.ceil(L * (to - from) / speed), out = [];
  const at = f => { const want = f * L; let a = 0; for (let i = 1; i < road.length; i++){ const d = RS.dist(road[i - 1], road[i]); if (a + d >= want){ const k = d ? (want - a) / d : 0; return { lat: road[i - 1].lat + (road[i].lat - road[i - 1].lat) * k, lng: road[i - 1].lng + (road[i].lng - road[i - 1].lng) * k }; } a += d; } return road[road.length - 1]; };
  for (let i = 0; i <= n; i++){ const p = at(from + (to - from) * i / n); out.push({ coords: { latitude: p.lat + (r() - .5) * 2 * noise / 111320, longitude: p.lng + (r() - .5) * 2 * noise / 108500, accuracy: acc }, timestamp: t0 + i * 1000 }); }
  return out;
}

async function recordDrive(t, fixes, { gapFrom, gapTo, pauseAt, resumeAt, weakAt } = {}){
  const { run, $ } = t;
  $('routes-group').querySelectorAll('button')[1].click();   // menu → Record a route
  await sleep(60);
  const g = t.gps();
  if (!g) throw new Error('recording did not start GPS');
  fixes.forEach((f, i) => {
    if (gapFrom != null && i >= gapFrom && i < gapTo) return;   // no signal
    if (i === pauseAt) $('rm-pause').click();
    if (i === resumeAt) $('rm-resume').click();
    if (i === weakAt) f = { coords: Object.assign({}, f.coords, { accuracy: 90 }), timestamp: f.timestamp };
    t.gps().ok(f);
  });
  return g;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-t16-'));
  try{
    await startWorker(path.join(tmp, 'w'));
    let t = load('index.html');
    let { w, d, $, run, log } = t;
    await sleep(600);
    group = 'start';
    check('the live (mocked) map started', !!log.map && run('!!window.liveMaps && !!window.routeMemory'));
    check('the menu has My saved routes and Record a route', /My saved routes/.test(txt($('routes-group'))) && /Record a route/.test(txt($('routes-group'))));
    check('the ride screen has Record route and Suggest another way', !!$('rm-ride-record') && !!$('rm-ride-suggest'));

    // ============================================================ recording
    group = 'recording';
    const T0 = Date.now() - 3600e3;
    const fixes = drive(ROAD, { t0: T0, seed: 3 });
    const g = await recordDrive(t, fixes.slice(0, 60), { weakAt: 30 });
    check('in a browser, recording says to keep the tab open and in front', /keep this tab open and in front/.test(txt($('rm-toast'))), txt($('rm-toast')));
    check('GPS asked for high accuracy, no cached positions', log.watchOpts && log.watchOpts.enableHighAccuracy === true && log.watchOpts.maximumAge === 0, log.watchOpts);
    check('the recorder bar shows: Recording, time and distance', !$('rm-recorder').hidden && txt($('rm-rec-state')) === 'Recording' && /km/.test(txt($('rm-rec-stats'))), txt($('rm-recorder')));
    const ov = () => (log.map.getSource('rs-overlay') && log.map.getSource('rs-overlay').data.features) || [];
    const span = (fixes[fixes.length - 1].timestamp - fixes[0].timestamp) / 1000;
    check('the path being recorded is drawn on the map', ov().some(f => f.properties.set === 'recording' && f.geometry.coordinates.length > 3));
    $('rm-pause').click();
    check('Pause: bar says Paused, Resume offered', txt($('rm-rec-state')) === 'Paused' && !$('rm-resume').hidden && $('rm-pause').hidden);
    fixes.slice(60, 100).forEach(f => t.gps().ok(f));   // 40 s of readings while paused: ignored
    $('rm-resume').click();
    check('Resume: recording again', txt($('rm-rec-state')) === 'Recording');
    // the rest, with ~70 s without GPS signal in the middle
    fixes.slice(100).forEach((f, i) => { if (i < 120 || i > 190) t.gps().ok(f); });
    $('rm-stop').click();
    await sleep(300);
    check('Stop: GPS watch stopped', log.cleared === 41);
    check('the preview opens', !$('rm-preview').hidden && $('rm-recorder').hidden);
    const stats = txt($('rm-preview-stats')), notes = txt($('rm-preview-notes'));
    const shownKm = parseFloat(stats);
    check('distance shown is close to the real road length (' + (ROAD_M / 1000).toFixed(1) + ' km)', Math.abs(shownKm * 1000 - ROAD_M) < 250, stats);
    check('the pause and the signal gap are listed, and filled with the map’s road (dashed)', /2 gaps \(paused, signal lost\)/.test(notes) && /filled with the map’s road route/.test(notes), notes);
    check('paused time is shown and not counted', /Paused for 1 min; that time isn’t counted/.test(notes), notes);
    check('skipped readings are counted (the weak one)', /\b1 skipped|skipped as inaccurate/.test(notes) && !/ 0 skipped/.test(notes), notes);
    const pv = ov().filter(f => f.properties.set === 'preview');
    check('preview map: GPS parts solid, gap parts follow the road (no straight jump)', pv.some(f => f.properties.src === 'gps') && pv.filter(f => f.properties.src === 'map').length === 2 && !pv.some(f => f.properties.src === 'none'), pv.map(f => f.properties.src));
    check('Save is available', !$('rm-save').disabled);
    check('no network request carried GPS data while recording', !log.bodies.some(b => /"lat"|latitude/.test(b) && !/locations|shape/.test(b)));

    group = 'save';
    $('rm-name').value = 'My MG Road shortcut'; $('rm-from').value = 'MG Road'; $('rm-to').value = 'Cubbon Park';
    $('rm-save').click();
    await sleep(300);
    let list = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'));
    const r1 = list && list[0];
    check('travel time excludes the pause (' + Math.round(span) + ' s drive, 40 s paused)', r1 && Math.abs(r1.trips[0].travelSec - (span - 40)) <= 3, r1 && r1.trips[0].travelSec);
    check('saved on this phone with name, ends, distance, time, date, vehicle, owner', r1 && r1.name === 'My MG Road shortcut' && r1.from.label === 'MG Road' && r1.to.label === 'Cubbon Park'
      && r1.distanceM > 2500 && r1.trips.length === 1 && r1.trips[0].travelSec > 100 && Date.now() - r1.recordedAt < 120e3 && r1.vehicle === 'three-wheeler' && r1.owner === 'this-phone', r1);
    check('the saved path is the recorded route (follows the real road)', Math.max(...RS.decode(r1.poly).map(p => RS.nearest(ROAD, p).offM)) < 12);
    check('checked against the road map (Valhalla map matching, auto costing)', log.traceReqs && log.traceReqs.includes('route:auto') && log.traceReqs.includes('attributes'), log.traceReqs);
    list = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'));
    check('road check stored: matched, with the narrow-lane note', list[0].check && list[0].check.status === 'matched' && list[0].check.warnings.includes('narrow'), list[0].check);
    check('nothing about the route was sent to the Rider’s Stop server', !log.fetches.some(f => f.includes('/v1/routes')));

    group = 'my saved routes';
    $('routes-group').querySelectorAll('button')[0].click(); await sleep(30);
    const item = txt(d.querySelector('.rm-item'));
    check('listed with name, distance, time, status and check; road notes counted', /My MG Road shortcut/.test(item) && /\d\.\d km · You took \d+ min/.test(item) && /Personally recorded/.test(item) && /Matches the road map/.test(item) && /\d road notes?/.test(item), item);
    const mainBtns = [...d.querySelectorAll('.rm-item .rm-main-actions button')].map(b => b.textContent);
    check('four clear actions on the card: Use for a trip, Show on map, Share, Details', JSON.stringify(mainBtns) === JSON.stringify(['Use for a trip', 'Show on map', 'Share', 'Details']), mainBtns);
    openDet(d);
    const itemOpen = txt(d.querySelector('.rm-item'));
    check('Details shows the road notes and the other actions', /narrow lanes/i.test(itemOpen) && /Rename/.test(itemOpen) && /Not passable now/.test(itemOpen) && /Delete/.test(itemOpen), itemOpen);
    log.promptAnswer = 'MG Road shortcut';
    [...d.querySelectorAll('.rm-item button')].find(b => b.textContent === 'Rename').click(); await sleep(30);
    check('rename', JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'))[0].name === 'MG Road shortcut');
    [...d.querySelectorAll('.rm-item button')].find(b => b.textContent === 'Show on map').click(); await sleep(30);
    check('preview a saved route on the map, with the list still open (route drawn above it)', ov().some(f => f.properties.set === 'saved') && !$('rm-saved').hidden && d.querySelector('.rm-item.showing'));
    run('routeMemory.close()'); await sleep(30);

    // ============================================================ with the map's routes
    group = 'route choice';
    $('routes-group').querySelectorAll('button')[0].click(); await sleep(30);
    [...d.querySelectorAll('.rm-item button')].find(b => b.textContent === 'Use for a trip').click();
    await sleep(500);
    const cards = [...d.querySelectorAll('.route-card')];
    const names = cards.map(c => txt(c.querySelector('.route-name')));
    check('the map’s routes are kept, and My saved route is added after them', cards.length === 3 && /Mahatma Gandhi Road/.test(names[0]) && /Kasturba Road/.test(names[1]) && names[2] === 'MG Road shortcut', names);
    const scBrief = txt(cards[2]);
    check('not selected: the saved card is compact (name, time, fare, label, verdict, Details), without the full notes', cards[2].classList.contains('compact') && /My saved route/.test(scBrief) && /Usable: compare the times/.test(scBrief) && /Details/.test(scBrief) && !/narrow lanes/i.test(scBrief), scBrief);
    cards[2].querySelector('.rc-expand').click(); await sleep(30);
    const scCard = [...d.querySelectorAll('.route-card')][2];
    check('"Details" opens the full card without selecting it', !scCard.classList.contains('compact') && scCard.getAttribute('aria-checked') === 'false', scCard.className);
    const sc = txt(scCard);
    check('saved route card: label, status, check, map estimate, your time, comparison', /My saved route/.test(sc) && /Personally recorded/.test(sc) && /Matches the road map/.test(sc)
      && /Map estimate \d+ min/.test(sc) && /You took \d+ min/.test(sc) && /(faster|slower) than Via Mahatma Gandhi Road|About the same time/.test(sc), sc);
    check('road notes shown, and "shorter isn’t always better"', /narrow lanes/i.test(sc) && /Shorter isn’t always better/.test(sc), sc);
    check('the smart pick is never the saved route', !cards[2].querySelector('.rec-badge') && run('routePick().id') !== run('routes[2].id'));
    check('the saved route is drawn with the map’s routes', log.map.getSource('routes').data.features.length === 3);
    run("selectRoute(routes[2].id)");
    check('choosing it: the fare uses its distance', run('tripKm()').toFixed(2) === (JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'))[0].distanceM / 1000).toFixed(2));
    check('no reviews or tags for a private route are read from or sent anywhere', !log.fetches.some(f => /saved-/.test(f)) && !log.bodies.some(b => /saved-/.test(b)));

    group = 'travelled again';
    for (const seed of [5, 6]){
      await recordDrive(t, drive(ROAD, { t0: Date.now() - seed * 1000e3, seed }));
      $('rm-stop').click(); await sleep(300);
      check('a second recording of the same way offers "Add as another trip" (seed ' + seed + ')', !$('rm-same-row').hidden && /MG Road shortcut/.test(txt($('rm-same-row'))));
      $('rm-save').click(); await sleep(300);
    }
    list = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'));
    check('3 trips on one route → "Travelled repeatedly"', list.length === 1 && list[0].trips.length === 3 && RS.status(list[0], Date.now()) === 'repeated', list.map(r => r.trips.length));

    group = 'gap that can’t be filled';
    log.routeFail = true;
    const fx = drive(ROAD, { t0: Date.now() - 900e3, seed: 9 });
    await recordDrive(t, fx, { gapFrom: 120, gapTo: 200 });
    $('rm-stop').click(); await sleep(300);
    check('offline: the gap stays unknown, Save is blocked (never a straight line)', $('rm-save').disabled && /can’t be saved, so it’s never joined by a straight line/.test(txt($('rm-preview-notes'))), txt($('rm-preview-notes')));
    log.routeFail = false;
    [...d.querySelectorAll('#rm-preview-notes button')].find(b => /Try filling/.test(b.textContent)).click(); await sleep(300);
    check('back online: "Try again" fills the gap and Save works', !$('rm-save').disabled);
    $('rm-same').checked = false;
    [...d.querySelectorAll('#rm-preview button')].find(b => b.textContent === 'Discard').click();
    check('Discard keeps nothing', JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes')).length === 1);

    // ============================================================ another way during the ride
    group = 'another way (ride)';
    run("selectRoute(routes[1].id)");   // the rider picks the slower Kasturba Road route
    const fareBefore = run('fareFor(selectedVehicle, tripKm())');
    run("showStep(3); chooseNearbyDriver('driver1'); goNext()"); await sleep(50);
    run("finishArrival(); goNext(); startRide()"); await sleep(300);
    run("goToCheckpoint('step-b')"); await sleep(1300);   // the car animates there
    const before = JSON.parse(run('JSON.stringify(liveMaps.ridePosition())'));
    $('rm-ride-suggest').click(); await sleep(300);
    const box = txt($('rm-reroute'));
    check('a suggestion is shown to the rider, labelled as made on this phone (simulated ride)', /Another way suggested/.test(box) && /Demo: in a real ride your driver would send this/.test(box), box);
    check('it shows the distance left and the time difference', /km to go instead of [\d.]+ km/.test(box) && /(faster|slower|about the same time)/.test(box), box);
    check('the fare doesn’t change', /Your fare doesn’t change/.test(box));
    check('the other way is drawn on the map (dashed orange)', ov().some(f => f.properties.set === 'proposal'));
    check('nothing changes before the rider answers', JSON.parse(run('JSON.stringify(liveMaps.ridePosition())')).rerouted === false);
    [...$('rm-reroute').querySelectorAll('button')].find(b => /Keep my route/.test(b.textContent)).click(); await sleep(30);
    check('Keep my route: nothing changed, the suggestion is removed from the map', !ov().some(f => f.properties.set === 'proposal') && JSON.parse(run('JSON.stringify(liveMaps.ridePosition())')).rerouted === false && /Nothing changed/.test(txt($('rm-reroute'))));
    $('rm-ride-suggest').click(); await sleep(300);
    const proposed = JSON.parse(run('JSON.stringify(window.__p = null)') || 'null');
    [...$('rm-reroute').querySelectorAll('button')].find(b => /Take this way/.test(b.textContent)).click(); await sleep(30);
    const after = JSON.parse(run('JSON.stringify(liveMaps.ridePosition())'));
    check('Take this way: the ride follows the new way from where the car is', after.rerouted === true && RS.dist(after.here, before.here) < 5 && /You agreed/.test(txt($('rm-reroute'))), [after.rerouted, RS.dist(after.here, before.here)]);
    run("goToCheckpoint('step-c')"); await sleep(1300);
    const car = log.markers.filter(m => /riding/.test(m.el.className)).pop();
    const carPt = { lat: car.ll[1], lng: car.ll[0] };
    check('the car moves along the agreed way (MG Road route), not the old one', RS.nearest(ROADS[0].path, carPt).offM < 25, RS.nearest(ROADS[0].path, carPt).offM);
    check('the fare is unchanged after rerouting', run('fareFor(selectedVehicle, tripKm())') === fareBefore);
    // unverified: only the saved route is available (map routes offline), and it isn't checked
    // the car is now on the saved route (checkpoint C, after the agreed change)
    log.routeFail = true;
    const keep = w.localStorage.getItem('ridersStopSavedRoutes');
    const l2 = JSON.parse(keep); l2[0].check = null; w.localStorage.setItem('ridersStopSavedRoutes', JSON.stringify(l2));
    $('rm-ride-suggest').click(); await sleep(300);
    check('an unchecked saved way is offered but clearly marked "Not verified"', /\(your saved route\)/.test(txt($('rm-reroute'))) && /Not verified: this way hasn’t been matched to the road map/.test(txt($('rm-reroute'))), txt($('rm-reroute')));
    log.routeFail = false; w.localStorage.setItem('ridersStopSavedRoutes', keep);
    run('routeMemory.closeReroute(); restartDemo()'); await sleep(100);

    // ============================================================ sharing
    group = 'share';
    $('routes-group').querySelectorAll('button')[0].click(); await sleep(30);
    [...d.querySelectorAll('.rm-item button')].find(b => b.textContent === 'Share').click(); await sleep(30);
    const sh = txt($('rm-share'));
    check('the share sheet says anyone with the link can see it, and what is not shared', /Anyone with the link can see this route/.test(sh) && /not your account, phone number, live location or other trips/.test(sh), sh);
    check('name not included unless chosen; start and end hidden by default', !$('rm-share-name').checked && $('rm-share-owner-row').hidden && $('rm-share-hide').checked);
    $('rm-share-create').click(); await sleep(800);
    const res = txt($('rm-share-result'));
    const link = $('rm-share-result').querySelector('.rm-link') && $('rm-share-result').querySelector('.rm-link').value;
    const shareId = (/route#([A-Za-z0-9_-]{22})$/.exec(link || '') || [])[1];
    check('a link is created on the (local) Worker', !!shareId && /Anyone with this link can see this route until/.test(res), res);
    list = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'));
    check('the owner key is kept on this phone only', list[0].shares.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(list[0].shares[0].key) && !link.includes(list[0].shares[0].key));
    const sentBody = JSON.parse(log.bodies[log.fetches.findIndex(f => f === 'POST ' + WORKER + '/v1/routes')]);
    check('what was sent: the route and labels only (no trips, times, ids, keys or name)', sentBody.ownerName === null && !('trips' in sentBody) && !('id' in sentBody) && !('shares' in sentBody) && sentBody.recordedMonth && sentBody.endsHidden === true, Object.keys(sentBody));
    const wa = [...$('rm-share-result').querySelectorAll('a')].find(a => a.textContent === 'WhatsApp');
    const waText = decodeURIComponent(wa.href.split('text=')[1]);
    check('WhatsApp: the message has route, from, to, distance, time, status and the link', /^https:\/\/wa\.me\/\?text=/.test(wa.href) && /Route: MG Road shortcut/.test(waText) && /From: MG Road/.test(waText) && /To: Cubbon Park/.test(waText)
      && /Distance: [\d.]+ km/.test(waText) && /Recorded travel time: \d+ min/.test(waText) && /Status: Travelled repeatedly · matches the road map/.test(waText) && waText.includes(link), waText);
    check('Telegram and SMS links carry the route link', [...$('rm-share-result').querySelectorAll('a')].some(a => a.textContent === 'Telegram' && a.href.includes(encodeURIComponent(link))) && [...$('rm-share-result').querySelectorAll('a')].some(a => a.textContent === 'SMS' && /^sms:\?body=/.test(a.href)));
    [...$('rm-share-result').querySelectorAll('button')].find(b => b.textContent === 'Share…').click(); await sleep(30);
    check('Share…: the system share sheet gets the same message (browser share here)', log.shared && log.shared.text === waText);
    // with my name
    $('rm-share-name').checked = true; $('rm-share-name').dispatchEvent(new w.Event('change'));
    check('choosing to include my name shows the name to use', !$('rm-share-owner-row').hidden && $('rm-share-owner').value === 'Asha');
    $('rm-share-create').disabled = false; $('rm-share-create').click(); await sleep(800);
    const link2 = $('rm-share-result').querySelector('.rm-link').value, id2 = link2.split('#')[1];
    log.prompts = [];
    run('routeMemory.copy()'); await sleep(50);
    check('Copy, when the browser blocks the clipboard: shows the message to copy by hand', log.prompts.length === 1 && log.prompts[0][1].includes(link2), log.prompts);

    group = 'shared link page';
    const page = load('route.html', '#' + shareId);
    await sleep(900);
    const pc = txt(page.$('rp-card'));
    check('the web page shows the route: name, from, to, distance, recorded time, status', /MG Road shortcut/.test(pc) && /MG Road → Cubbon Park/.test(pc) && /km/.test(pc) && /recorded time/.test(pc) && /Travelled repeatedly/.test(pc), pc);
    check('it says anyone with the link can see it, and to check the road', /Anyone with this link can see this route/.test(pc) && /Check the road yourself/.test(pc));
    check('no owner name when not chosen', !/shared by/i.test(pc));
    const line = page.log.map && page.log.map.getSource('r');
    const drawn = line ? line.data.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })) : [];
    check('the map draws the actual recorded path (not just the destination)', drawn.length > 10 && Math.max(...drawn.map(p => RS.nearest(ROAD, p).offM)) < 12, drawn.length);
    check('start and end hidden (~150 m each)', drawn.length && RS.dist(drawn[0], ROAD[0]) > 100 && RS.dist(drawn[drawn.length - 1], ROAD[ROAD.length - 1]) > 100);
    check('fallbacks: use it in Rider’s Stop on the web', /Use it in Rider’s Stop on the web/.test(pc) && page.d.querySelector('a[href*="#shared=' + shareId + '"]'));
    check('the page offers "Blocked or can’t get through" as a report reason', [...page.$('rp-reason').options].some(o => o.value === 'blocked' && /Blocked or can’t get through/.test(o.textContent)));
    check('on a desktop or iPhone browser: no app button, it points to the web planner', !/Open in the Rider’s Stop app/.test(pc) && /use the web planner/.test(pc));
    check('the page has a desktop layout (map beside the details)', /@media \(min-width: 900px\)[\s\S]*grid-template-columns/.test(read('route.html')));
    check('hosting: the share page is never indexed and sends no referrer', (() => { const h = JSON.parse(read('../firebase.json')).hosting.headers; return ['/route', '/route.html'].every(src => { const x = h.find(e => e.source === src); return x && x.headers.some(k => k.key === 'X-Robots-Tag' && /noindex/.test(k.value)) && x.headers.some(k => k.key === 'Referrer-Policy' && k.value === 'no-referrer'); }); })());
    page.$('rp-reason').value = 'closed'; page.$('rp-report-btn').click(); await sleep(400);
    check('report a problem (road closed) from the page', /Thanks/.test(txt(page.$('rp-report-out'))), txt(page.$('rp-report-out')));
    const page2 = load('route.html', '#' + id2); await sleep(900);
    check('a link made with the name shows "shared by Asha"', /shared by Asha/.test(txt(page2.$('rp-card'))));
    const page3 = load('route.html', '#' + 'Q'.repeat(22)); await sleep(700);
    check('a guessed link shows "doesn’t exist" (private routes can’t be found)', /doesn’t exist/.test(txt(page3.$('rp-card'))), txt(page3.$('rp-card')));

    group = 'open in the app';
    const app2 = load('index.html', '#shared=' + shareId);
    await sleep(1600);
    const inc = txt(app2.$('rm-in-body'));
    check('the planner opens the shared route first as a preview', !app2.$('rm-incoming').hidden && /MG Road shortcut/.test(inc) && /Shared with you/.test(inc) && /1 people reported a problem/.test(inc), inc);
    const sel = app2.d.querySelector('#rm-in-body select');
    check('the planner’s preview has the same report reasons as the page', sel && [...sel.options].map(o => o.value).join() === ',' + RS.REPORT_REASONS.map(r => r[0]).join(), sel && [...sel.options].map(o => o.value));
    sel.value = 'blocked'; [...app2.d.querySelectorAll('#rm-in-body .rm-report button')][0].click(); await sleep(400);
    check('report from the planner: sent', /Thanks/.test(txt(app2.d.querySelector('#rm-in-body [role=status]'))), txt(app2.$('rm-in-body')));
    check('the shared path is drawn for the preview', app2.log.map.getSource('rs-overlay').data.features.some(f => f.properties.set === 'incoming'));
    [...app2.$('rm-in-body').querySelectorAll('button')].find(b => /Save to my routes/.test(b.textContent)).click(); await sleep(300);
    const mine2 = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes'));
    check('saved as "Shared with you" (not as the recipient’s own recording)', mine2.length === 1 && mine2[0].origin === 'shared' && RS.status(mine2[0], Date.now()) === 'shared');
    app2.$('routes-group').querySelectorAll('button')[0].click(); await sleep(30);
    check('a shared-with-you route can’t be re-shared from here', ![...app2.d.querySelectorAll('.rm-item button')].some(b => b.textContent === 'Share'));
    // the sender's recorded time stays the sender's: never "You took" for the recipient
    check('the preview calls the time "recorded by the sender"', /recorded by the sender/.test(inc), inc);
    check('the kept copy stores the time as the sender’s', mine2[0].trips.length === 1 && mine2[0].trips[0].by === 'sender' && !mine2[0].trips[0].estimated, mine2[0].trips);
    const sharedItem = txt(app2.d.querySelector('.rm-item'));
    check('the list says "Recorded travel time (by the sender)", not "You took"', /Recorded travel time \(by the sender\): \d+ min/.test(sharedItem) && !/You took/.test(sharedItem), sharedItem);
    const END0 = { lat: ROAD[ROAD.length - 1].lat, lng: ROAD[ROAD.length - 1].lng };
    const sharedCard = app2.run('routeMemory.savedCardHtml(routeMemory.candidatesFor(' + JSON.stringify(ROAD[0]) + ', ' + JSON.stringify(END0) + ', [])[0])');
    check('its route card also says "by the sender", not "You took"', /Recorded travel time \(by the sender\)/.test(sharedCard) && !/You took/.test(sharedCard), sharedCard);
    // an estimated time (a TEST DATA route here) is labelled as an estimate everywhere, never "You took"
    const withEst = mine2.concat([{ id: 'est1', testData: true, origin: 'recorded', owner: 'test-data', name: 'TEST DATA est', from: { label: 'A', lat: ROAD[0].lat, lng: ROAD[0].lng }, to: { label: 'B', lat: END0.lat, lng: END0.lng },
      poly: RS.encode(ROAD), distanceM: 2830, recordedAt: Date.now(), vehicle: 'three-wheeler', trips: [{ at: Date.now(), travelSec: 2700, estimated: true }], check: null, shares: [] }]);
    app2.w.localStorage.setItem('ridersStopSavedRoutes', JSON.stringify(withEst));
    app2.run('routeMemory.open()'); await sleep(50);
    openDet(app2.d, /TEST DATA est/);
    const estItem = txt([...app2.d.querySelectorAll('.rm-item')].find(e => /TEST DATA est/.test(e.textContent)));
    check('estimated time in the list: "2.8 km · Estimated travel time: 45 min (test route)"', /2\.8 km · Estimated travel time: 45 min \(test route\)/.test(estItem) && !/You took/.test(estItem), estItem);
    const estCard = app2.run('routeMemory.savedCardHtml(routeMemory.candidatesFor(' + JSON.stringify(ROAD[0]) + ', ' + JSON.stringify(END0) + ', []).find(c => /TEST DATA est/.test(c.name)))');
    check('estimated time on the route card: "Estimated travel time: 45 min (test route)"', /Estimated travel time: 45 min \(test route\)/.test(estCard) && !/You took/.test(estCard), estCard);
    const estSec = app2.run('routeMemory.candidatesFor(' + JSON.stringify(ROAD[0]) + ', ' + JSON.stringify(END0) + ', []).find(c => /TEST DATA est/.test(c.name)).sec');
    check('the card’s headline time is the same estimate (45 min), not a guess from the distance', estSec === 2700, estSec);
    // a TEST DATA route is labelled as test data, never as a recording, and is never shared
    check('test route in the list: "Test route (not recorded)" and "Added <date>", not "Personally recorded" or "recorded"', /Test route \(not recorded\)/.test(estItem) && /Added \d{1,2} [A-Z][a-z]{2} \d{4}/.test(estItem) && !/Personally recorded/.test(estItem) && !/recorded \d/i.test(estItem), estItem);
    check('test route card: "Test route (not recorded)" chip, not "Personally recorded"', /Test route \(not recorded\)/.test(estCard) && !/Personally recorded/.test(estCard), estCard);
    const estBtns = [...([...app2.d.querySelectorAll('.rm-item')].find(e => /TEST DATA est/.test(e.textContent)) || app2.d).querySelectorAll('button')].map(b => b.textContent);
    check('a test route has no Share button (still Show on map, Use for a trip, Delete)', !estBtns.includes('Share') && estBtns.includes('Show on map') && estBtns.includes('Use for a trip') && estBtns.includes('Delete'), estBtns);
    app2.run("routeMemory.openShare('est1')"); await sleep(20);
    check('sharing a test route is refused with a reason', /Test routes can’t be shared/.test(txt(app2.$('rm-toast'))) && app2.$('rm-share').hidden, txt(app2.$('rm-toast')));
    // genuine routes never show the test labels: the GPS recording made earlier, and the shared copy
    const ownList = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes')).filter(r => r.origin === 'recorded');
    check('the GPS-recorded route stays "Personally recorded" or "Travelled repeatedly", with its recording date', ownList.length >= 1 && ownList.every(r => !r.testData && ['personal', 'repeated'].includes(RS.status(r, Date.now())) && r.recordedAt > Date.now() - 3600e3), ownList.map(r => [r.name, RS.status(r, Date.now()), !!r.testData]));
    run('routeMemory.open()'); await sleep(50);
    if (!/Recorded \d/.test(txt(d.querySelector('.rm-item')))) openDet(d, /MG Road shortcut/);
    const ownItem = txt([...d.querySelectorAll('.rm-item')].find(e => /MG Road shortcut/.test(e.textContent)));
    check('the recorded route in the list: "Recorded <date>", no "Test route" or "Added"', /Recorded \d{1,2} [A-Z][a-z]{2} \d{4}/.test(ownItem) && /(Personally recorded|Travelled repeatedly)/.test(ownItem) && !/Test route/.test(ownItem) && !/Added \d/.test(ownItem), ownItem);
    run('routeMemory.closeTop()'); await sleep(20);
    openDet(app2.d, /MG Road shortcut/);
    const sharedNow = txt([...app2.d.querySelectorAll('.rm-item')].find(e => /MG Road shortcut/.test(e.textContent)));
    check('the shared copy keeps "Shared with you" (chip and details), no test labels', (sharedNow.match(/Shared with you/g) || []).length >= 2 && /Shared with you · saved \d/.test(sharedNow) && !/Test route/.test(sharedNow) && !/Added \d/.test(sharedNow), sharedNow);
    app2.w.localStorage.setItem('ridersStopSavedRoutes', JSON.stringify(mine2));   // back to the shared copy only
    app2.run('routeMemory.open()'); await sleep(50);

    group = 'manage links';
    $('rm-share') && run("routeMemory.closeTop()");
    $('routes-group').querySelectorAll('button')[0].click(); await sleep(30);
    if (!d.querySelector('.rm-item .rm-details')) openDet(d);
    const views = [...d.querySelectorAll('.rm-link-row button')].filter(b => b.textContent === 'Views');
    check('both links listed with Views and Remove link', views.length === 2 && d.querySelectorAll('.rm-link-row button.danger').length === 2);
    views[views.length - 1].click();   // the first link (list is newest first)
    await until(() => /\d+ views?/.test(txt(d.querySelector('.rm-links'))));
    const rows = txt(d.querySelector('.rm-links'));
    check('owner sees views and the problem report, with its reason', /\d+ views?/.test(rows) && /1 problem report \(Road closed\)/.test(rows), rows);
    const removeBtns = [...d.querySelectorAll('.rm-link-row button.danger')];
    removeBtns[removeBtns.length - 1].click();
    await until(() => JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'))[0].shares.find(s => s.id === shareId).revoked === true);
    list = JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes'));
    const s1 = list[0].shares.find(s => s.id === shareId);
    check('Remove link: marked removed and the key forgotten', s1.revoked === true && !s1.key);
    const page4 = load('route.html', '#' + shareId); await sleep(800);
    check('the removed link no longer opens: "has removed the link"', /has removed the link/.test(txt(page4.$('rp-card'))), txt(page4.$('rp-card')));
    const direct = await fetch(WORKER + '/v1/routes/' + shareId);
    check('the Worker no longer returns the route (410)', direct.status === 410);
    const app3 = load('index.html', '#shared=' + shareId); await sleep(1600);
    check('in the app too: "removed the link"', /removed the link/.test(txt(app3.$('rm-in-body'))));
    run('routeMemory.closeTop && routeMemory.closeTop()'); await sleep(50);
    w.location.hash = '#shared=' + id2; await sleep(900);
    check('a link pasted into an already-open planner opens the preview (hash change)', !$('rm-incoming').hidden && /MG Road shortcut/.test(txt($('rm-in-body'))), txt($('rm-in-body')));
    run('routeMemory.closeIncoming()'); await sleep(50);
    const other = await fetch(WORKER + '/v1/routes/' + id2);
    check('the other link still works', other.status === 200);
    await app2.run('routeMemory.syncShared(true)'); await sleep(200);
    const kept = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes'));
    check('revoked link: the recipient’s saved copy is kept, marked revoked (not deleted)', kept.length === 1 && kept[0].linkState === 'revoked' && kept[0].poly, kept.map(r => r.linkState));
    check('…and they are told the link was removed and the copy kept', /removed the link\. Your copy is kept, marked Revoked \/ Unavailable/.test(txt(app2.$('rm-toast'))), txt(app2.$('rm-toast')));
    app2.run('routeMemory.open()'); await sleep(50);
    const item2 = txt(app2.d.querySelector('.rm-item'));
    check('the list shows "Revoked / Unavailable" and explains it', /Revoked \/ Unavailable/.test(item2) && /removed the link\. Your copy is kept so you can look at it, but it isn’t offered for trips or rides/.test(item2), item2);
    openDet(app2.d);
    const btns2 = [...app2.d.querySelectorAll('.rm-item button')].map(b => b.textContent);
    check('a revoked copy can be viewed and deleted, but not used for a trip, marked passable or reported', btns2.includes('Show on map') && btns2.includes('Delete') && !btns2.includes('Use for a trip') && !btns2.some(b => /passable|available/i.test(b)) && !app2.d.querySelector('.rm-item .rm-report'), btns2);
    app2.run("routeMemory.use(JSON.parse(localStorage.getItem('ridersStopSavedRoutes'))[0].id)"); await sleep(50);
    check('Use for a trip is refused for a revoked copy, with the reason', /removed the link, so it can’t be used for a trip/.test(txt(app2.$('rm-toast'))));
    const ROADEND = { lat: ROAD[ROAD.length - 1].lat, lng: ROAD[ROAD.length - 1].lng };
    check('a revoked copy is never offered next to the map’s routes', app2.run('routeMemory.candidatesFor(' + JSON.stringify(ROAD[0]) + ', ' + JSON.stringify(ROADEND) + ', [])').length === 0);
    app2.run('routeMemory.close()'); await sleep(300);
    // an expired link: marked "Link expired", copy still usable
    const ex = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes'));
    ex.push(Object.assign({}, ex[0], { id: 'exp1', name: 'Expired share', linkState: undefined, sharedFrom: 'E'.repeat(22) }));
    app2.w.localStorage.setItem('ridersStopSavedRoutes', JSON.stringify(ex));
    app2.w.__realFetch = app2.w.__realFetch || app2.w.fetch;
    app2.w.fetch = (u, o) => String(u).includes('/v1/routes/' + 'E'.repeat(22) + '/status') ? Promise.resolve({ ok: false, status: 410, json: async () => ({ error: 'link_expired' }) }) : app2.w.__realFetch(u, o);
    await app2.run('routeMemory.syncShared(true)'); await sleep(200);
    app2.w.fetch = app2.w.__realFetch;
    const exp = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes')).find(r => r.id === 'exp1');
    check('expired link: the copy is kept and marked "Link expired"', exp && exp.linkState === 'expired');
    app2.run('routeMemory.open()'); await sleep(50);
    const expItem = txt([...app2.d.querySelectorAll('.rm-item')].find(e => /Expired share/.test(e.textContent)));
    check('the list shows "Link expired", and the copy can still be used for a trip', /Link expired/.test(expItem) && /Use for a trip/.test(expItem), expItem);
    // the recipient deletes copies themselves
    openDet(app2.d, /Expired share/);
    [...app2.d.querySelectorAll('.rm-item')].find(e => /Expired share/.test(e.textContent)).querySelector('.rm-actions button.danger').click(); await sleep(100);
    check('the recipient can delete a copy by hand', JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes')).length === 1);
    app2.run('routeMemory.close()'); await sleep(300);

    group = 'delete';
    if (!d.querySelector('.rm-item .rm-details')) openDet(d);
    d.querySelector('.rm-item .danger') && [...d.querySelectorAll('.rm-item .rm-actions button.danger')][0].click(); await sleep(600);
    check('deleting the route removes it and its remaining live link', JSON.parse(w.localStorage.getItem('ridersStopSavedRoutes')).length === 0 && (await fetch(WORKER + '/v1/routes/' + id2)).status === 410);
    run("routeMemory.close()");

    group = 'existing behaviour';
    run("liveMaps.refreshRoutes()"); await sleep(400);
    const after3 = [...d.querySelectorAll('.route-card')];
    check('without saved routes: only the map’s routes, smart pick as before', after3.length === 2 && !d.querySelector('.ai-chip.saved') && !!d.querySelector('.rec-badge'), after3.length);
    check('Android Back helper closes route sheets', (() => { run('routeMemory.open()'); const a = run('routeMemory.sheetOpen()'); run('routeMemory.closeTop()'); return a && !run('routeMemory.sheetOpen()'); })());

    group = 'browser fixes (found in real Chrome)';
    run('routeMemory.open()'); await sleep(30);
    check('in a browser, opening a route sheet adds one history entry', w.history.state && w.history.state.rmSheet === true, w.history.state);
    w.history.back(); await sleep(300);
    check('browser Back closes the sheet and stays in the planner', $('rm-saved').hidden && w.location.pathname === '/' && !!w.liveMaps);
    run('routeMemory.open()'); await sleep(30); run('routeMemory.close()'); await sleep(300);
    check('closing a sheet with its button removes the entry it added', !(w.history.state && w.history.state.rmSheet));
    run('routeMemory.open()'); await sleep(30);
    run("routeMemory.openShared('" + 'Q'.repeat(22) + "')"); await sleep(400);   // one sheet straight to another
    check('going from one sheet straight to another keeps the new one open', !$('rm-incoming').hidden && $('rm-saved').hidden && w.history.state && w.history.state.rmSheet === true);
    run('routeMemory.closeIncoming()'); await sleep(300);
    check('the route notice never blocks taps (and sits above the bottom button)', /\.rm-toast\{[^}]*bottom:calc\(var\(--sa-bottom\) \+ 96px\)[^}]*pointer-events:none/.test(read('css/app.css').replace(/\s+/g, ' ').replace(/\{ /g, '{')));
    check('the share page has its own safe-area padding (mobile.css isn’t loaded there)', /\.rp-wrap\{[^}]*env\(safe-area-inset-top, 0px\)/.test(read('route.html')) && !/var\(--sa-top\)/.test(read('route.html')));
    // a demo saved place picked once comes back under Recent: its address must not gain ", Saved place"
    w.localStorage.setItem('ridersStopRecentPlaces', JSON.stringify([{ main: 'Koramangala 5th Block', sub: 'Saved place', lat: 12.9352, lng: 77.6146, state: 'Karnataka', provider: 'saved' }]));
    $('from').value = ''; $('from').focus(); $('from').value = 'Kora'; $('from').dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(50);
    const rec = [...d.querySelectorAll('#from-suggest button.loc-item')].find(b => /Koramangala 5th Block/.test(b.textContent));
    if (rec) rec.click(); await sleep(50);
    check('picking a saved place from Recent fills just its name', rec && $('from').value === 'Koramangala 5th Block', $('from').value);
    // the "Share links" section stays open when the list redraws (e.g. after Views)
    run("routeMemory._links('x', true)");
    check('open "Share links" sections are remembered across redraws', /routeMemory\._links/.test(read('js/route-ui.js')) && /linksOpen\.has\(r\.id\) \? ' open'/.test(read('js/route-ui.js')));

    group = 'page errors';
    [['app', t], ['shared page', page], ['second app', app2]].forEach(([n, x]) => check(n + ': no page errors', !x.errors.length, x.errors.slice(0, 3)));
    check('Worker logs hold no route names, places or link keys', !['MG Road shortcut', 'Cubbon Park', 'Asha'].some(s => wlogs.includes(s)));
  }catch(e){
    console.log('FAIL  [crash] ' + (e && e.stack || e));
    results.push({ ok: false });
  }finally{
    stopWorker();
    try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (SIMULATED GPS along a real road; mocked map; local Worker)`);
  process.exit(failed ? 1 : 0);
})();
