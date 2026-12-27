// Demo saved routes, the Saved Routes list, compact route cards and the map/panel balance (jsdom).
//   node test18.js <path to www>
// What is real and what is simulated here:
//   * the app code, the page, js/demo-routes.js and the Worker code are the real ones; share links
//     go to the real Worker running locally (wrangler dev, local SQLite), nothing deployed
//   * the map (MapLibre) is mocked; the map's own routes are simple simulated lines between the
//     two places (only the saved/demo route matters here). jsdom has no layout, so the panel's
//     real size on phone screens is measured in Chrome instead (see the layout report).
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn, execSync } = require('child_process');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const RS = require(path.join(root, 'js', 'route-memory.js'));
const DEMOS = require(path.join(root, 'js', 'demo-routes.js'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : '(none)';
const WORKER_DIR = path.join(root, '..', 'worker'), WPORT = 8797, WORKER = `http://127.0.0.1:${WPORT}`;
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
    constructor(o){ super(); this.c = { lng: o.center[0], lat: o.center[1] }; this.z = o.zoom; this.sources = {}; this.layers = []; this.touchZoomRotate = { disableRotation(){} }; log.map = this; setTimeout(() => this.fire('load'), 5); }
    addControl(){} addSource(id, s){ const src = { data: s.data, setData(d){ this.data = d; } }; this.sources[id] = src; } getSource(id){ return this.sources[id]; }
    addLayer(l){ this.layers.push(l.id); } getCenter(){ return this.c; } getZoom(){ return this.z; } easeTo(o){ log.ease = o; } fitBounds(b, o){ log.fit = (log.fit || 0) + 1; log.fitPad = o && o.padding; }
    resize(){} remove(){} setStyle(){} queryRenderedFeatures(){ return []; }
  }
  class Marker extends Ev { constructor(o = {}){ super(); this.o = o; this.el = o.element || w.document.createElement('div'); }
    setLngLat(ll){ this.ll = ll; return this; } getLngLat(){ return { lng: this.ll[0], lat: this.ll[1] }; } addTo(){ w.document.body.appendChild(this.el); return this; } remove(){ this.el.remove(); } getElement(){ return this.el; } }
  class LngLatBounds { constructor(a){ this.pts = [a]; } extend(p){ this.pts.push(p); return this; } }
  w.maplibregl = { Map, Marker, LngLatBounds, NavigationControl: class{}, AttributionControl: class{} };
}
// the map's routes between a and z: three SIMULATED lines (bent a little to each side)
function lines(a, z){
  return [0, 1, -1].map(k => {
    const pts = [];
    for (let i = 0; i <= 20; i++){ const f = i / 20, bend = Math.sin(f * Math.PI) * 0.004 * k; pts.push({ lat: a.lat + (z.lat - a.lat) * f + bend, lng: a.lng + (z.lng - a.lng) * f - bend }); }
    const m = RS.pathLength(pts);
    return { summary: { length: m / 1000, time: m / 6 }, legs: [{ shape: RS.encode(pts), maneuvers: [{ street_names: [['Main Road', 'East Road', 'West Road'][(k + 3) % 3]], length: m / 1000 }] }] };
  });
}
function mockFetch(w, log){
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    const method = opts.method || 'GET';
    (log.fetches = log.fetches || []).push(method + ' ' + url.replace(/\?.*/, ''));
    const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    if (url.startsWith(WORKER)){
      if (log.oldWorker && method === 'POST' && /\/v1\/routes$/.test(url) && JSON.parse(opts.body).status === 'demo'){
        log.oldWorkerHit = (log.oldWorkerHit || 0) + 1;
        return json({ error: 'bad_status' }, 400);   // a Worker from before the "demo" status
      }
      const h = Object.assign({}, opts.headers || {}, { Origin: ORIGIN, 'CF-Connecting-IP': log.ip || '198.18.7.1' });
      const r = await fetch(url, { method, headers: h, body: opts.body });
      const body = await r.json().catch(() => ({}));
      if (method === 'POST') (log.posted = log.posted || []).push(JSON.parse(opts.body));
      return { ok: r.ok, status: r.status, json: async () => body };
    }
    if (url.endsWith('/route')){
      const b = JSON.parse(opts.body);
      const [a, z] = b.locations.map(l => ({ lat: l.lat, lng: l.lon }));
      const trips = lines(a, z);
      return json({ trip: trips[0], alternates: trips.slice(1).map(trip => ({ trip })) });
    }
    if (url.endsWith('/trace_route') || url.endsWith('/trace_attributes')){
      const b = JSON.parse(opts.body);
      const pts = b.shape.map(p => ({ lat: p.lat, lng: p.lon })), m = RS.pathLength(pts);
      if (url.endsWith('/trace_route')) return json({ trip: { summary: { length: m / 1000, time: m / 5 }, legs: [{ shape: RS.encode(pts) }] } });
      return json({ edges: [{ road_class: 'secondary', use: 'road', surface: 'paved_smooth', length: m / 1000, lane_count: 2 }], units: 'kilometers' });
    }
    if (url.includes('photon') || url.includes('nominatim')) return json({ features: [] });
    return json({}, 404);
  };
}

const SCRIPTS = ['js/theme.js', 'vendor/capacitor.js', 'js/config.js', 'js/backend.js', 'js/picks.js', 'js/fairness.js', 'js/fairness-demo.js', 'js/app.js', 'js/guide.js', 'js/native.js',
  'js/route-memory.js', 'js/demo-routes.js', 'js/route-ui.js', 'js/maps.js', 'js/route-page.js'];
// storage: localStorage to start with (a "reopen" passes the previous one on)
function load(page, hash, storage){
  const errors = [], log = {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|Could not load link|stylesheet|navigation to another Document/i.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
  const cfg = `window.RIDERS_STOP_CONFIG={map:{enabled:true,searchProxyUrl:${JSON.stringify(WORKER)}},siteUrl:${JSON.stringify(ORIGIN)},region:'IN',defaultCenter:{lat:12.9716,lng:77.5946}}`;
  let html = read(page).replace(/<link rel="stylesheet"[^>]*>/g, '');
  for (const s of SCRIPTS) html = html.replace(`<script src="${s}"></script>`, '<script>' + (s === 'js/config.js' ? cfg : read(s)) + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: ORIGIN + '/' + (page === 'index.html' ? '' : page.replace('.html', '')) + (hash || ''), pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function(){ log.scrolledInto = (log.scrolledInto || 0) + 1; };
      w.matchMedia = () => ({ matches: false, addEventListener(){}, addListener(){} });
      const base = { ridersStopUser: JSON.stringify({ name: 'Asha' }),
        ridersStopProfile: JSON.stringify({ gender: 'none', contacts: [], setupDone: true, name: 'Asha' }),
        ridersStopGuide: JSON.stringify({ plan: 1, vehicle: 1, compare: 1, drivers: 1, arriving: 1, pickup: 1, ride: 1, safety: 1, rate: 1 }) };
      Object.entries(Object.assign(base, storage || {})).forEach(([k, v]) => w.localStorage.setItem(k, v));
      mockLib(w, log); mockFetch(w, log);
      w.confirm = q => { (log.confirms = log.confirms || []).push(q); return log.confirmAnswer !== false; };
      w.prompt = (q, d) => d;
      Object.defineProperty(w.navigator, 'geolocation', { value: { watchPosition: () => 41, clearWatch(){} } });
      w.navigator.share = async data => { log.shared = data; };
    } });
  const w = dom.window, d = w.document;
  const dump = () => { const o = {}; for (let i = 0; i < w.localStorage.length; i++){ const k = w.localStorage.key(i); o[k] = w.localStorage.getItem(k); } return o; };
  return { w, d, errors, log, dump, $: id => d.getElementById(id), run: js => w.eval(js) };
}
const items = d => [...d.querySelectorAll('.rm-item')];
const itemBy = (d, re) => items(d).find(e => re.test(e.textContent));
const btn = (el, label) => el && [...el.querySelectorAll('button')].find(b => b.textContent.trim() === label);

// one personal route of the user's own (recorded), which nothing about demo routes may touch
const P0 = DEMOS[0];
const OWN = { id: 'own1', origin: 'recorded', owner: 'this-phone', name: 'My office run', from: { label: 'Home', lat: 12.9600, lng: 77.6400 }, to: { label: 'Office', lat: 12.9700, lng: 77.6000 },
  poly: RS.encode([{ lat: 12.9600, lng: 77.6400 }, { lat: 12.9650, lng: 77.6200 }, { lat: 12.9700, lng: 77.6000 }]), distanceM: 4600, gpsM: 4600, mapM: 0, gapsFilled: 0, gapsMissing: 0,
  recordedAt: Date.now() - 864e5, vehicle: 'two-wheeler', trips: [{ at: Date.now() - 864e5, travelSec: 840 }], check: null, unavailableUntil: null, unavailableWhy: null, reports: 0, shares: [] };
const OWN_JSON = JSON.stringify([OWN]);

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-t18-'));
  const apps = [];
  try{
    await startWorker(path.join(tmp, 'w'));
    let t = load('index.html', '', { ridersStopSavedRoutes: OWN_JSON }); apps.push(['app', t]);
    let { w, d, $, run, log } = t;
    await sleep(600);
    const store = () => JSON.parse(w.localStorage.getItem('ridersStopDemoRoutes'));
    const own = () => w.localStorage.getItem('ridersStopSavedRoutes');

    // ============================================================ first open
    group = 'demo routes: first open';
    check('3 demo routes are added on first open, in their own storage', store() && store().routes.length === 3 && store().routes.every(r => r.demo === true && r.origin === 'demo'), store());
    check('your own routes are untouched (byte for byte)', own() === OWN_JSON);
    check('demo routes have no recorded trip: only an estimate', store().routes.every(r => r.trips.length === 1 && r.trips[0].estimated === true && !r.recordedAt));
    run('routeMemory.open()'); await sleep(50);
    const groups = [...d.querySelectorAll('#rm-saved-list .rm-group')].map(txt);
    check('the list has "Your routes" first, then "Demo routes"', JSON.stringify(groups) === JSON.stringify(['Your routes', 'Demo routes']), groups);
    check('your route is listed first, then the 3 demo routes', items(d).length === 4 && /My office run/.test(txt(items(d)[0])) && items(d).slice(1).every(e => e.classList.contains('demo')), items(d).map(txt));
    for (const src of DEMOS){
      const e = itemBy(d, new RegExp(src.name.split(' →')[0]));
      const s = txt(e);
      check(`"${src.name}": labelled DEMO ROUTE – NOT PERSONALLY RECORDED, with name, distance, estimate, ends and vehicle`,
        /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(s) && s.includes(src.name) && s.includes(RS.km(src.distanceM) + ' · Estimated travel time: ' + RS.mins(src.estSec) + ' (demo route)')
        && s.includes(src.from.label + ' → ' + src.to.label) && s.includes(RS.VEHICLE_CLASSES[src.vehicle].label), s);
      check(`"${src.name}": never "You took", "Recorded travel time" or "Personally recorded"`, !/You took|Recorded travel time|Personally recorded|recorded \d/i.test(s.replace(/NOT PERSONALLY RECORDED/, '')), s);
      check(`"${src.name}": four actions: Use for a trip, Show on map, Share, Details`, JSON.stringify([...e.querySelectorAll('.rm-main-actions button')].map(b => b.textContent)) === JSON.stringify(['Use for a trip', 'Show on map', 'Share', 'Details']));
    }
    btn(itemBy(d, /Indiranagar/), 'Details').click(); await sleep(20);
    const det = txt(itemBy(d, /Indiranagar/));
    check('Details: the description, "Nobody recorded this trip" (once), Check on the map and Remove demo route; no Rename', det.includes(P0.description) && (det.match(/Nobody recorded this trip/g) || []).length === 1 && /Check on the map/.test(det) && /Remove demo route/.test(det) && !/Rename/.test(det), det);
    btn(itemBy(d, /Indiranagar/), 'Less').click(); await sleep(20);
    check('Less closes the details again', !itemBy(d, /Indiranagar/).querySelector('.rm-details'));

    group = 'demo routes: reopening the app';
    const before = t.dump();
    let t2 = load('index.html', '', before); apps.push(['reopened app', t2]); await sleep(500);
    const st2 = JSON.parse(t2.w.localStorage.getItem('ridersStopDemoRoutes'));
    check('reopening the app adds no duplicates (still 3, same ids)', st2.routes.length === 3 && new Set(st2.routes.map(r => r.id)).size === 3);
    check('reopening changes neither the demo store nor your routes', t2.w.localStorage.getItem('ridersStopDemoRoutes') === before.ridersStopDemoRoutes && t2.w.localStorage.getItem('ridersStopSavedRoutes') === OWN_JSON);
    t2.run('routeMemory.open()'); await sleep(30);
    check('the reopened list shows 4 routes (1 yours + 3 demo)', items(t2.d).length === 4);

    // ============================================================ preview, details, comparison
    group = 'demo routes: preview and comparison';
    const fits = log.fit || 0;
    btn(itemBy(d, /Koramangala/), 'Show on map').click(); await sleep(30);
    const ov = () => (log.map.getSource('rs-overlay') && log.map.getSource('rs-overlay').data.features) || [];
    check('Show on map draws the demo route, and the list stays open', ov().some(f => f.properties.set === 'saved' && f.geometry.coordinates.length > 20) && !$('rm-saved').hidden, ov().length);
    check('the shown route is highlighted in the list and fitted on the map', itemBy(d, /Koramangala/).classList.contains('showing') && (log.fit || 0) > fits);
    check('no message pops up over the list (the highlighted route says which one is shown)', !/Showing/.test(txt($('rm-toast'))) || $('rm-toast').hidden, txt($('rm-toast')));
    check('the map dimmed only lightly behind the list', $('rm-scrim').classList.contains('light'));
    btn(itemBy(d, /Koramangala/), 'Use for a trip').click(); await sleep(900);
    check('Use for a trip: the list closes and pickup and drop are the demo route’s ends', $('rm-saved').hidden && /Sony World Signal/.test($('from').value) && /HSR Layout/.test($('to').value), [$('from').value, $('to').value]);
    let cards = [...d.querySelectorAll('#route-list .route-card')];
    const demoCard = cards.find(c => /Koramangala → HSR Layout/.test(c.textContent));
    check('the demo route is offered next to the 3 map routes', cards.length === 4 && !!demoCard, cards.map(c => txt(c.querySelector('.route-name'))));
    check('…labelled "Demo saved route" and, compact, "Demo route, not personally recorded"', demoCard && /Demo saved route/.test(txt(demoCard)) && /Demo route, not personally recorded/.test(txt(demoCard)) && demoCard.classList.contains('compact'), txt(demoCard));
    check('the demo route is not selected for you and is never the Smart pick', demoCard.getAttribute('aria-checked') === 'false' && !demoCard.querySelector('.rec-badge'));
    demoCard.querySelector('.rc-expand').click(); await sleep(30);
    const full = [...d.querySelectorAll('#route-list .route-card')].find(c => /Koramangala → HSR Layout/.test(c.textContent));
    const fs1 = txt(full);
    check('Details on the card: DEMO ROUTE label, the estimate "(demo route)", a comparison, never "You took"', /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(fs1) && /Estimated travel time: \d+ min \(demo route\)/.test(fs1) && /(faster|slower) than|About the same time/.test(fs1) && !/You took|Personally recorded/.test(fs1), fs1);

    // ============================================================ compact route cards
    group = 'compact route cards';
    cards = [...d.querySelectorAll('#route-list .route-card')];
    const sel = cards.find(c => c.getAttribute('aria-checked') === 'true');
    check('the selected route shows its full safety details (lighting, people, reviews), no Details button', sel && !sel.classList.contains('compact') && !!sel.querySelector('.safety-row') && !!sel.querySelector('details.rc-more') && !sel.querySelector('.rc-expand'));
    const others = cards.filter(c => c !== sel && !/Koramangala → HSR Layout/.test(c.textContent));
    check('other map routes are compact: name, time, distance, fare, badges, one summary line and Details', others.length === 2 && others.every(c => c.classList.contains('compact') && c.querySelector('.rc-brief') && c.querySelector('.rc-expand') && c.querySelector('.rc-meta') && c.querySelector('.rc-fare') && !c.querySelector('.safety-row')), others.map(txt));
    others[0].querySelector('.rc-expand').click(); await sleep(20);
    let o0 = d.querySelector(`#route-list .route-card[data-id="${others[0].dataset.id}"]`);
    check('Details opens a compact card in place, without selecting it', !o0.classList.contains('compact') && o0.getAttribute('aria-checked') === 'false' && /Fewer details/.test(txt(o0)));
    o0.querySelector('.rc-expand').click(); await sleep(20);
    o0 = d.querySelector(`#route-list .route-card[data-id="${others[0].dataset.id}"]`);
    check('"Fewer details" makes it compact again', o0.classList.contains('compact'));
    const scrolls = log.scrolledInto || 0;
    o0.click(); await sleep(30);
    o0 = d.querySelector(`#route-list .route-card[data-id="${others[0].dataset.id}"]`);
    const oldSel = d.querySelector(`#route-list .route-card[data-id="${sel.dataset.id}"]`);
    check('selecting another route: it shows the full details, and the one before becomes compact', o0.getAttribute('aria-checked') === 'true' && !o0.classList.contains('compact') && oldSel.classList.contains('compact'));
    check('only the "Route options" are tappable radios; the Details button stays a separate control', d.querySelectorAll('#route-list [role="radio"]').length === cards.length && [...d.querySelectorAll('.rc-expand')].every(b => b.tagName === 'BUTTON'));
    check('the newly selected card is scrolled into view only on the Pick a route step', (log.scrolledInto || 0) === scrolls);   // still on Plan here

    // ============================================================ panel size on the map steps
    group = 'map and panel';
    const steps = run('WIZARD_STEPS');
    const at = s => { run(`showStep(${steps.indexOf(s)})`); };
    at('plan'); await sleep(150);
    check('Plan: no "Show more" button (the panel fits its content), Tap map bar shown', $('sheet-toggle').hidden && !$('map-tap-row').hidden);
    for (const s of ['vehicle', 'compare', 'drivers']){
      at(s); await sleep(150);
      check(`${s}: the panel is limited (data-step="${s}"), "Show more" is offered, the Tap map bar is hidden`, $('sheet').dataset.step === s && !$('sheet-toggle').hidden && $('sheet-toggle').getAttribute('aria-expanded') === 'false' && $('map-tap-row').hidden);
    }
    at('compare'); await sleep(150);
    $('sheet-toggle').click(); await sleep(20);
    check('"Show more" expands the panel and says "Show the map"', $('sheet').classList.contains('expanded') && $('sheet-toggle').getAttribute('aria-expanded') === 'true' && /Show the map/.test(txt($('sheet-toggle'))));
    $('sheet-toggle').click(); await sleep(20);
    check('"Show the map" brings it back to the balanced size', !$('sheet').classList.contains('expanded') && /Show more/.test(txt($('sheet-toggle'))));
    $('sheet-toggle').click(); at('drivers'); await sleep(150);
    check('each new step starts balanced again', !$('sheet').classList.contains('expanded') && $('sheet-toggle').getAttribute('aria-expanded') === 'false');
    at('compare'); await sleep(50);
    const s2 = log.scrolledInto || 0;
    [...d.querySelectorAll('#route-list .route-card')].find(c => c.getAttribute('aria-checked') === 'false' && !/Koramangala → HSR/.test(c.textContent)).click(); await sleep(30);
    check('on Pick a route, a newly selected card is scrolled into view in the panel', (log.scrolledInto || 0) > s2);
    const css = read('css/app.css');
    check('css: the panel limit covers vehicle, routes, drivers, captain and ride, with a minimum and a cap', /\.sheet\[data-step="vehicle"\][\s\S]*\.sheet\[data-step="ride"\]\{\s*max-height:min\(max\(40%, min\(300px, 60%\)\)/.test(css));
    check('css: expanded panel goes back to the full height; tablets keep the side panel', /\.sheet\.expanded\[data-step\]\{ max-height:calc\(100% - var\(--sa-top\) - 132px\); \}/.test(css) && /@media \(min-width:760px\)\{ \.sheet-toggle\{ display:none !important; \} \}/.test(css));
    check('the map re-fits the route when the panel’s height settles (refit exported, called from the panel watcher)', run('typeof liveMaps.refit') === 'function' && /liveMaps\.refit\(\)/.test(read('js/app.js')));
    at('plan'); await sleep(100);

    // ============================================================ sharing a demo route
    group = 'sharing a demo route';
    run('routeMemory.open()'); await sleep(30);
    btn(itemBy(d, /Jayanagar/), 'Share').click(); await sleep(30);
    check('the share sheet says it is a demo route, and the title starts with "DEMO ROUTE –"', !$('rm-share-demo').hidden && /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(txt($('rm-share-demo'))) && /^DEMO ROUTE – Jayanagar/.test(txt($('rm-share-title'))), txt($('rm-share-title')));
    check('the usual safeguards stay: anyone-with-the-link warning, hide ends on, link expiry offered (1 day by default for a demo)', /Anyone with the link can see this route/.test(txt($('rm-share'))) && $('rm-share-hide').checked && $('rm-share-expiry').value === '1');
    $('rm-share-create').click(); await sleep(700);
    const link = $('rm-share-result').querySelector('.rm-link') && $('rm-share-result').querySelector('.rm-link').value;
    const sid = link && link.split('#')[1];
    check('a link is created on the (local) Worker', /\/route#[A-Za-z0-9_-]{22}$/.test(link || ''), txt($('rm-share-result')));
    const sent = (log.posted || []).slice(-1)[0] || {};
    check('what was sent: status "demo", "DEMO ROUTE –" name, no recorded time or month, ends hidden', sent.status === 'demo' && /^DEMO ROUTE – /.test(sent.name) && sent.travelSec === null && sent.recordedMonth === null && sent.endsHidden === true, sent);
    const rec = await (await fetch(WORKER + '/v1/routes/' + sid)).json();
    check('the Worker keeps it as a demo: status "demo" and the DEMO ROUTE name', rec.route && rec.route.status === 'demo' && /^DEMO ROUTE – /.test(rec.route.name), rec.route);
    const days = (Date.parse(rec.expiresAt) - Date.now()) / 864e5;
    check('the link expires in 1 day', days > 0.9 && days < 1.1, days);
    btn($('rm-share-result'), 'Share…').click(); await sleep(30);
    check('the message starts with "DEMO ROUTE – NOT PERSONALLY RECORDED" and never says "Personally recorded"', log.shared && /^DEMO ROUTE – NOT PERSONALLY RECORDED\n/.test(log.shared.text) && !/Status: Personally recorded|Recorded travel time/.test(log.shared.text), log.shared && log.shared.text);
    check('the link is kept with the demo route (demo storage), not in your routes', store().routes.find(r => r.id === 'demo-jayanagar-lalbagh').shares.length === 1 && own() === OWN_JSON);

    group = 'the recipient';
    const page = load('route.html', '#' + sid); apps.push(['shared page', page]); await sleep(900);
    const pg = txt(page.$('rp-card'));
    check('the web page says DEMO ROUTE – NOT PERSONALLY RECORDED and that nobody recorded it', /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(pg) && /Nobody recorded this trip/.test(pg) && !/Personally recorded|recorded time|Recorded 20/.test(pg.replace(/NOT PERSONALLY RECORDED/g, '')), pg);
    const app2 = load('index.html', '#shared=' + sid); apps.push(['second app', app2]); await sleep(1600);
    const inc = txt(app2.$('rm-in-body'));
    check('the app’s preview says DEMO ROUTE – NOT PERSONALLY RECORDED', /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(inc) && /Nobody recorded this trip/.test(inc) && !/Shared with you/.test(inc), inc);
    btn(app2.$('rm-in-body'), 'Save to my routes').click(); await sleep(300);
    const copy = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes'))[0];
    check('the saved copy stays a demo (status "demo"), shared, with an estimate only', copy && copy.demo === true && copy.origin === 'shared' && RS.status(copy, Date.now()) === 'demo' && copy.trips.every(x => x.estimated), copy);
    app2.run('routeMemory.open()'); await sleep(50);
    const copyItem = itemBy(app2.d, /DEMO ROUTE – Jayanagar/);
    check('in the recipient’s list: labelled as a demo, no Share button', copyItem && /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(txt(copyItem)) && !btn(copyItem, 'Share'), txt(copyItem));
    btn(copyItem, 'Details').click(); await sleep(20);
    check('the recipient deletes it with "Delete" (it isn’t one of their own demo routes)', !!btn(itemBy(app2.d, /DEMO ROUTE – Jayanagar/), 'Delete') && !btn(itemBy(app2.d, /DEMO ROUTE – Jayanagar/), 'Remove demo route'));

    group = 'older Worker';
    log.oldWorker = true;
    run('routeMemory.closeTop()'); await sleep(20);
    run('routeMemory.open()'); await sleep(30);
    btn(itemBy(d, /Indiranagar/), 'Share').click(); await sleep(30);
    $('rm-share-create').click(); await sleep(800);
    const link2 = $('rm-share-result').querySelector('.rm-link') && $('rm-share-result').querySelector('.rm-link').value;
    const sid2 = link2 && link2.split('#')[1];
    log.oldWorker = false;
    const rec2 = sid2 && await (await fetch(WORKER + '/v1/routes/' + sid2)).json();
    check('a Worker without the "demo" status: the app retries once, keeping the "DEMO ROUTE –" name', log.oldWorkerHit === 1 && rec2 && rec2.route.status === 'personal' && /^DEMO ROUTE – Indiranagar/.test(rec2.route.name), rec2 && rec2.route);
    const page2 = load('route.html', '#' + sid2); apps.push(['shared page 2', page2]); await sleep(900);
    check('…and its page still says DEMO ROUTE – NOT PERSONALLY RECORDED, not "Personally recorded"', /DEMO ROUTE – NOT PERSONALLY RECORDED/.test(txt(page2.$('rp-card'))) && !/Personally recorded/.test(txt(page2.$('rp-card')).replace(/NOT PERSONALLY RECORDED/g, '')), txt(page2.$('rp-card')));

    group = 'removing a demo link';
    run('routeMemory.closeTop()'); await sleep(20);
    run('routeMemory.open()'); await sleep(30);
    btn(itemBy(d, /Jayanagar/), 'Details').click(); await sleep(20);
    const rm = [...itemBy(d, /Jayanagar/).querySelectorAll('.rm-link-row button.danger')][0];
    rm.click(); await sleep(500);
    check('Remove link deletes the demo link from the server (410)', (await fetch(WORKER + '/v1/routes/' + sid)).status === 410);
    await app2.run('routeMemory.syncShared(true)'); await sleep(200);
    const kept = JSON.parse(app2.w.localStorage.getItem('ridersStopSavedRoutes'))[0];
    check('the recipient’s copy is kept and marked revoked, still a demo', kept.linkState === 'revoked' && kept.demo === true);

    // ============================================================ removing and hiding demo routes
    group = 'remove and hide';
    btn(itemBy(d, /Indiranagar/), 'Details').click(); await sleep(20);
    btn(itemBy(d, /Indiranagar/), 'Remove demo route').click(); await sleep(400);
    check('the confirmation says your own routes aren’t affected and its link is removed too', /Your own routes aren’t affected/.test(log.confirms.slice(-1)[0]) && /share links will be removed/.test(log.confirms.slice(-1)[0]), log.confirms.slice(-1)[0]);
    check('Remove demo route: only that demo goes; your routes are untouched', store().routes.length === 2 && !store().routes.some(r => r.id === 'demo-indiranagar-mg-road') && store().removed.includes('demo-indiranagar-mg-road') && own() === OWN_JSON);
    check('…and its live link was removed from the server', (await fetch(WORKER + '/v1/routes/' + sid2)).status === 410);
    const t3 = load('index.html', '', t.dump()); apps.push(['reopened app 2', t3]); await sleep(500);
    check('reopening the app doesn’t bring a removed demo back', JSON.parse(t3.w.localStorage.getItem('ridersStopDemoRoutes')).routes.length === 2);
    log.confirms = [];
    run('routeMemory.hideDemos()'); await sleep(50);
    check('Hide demo routes: none listed, "Demo routes are hidden" with a Show button; your route still listed', items(d).length === 1 && /My office run/.test(txt(items(d)[0])) && /Demo routes are hidden/.test(txt($('rm-saved-list'))) && !!btn($('rm-saved-list'), 'Show demo routes'), txt($('rm-saved-list')));
    check('hidden demo routes are never offered for a trip', run(`routeMemory.candidatesFor(${JSON.stringify(DEMOS[1].from)}, ${JSON.stringify(DEMOS[1].to)}, []).length`) === 0);
    check('your routes are untouched by hiding', own() === OWN_JSON);
    const t4 = load('index.html', '', t.dump()); apps.push(['reopened app 3', t4]); await sleep(500);
    t4.run('routeMemory.open()'); await sleep(30);
    check('reopening the app keeps them hidden', items(t4.d).length === 1);
    btn($('rm-saved-list'), 'Show demo routes').click(); await sleep(50);
    check('Show demo routes: all 3 back, once each (no duplicates)', store().routes.length === 3 && new Set(store().routes.map(r => r.id)).size === 3 && !store().hidden && items(d).length === 4);
    check('your routes are still untouched', own() === OWN_JSON);

    group = 'never a recording';
    const src = read('js/route-ui.js');
    check('a new recording is only ever added to your own routes, never to a demo route', /function findSimilar[\s\S]{0,200}return loadPersonal\(\)\.find/.test(src) && /const list = loadPersonal\(\); list\.unshift\(route\);\s*if \(!savePersonal\(list\)\) return;/.test(src));
    check('demo routes can’t be renamed', !btn(itemBy(d, /Koramangala/), 'Rename') && /if \(!r \|\| RS\.isDemo\(r\)\) return;/.test(src));
    const tampered = JSON.stringify([Object.assign({}, OWN, { id: 'x', origin: 'demo', demo: true })]);
    w.localStorage.setItem('ridersStopSavedRoutes', tampered);
    check('a "demo" entry in your own storage is ignored, never shown as a demo or as yours', !run('routeMemory._loadPersonal()').some(r => r.id === 'x') && !run('routeMemory._load()').some(r => r.id === 'x'));
    w.localStorage.setItem('ridersStopSavedRoutes', OWN_JSON);

    group = 'page errors';
    apps.forEach(([n, x]) => check(n + ': no page errors', !x.errors.length, x.errors.slice(0, 3)));
    check('Worker logs hold no route names or places', !['Jayanagar', 'Indiranagar', 'Koramangala', 'Asha'].some(s => wlogs.includes(s)));
  }catch(e){
    console.log('FAIL  [crash] ' + (e && e.stack || e));
    results.push({ ok: false });
  }finally{
    stopWorker();
    try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (demo data; mocked map; local Worker)`);
  process.exit(failed ? 1 : 0);
})();
