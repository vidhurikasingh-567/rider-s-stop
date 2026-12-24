// App-side place search (www/js/maps.js) with a SIMULATED search Worker, SIMULATED Photon and
// SIMULATED network. MapLibre is mocked (no WebGL in jsdom). Nothing real is called.
//   node test11.js <path to www>
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const PROXY = 'https://proxy.test';

const results = [];
let group = '';
function check(name, ok, detail){
  results.push({ group, name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail) : ''}`);
}

function enc6(pts){
  let out = '', pl = 0, pg = 0;
  const e = v => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20){ s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  pts.forEach(([lat, lng]) => { const a = Math.round(lat * 1e6), b = Math.round(lng * 1e6); out += e(a - pl) + e(b - pg); pl = a; pg = b; });
  return out;
}
const shape = (n, lat) => enc6(Array.from({ length: n }, (_, i) => [lat + i * 0.01, 77.2 - i * 0.01]));

function mockLib(w, log){
  class Ev { constructor(){ this._l = {}; } on(e, f){ (this._l[e] = this._l[e] || []).push(f); return this; } once(e, f){ return this.on(e, f); } fire(e, a){ (this._l[e] || []).forEach(f => f(a)); } }
  class Map extends Ev {
    constructor(o){ super(); this.c = { lng: o.center[0], lat: o.center[1] }; this.sources = {}; this.touchZoomRotate = { disableRotation(){} }; setTimeout(() => this.fire('load'), 5); }
    addControl(){} addSource(id, s){ this.sources[id] = { data: s.data, setData(d){ this.data = d; } }; }
    getSource(id){ return this.sources[id]; } addLayer(){}
    getCenter(){ return this.c; } getZoom(){ return 12; } easeTo(){} fitBounds(){} resize(){} remove(){}
    queryRenderedFeatures(){ return []; } setStyle(){}
  }
  class Marker extends Ev { constructor(o = {}){ super(); this.o = o; this.el = o.element || w.document.createElement('div'); (log.markers = log.markers || []).push(this); }
    setLngLat(ll){ this.ll = ll; return this; } getLngLat(){ return { lng: this.ll[0], lat: this.ll[1] }; } addTo(){ w.document.body.appendChild(this.el); return this; } remove(){ this.el.remove(); } getElement(){ return this.el; } }
  class LngLatBounds { constructor(a, b){ this.pts = [a, b]; } extend(p){ this.pts.push(p); return this; } }
  w.maplibregl = { Map, Marker, LngLatBounds, NavigationControl: class {}, AttributionControl: class {} };
}

// simulated Worker answers (approximate real coordinates)
const DELHI = [
  { id: 'kb', name: 'Karol Bagh', locality: 'Karol Bagh', city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6519, lon: 77.1909 },
  { id: 'kbm', name: 'Karol Bagh Metro Station', locality: 'Karol Bagh', city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6440, lon: 77.1886 },
  { id: 'pn', name: 'Patel Nagar', locality: 'Patel Nagar', city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6527, lon: 77.1618 },
  { id: 'av', name: 'Anand Vihar', locality: 'Anand Vihar', city: 'Delhi', state: 'Delhi', country: 'India', lat: 28.6469, lon: 77.3159 },
  { id: 'ig', name: 'IGDTUW', locality: 'Kashmere Gate', city: 'Delhi', state: 'Delhi', country: 'India', lat: 28.6648, lon: 77.2322 },
];
const compact = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const proxyMatch = text => { const t = compact(text.split(',')[0]); return DELHI.filter(p => compact(p.name).includes(t) || compact(p.name).replace(/h/g, '').includes(t.replace(/h/g, ''))); };

function mockFetch(w, log){
  w.fetch = async (url, opts = {}) => {
    url = String(url);
    const json = (body, status = 200, headers = {}) => ({ ok: status < 300, status, json: async () => body, headers: { get: k => headers[k] || headers[k.toLowerCase()] || null } });
    const hang = () => new Promise((res, rej) => { if (opts.signal) opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
    if (url.startsWith(PROXY)){
      const body = JSON.parse(opts.body);
      (log.proxy = log.proxy || []).push({ url, method: opts.method, body, headers: opts.headers || {}, credentials: opts.credentials });
      const m = log.proxyMode || 'ok';
      if (m === 'network') throw new TypeError('Failed to fetch');
      if (m === 'hang') return hang();
      if (m === '401') return json({ error: 'invalid_token' }, 401);
      if (m === '403') return json({ error: 'origin_not_allowed' }, 403);
      if (m === '429') return json({ error: 'daily_limit' }, 429, { 'Retry-After': '1800' });
      if (m === '500') return json({ error: 'provider_error' }, 502);
      if (m === 'empty') return json({ source: 'geoapify', results: [] });
      if (log.proxyDelay && log.proxyDelay[body.text]){ await new Promise(r => setTimeout(r, log.proxyDelay[body.text])); if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
      if (log.proxyLine2) return json({ results: [
        { id: 'a', name: 'Patel Nagar', line2: 'Patel Road, Patel Nagar, Delhi, Delhi, India', locality: 'Patel Nagar', city: 'Delhi', state: 'Delhi', country: 'India', lat: 28.645013, lon: 77.169282 },
        { id: 'b', name: 'Patel Nagar', line2: 'Shadipur Main Road, Patel Nagar, Delhi, Delhi, India', locality: 'Patel Nagar', city: 'Delhi', state: 'Delhi', country: 'India', lat: 28.659809, lon: 77.156957 },
        { id: 'c', name: 'Patel Nagar', locality: 'Patel Nagar', city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.64962, lon: 77.164364 } ] });
      const r = proxyMatch(body.text);
      return json({ source: 'geoapify', attribution: 'Powered by Geoapify · © OpenStreetMap contributors', results: r.concat(r.slice(0, 1)) });   // includes a duplicate
    }
    if (url.includes('/api/?')){
      (log.photon = log.photon || []).push(url);
      if (log.photonMode === 'down') throw new TypeError('Failed to fetch');
      const q = decodeURIComponent(url.replace(/^.*[?&]q=([^&]*).*$/, '$1'));
      return json({ features: proxyMatch(q).map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon + 0.0003, p.lat + 0.0003] }, properties: { name: p.name, locality: p.locality, city: p.city, state: 'Delhi', countrycode: 'IN' } })) });
    }
    if (url.includes('nominatim')){ (log.nominatim = log.nominatim || []).push(url); if (log.photonMode === 'down') throw new TypeError('Failed to fetch'); return json([]); }
    if (url.includes('/reverse?')) return json({ features: [] });
    if (url.endsWith('/route')){
      const body = JSON.parse(opts.body); (log.routes = log.routes || []).push(body);
      const trip = (km, min, lat) => ({ summary: { length: km, time: min * 60 }, legs: [{ shape: shape(5, lat), maneuvers: [{ street_names: ['Pusa Road'], length: km }] }] });
      return json({ trip: trip(5.1, 18, 28.64), alternates: [] });
    }
    return json({}, 404);
  };
}

function load({ proxy = PROXY, gps = false, offline = false, seed = {}, state = 'Delhi' } = {}){
  const errors = [], log = {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|Could not load link|stylesheet|navigation/i.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
  const mapCfg = { enabled: true }; if (proxy) mapCfg.searchProxyUrl = proxy;
  const html = read('index.html')
    .replace(/<link rel="stylesheet"[^>]*>/g, '')
    .replace('<script src="js/theme.js"></script>', '<script>' + read('js/theme.js') + '</script>')
    .replace('<script src="vendor/capacitor.js"></script>', '<script>' + read('vendor/capacitor.js') + '</script>')
    .replace('<script src="js/config.js"></script>', `<script>window.RIDERS_STOP_CONFIG={map:${JSON.stringify(mapCfg)},region:'IN',defaultCenter:{lat:12.9716,lng:77.5946}}</script>`)
    .replace('<script src="js/backend.js"></script>', '<script>' + read('js/backend.js') + '</script>')
    .replace('<script src="js/picks.js"></script>', '<script>' + read('js/picks.js') + '</script>').replace('<script src="js/guide.js"></script>', '<script>' + read('js/guide.js') + '</script>').replace('<script src="js/app.js"></script>', '<script>' + read('js/app.js') + '</script>')
    .replace('<script src="js/native.js"></script>', '<script>' + read('js/native.js') + '</script>')
    .replace('<script src="js/maps.js"></script>', '<script>' + read('js/maps.js') + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: 'http://localhost:8080/', pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {};
      w.localStorage.setItem('ridersStopState', state);
      for (const [k, v] of Object.entries(seed)) w.localStorage.setItem(k, v);
      mockLib(w, log); mockFetch(w, log);
      Object.defineProperty(w.navigator, 'onLine', { get: () => !log.offline, configurable: true });
      log.offline = offline;
      Object.defineProperty(w.navigator, 'permissions', { value: { query: async () => ({ state: gps ? 'granted' : 'prompt' }) } });
      Object.defineProperty(w.navigator, 'geolocation', { value: { watchPosition: ok => { setTimeout(() => ok({ coords: { latitude: 28.651234, longitude: 77.190987, accuracy: 12 } }), 10); return 7; }, clearWatch: () => {} } });
    } });
  return { w: dom.window, d: dom.window.document, errors, log };
}

const box = (t, id = 'from') => t.d.getElementById(id + '-suggest');
const boxText = (t, id) => box(t, id).textContent.replace(/\s+/g, ' ').trim();
const items = (t, id) => [...box(t, id).querySelectorAll('button.loc-item')];
async function type(t, text, id = 'from', wait = 480){
  const el = t.d.getElementById(id);
  el.focus(); el.value = text; el.dispatchEvent(new t.w.Event('input'));
  if (wait) await tick(wait);
}
const status = t => t.d.getElementById('map-status').hidden ? '' : t.d.getElementById('map-status').textContent;

(async () => {
  // ================================================== Worker (simulated) as the main search
  group = 'typing';
  let t = load(); await tick(200);
  const base = () => (t.log.proxy || []).length;
  let n0 = base();
  await type(t, 'K', 'from', 480);
  check('1 character → no online request', base() === n0);
  n0 = base();
  for (const s of ['Ka', 'Kar', 'Karo', 'Karol']){ await type(t, s, 'from', 80); }
  check('loading line shown while waiting', box(t).querySelector('.loc-loading') && /Searching/.test(boxText(t)), boxText(t));
  await tick(480);
  check('fast typing → one request (400 ms pause), for the latest text', base() - n0 === 1 && t.log.proxy[t.log.proxy.length - 1].body.text === 'Karol', (t.log.proxy || []).slice(n0).map(p => p.body.text));

  group = 'results';
  await type(t, 'Karol Bagh, New Delhi');
  let last = t.log.proxy[t.log.proxy.length - 1];
  check('request is POST to the Worker, no cookies', last.method === 'POST' && last.url === PROXY + '/v1/autocomplete' && last.credentials === 'omit');
  check('request carries text + Delhi box only (no location without permission)', last.body.text === 'Karol Bagh' && last.body.bbox === '76.63,28.20,77.55,29.09' && last.body.lat === undefined, last.body);
  check('demo sign-in sends no token (not treated as authenticated)', !last.headers.Authorization);
  let it = items(t);
  check('suggestions shown below the box', box(t).classList.contains('show') && it.length > 0);
  check('first suggestion is Karol Bagh with area, city, state, country', /Karol Bagh/.test(it[0].querySelector('.loc-main').textContent) && /New Delhi, Delhi, India/.test(it[0].querySelector('.loc-sub').textContent), it[0] && it[0].textContent);
  check('duplicates removed', new Set(it.map(b => b.textContent)).size === it.length, it.map(b => b.textContent));
  check('at most 5 live suggestions', it.length <= 5);
  check('Geoapify attribution shown', /Powered by Geoapify/.test(boxText(t)));

  for (const [q, want] of [['Karol Bagh Metro Station', 'Karol Bagh Metro Station'], ['Patel Nagar', 'Patel Nagar'], ['Anand Vihar', 'Anand Vihar'], ['IGDTUW, Delhi', 'IGDTUW'], ['karol bag', 'Karol Bagh'], ['patel nag', 'Patel Nagar']]){
    await type(t, q);
    check(`"${q}" → ${want} (simulated Worker data)`, items(t).some(b => b.querySelector('.loc-main').textContent.startsWith(want)), boxText(t));
  }

  group = 'select';
  await type(t, 'Karol Bagh Metro Station');
  const nRoutes = (t.log.routes || []).length;
  items(t)[0].click(); await tick(300);
  const from = t.d.getElementById('from');
  const mk = t.log.markers.find(m => m.o.color && m.ll && Math.abs(m.ll[1] - 28.6440) < 1e-9);
  check('box shows the picked place', /^Karol Bagh Metro Station/.test(from.value), from.value);
  check('marker at the exact coordinates (28.6440, 77.1886)', mk && mk.ll[0] === 77.1886 && mk.ll[1] === 28.6440, t.log.markers.map(m => m.ll));
  await type(t, 'Anand Vihar', 'to'); items(t, 'to')[0].click(); await tick(400);
  const rr = (t.log.routes || []).slice(-1)[0];
  check('routes use the exact picked points', rr && rr.locations[0].lat === 28.6440 && rr.locations[0].lon === 77.1886 && rr.locations[1].lat === 28.6469 && rr.locations[1].lon === 77.3159, rr && rr.locations);
  check('route cards drawn after picking', (t.log.routes || []).length > nRoutes && t.d.querySelectorAll('.route-name').length > 0);
  const recent = JSON.parse(t.w.localStorage.getItem('ridersStopRecentPlaces') || '[]');
  check('picked places saved as recent (name, point, data source only)', recent.length === 2 && Object.keys(recent[0]).sort().join() === 'lat,lng,main,provider,state,sub', recent);

  group = 'city suffix';
  for (const [typed, sent] of [['Karol Bagh, New Delhi', 'Karol Bagh'], ['IGDTUW, Delhi', 'IGDTUW'], ['Karol Bagh, New Delhi, India', 'Karol Bagh'], ['karol bagh , new  delhi', 'karol bagh'], ['Karol Bagh, Mumbai', 'Karol Bagh, Mumbai'], ['Delhi', 'Delhi'], ['New Delhi Railway Station', 'New Delhi Railway Station'], ['Patel Nagar', 'Patel Nagar']]){
    const c = JSON.parse(t.w.localStorage.getItem('ridersStopSearchCache') || '{}'); delete c['Delhi|' + typed.toLowerCase().replace(/\s+/g, ' ').trim()];
    t.w.localStorage.setItem('ridersStopSearchCache', JSON.stringify(c));   // so each search really goes out
    await type(t, typed);
    const s = t.log.proxy[t.log.proxy.length - 1].body.text;
    check(`"${typed}" → sent as "${sent}"`, s === sent, s);
  }
  check('Delhi area limit kept when the suffix is removed', t.log.proxy[t.log.proxy.length - 1].body.bbox === '76.63,28.20,77.55,29.09');

  group = 'second line';
  t.log.proxyLine2 = true;
  await type(t, 'Patel Nagar Delhi test');
  const subs = items(t).map(b => b.querySelector('.loc-sub') && b.querySelector('.loc-sub').textContent);
  check('same-name places get different second lines (street from Geoapify)', subs.length >= 2 && new Set(subs).size === subs.length, subs);
  check('repeated parts removed ("Delhi, Delhi" → "Delhi")', subs.every(s => { const p = s.split(", "); return new Set(p).size === p.length; }), subs);
  check('no street line → falls back to area, city, state, country', subs.some(s => s === 'New Delhi, Delhi, India'), subs);
  t.log.proxyLine2 = false;

  group = 'cache';
  n0 = base();
  await type(t, 'Karol Bagh, New Delhi');
  check('repeat search answered from the phone cache (no request)', base() === n0 && items(t).length > 0);
  from.blur(); from.focus(); from.dispatchEvent(new t.w.Event('focus')); await tick(480);
  check('focusing a box with a picked place → no request', base() === n0);
  const usage = t.w.searchUsageToday();
  check('daily usage counts kept (numbers only)', usage.proxy > 0 && usage.cache > 0 && !JSON.stringify(usage).match(/Karol|28\.6/), usage);

  group = 'empty';
  t.log.proxyMode = 'empty'; n0 = (t.log.photon || []).length;
  await type(t, 'Zzzqx Nowhere');
  check('no match → clear "No places found" message', /No places found for "Zzzqx Nowhere" in Delhi/.test(boxText(t)), boxText(t));
  check('empty result is not an outage (Photon not asked)', (t.log.photon || []).length === n0);
  t.log.proxyMode = 'ok';
  await type(t, 'Patel Nagar Metro');
  check('next search still goes to the Worker', t.log.proxy.slice(-1)[0].body.text === 'Patel Nagar Metro');

  group = 'stale';
  t.log.proxyDelay = { 'Anand': 600 };
  await type(t, 'Anand', 'from', 450);   // request for "Anand" is in flight
  await type(t, 'Patel', 'from', 900);
  check('older answer ignored when you keep typing', items(t).every(b => /Patel/.test(b.textContent)) && !/Anand/.test(boxText(t)), boxText(t));

  group = 'clear';
  t.w.clearRecentSearchesUI();
  check('"Clear recent searches" removes recent places and cached answers', !t.w.localStorage.getItem('ridersStopRecentPlaces') && !t.w.localStorage.getItem('ridersStopSearchCache') && !t.d.getElementById('recent-cleared').hidden);
  const clr = t.d.querySelector('#from + .loc-clear');
  check('× clear button next to the box', !!clr);
  clr.click(); await tick(50);
  check('× empties the box', from.value === '');
  check('no script errors', t.errors.length === 0, t.errors);

  // ================================================== failures
  const fallback = async (mode, label, extra) => {
    group = 'fallback ' + label;
    const t = load(); await tick(200);
    t.log.proxyMode = mode;
    const p0 = (t.log.photon || []).length;
    await type(t, 'Karol Bagh', 'from', extra || 480);
    const tagged = items(t).filter(b => /Backup search/.test(b.textContent));
    check(`${label} → Photon backup used, marked "Backup search"`, (t.log.photon || []).length === p0 + 1 && tagged.length > 0, boxText(t));
    const n = (t.log.proxy || []).length;
    await type(t, 'Patel Nagar');
    check(`${label} → Worker not called again right away (paused)`, (t.log.proxy || []).length === n);
    check('no script errors', t.errors.length === 0, t.errors);
    return t;
  };
  await fallback('401', 'Worker 401 (bad/missing sign-in)');
  await fallback('403', 'Worker 403 (origin refused)');
  await fallback('429', 'Worker 429 (daily limit / rate limit)');
  await fallback('500', 'Worker 5xx (Geoapify error)');
  await fallback('network', 'network error');
  await fallback('hang', 'slow internet (6 s time limit)', 6700);

  group = 'both down';
  t = load({ seed: { ridersStopRecentPlaces: JSON.stringify([{ main: 'Karol Bagh Metro Station', sub: 'Karol Bagh, New Delhi', lat: 28.644, lng: 77.1886, state: 'Delhi' }]) } });
  await tick(200);
  t.log.proxyMode = 'network'; t.log.photonMode = 'down';
  await type(t, 'Karol');
  check('both down → recent place still offered, marked "Recent"', items(t).some(b => /Karol Bagh Metro Station/.test(b.textContent) && /Recent/.test(b.textContent)), boxText(t));
  check('both down → honest message', /isn't responding · showing saved places/.test(boxText(t)), boxText(t));
  check('both down → "Retry search" button', !!box(t).querySelector('.loc-retry'));
  items(t)[0].click(); await tick(300);
  check('picking the recent place works offline-from-search (exact point)', t.log.markers.some(m => m.ll && m.ll[1] === 28.644 && m.ll[0] === 77.1886));
  await type(t, 'Zzz Unknown');
  check('both down, nothing saved matches → retry message, no crash', /isn't responding right now/.test(boxText(t)) && t.errors.length === 0, boxText(t));
  t.log.proxyMode = 'ok'; t.log.photonMode = 'ok';
  box(t).querySelector('.loc-retry').click(); await tick(300);
  check('"Retry search" tries again (once services are back)', !/isn't responding/.test(boxText(t)), boxText(t));
  check('no script errors', t.errors.length === 0, t.errors);

  group = 'offline';
  t = load({ offline: true, seed: { ridersStopRecentPlaces: JSON.stringify([{ main: 'Patel Nagar', sub: 'New Delhi, Delhi, India', lat: 28.6527, lng: 77.1618, state: 'Delhi' }]) } });
  await tick(200);
  const f0 = (t.log.proxy || []).length + (t.log.photon || []).length;
  await type(t, 'Patel');
  check('offline → "You\'re offline" + recent places', /You're offline · showing saved places/.test(boxText(t)) && items(t).some(b => /Patel Nagar/.test(b.textContent)), boxText(t));
  check('offline → no online request attempted', (t.log.proxy || []).length + (t.log.photon || []).length === f0);
  await type(t, 'Somewhere New');
  check('offline, no match → clear offline message (no fake results)', /You're offline\. Connect/.test(boxText(t)) && items(t).length === 0, boxText(t));

  group = 'location bias';
  t = load({ gps: true }); await tick(400);
  await type(t, 'Karol Bagh');
  last = t.log.proxy[t.log.proxy.length - 1];
  check('with location allowed → rounded to ~1 km (28.65, 77.19)', last.body.lat === 28.65 && last.body.lon === 77.19, last.body);

  group = 'confirm before route';
  t = load(); await tick(200);
  const routes0 = (t.log.routes || []).length, proxy0 = (t.log.proxy || []).length;
  const to = t.d.getElementById('to'), fr = t.d.getElementById('from');
  to.value = 'Anand Vihar'; to.dispatchEvent(new t.w.Event('input')); to.dispatchEvent(new t.w.Event('change'));
  fr.value = 'Karol Bagh Metro'; fr.dispatchEvent(new t.w.Event('input')); fr.dispatchEvent(new t.w.Event('change'));
  await tick(900);
  check('typed but not picked → no route started', (t.log.routes || []).length === routes0, (t.log.routes || []).slice(routes0));
  check('typed but not picked → nothing looked up or guessed', (t.log.proxy || []).length === proxy0 && !t.log.nominatim);
  check('typed but not picked → box keeps your text (no silent replacement)', fr.value === 'Karol Bagh Metro' && to.value === 'Anand Vihar');
  check('asks you to choose from the suggestions', /Choose your pickup and drop from the suggestions to confirm them/.test(status(t)), status(t));
  check('no markers for unconfirmed places', !(t.log.markers || []).some(m => m.o.color && m.ll && Math.abs(m.ll[1] - 28.644) < 0.01));
  t.w.goNext(); await tick(100);
  check('"Choose ride" blocked until both are confirmed', t.d.querySelector('.panel.active, section.panel:not([hidden])') && t.w.eval('WIZARD_STEPS[currentStep]') === 'plan', t.w.eval('WIZARD_STEPS[currentStep]'));
  check('focus moves to the box that needs a choice', t.d.activeElement === fr);
  await type(t, 'Karol Bagh Metro'); items(t)[0].click(); await tick(300);
  check('after picking the pickup, drop still needs confirming (no route)', (t.log.routes || []).length === routes0 && /Choose your drop/.test(status(t)), status(t));
  await type(t, 'Anand Vihar', 'to'); items(t, 'to')[0].click(); await tick(400);
  const r2 = (t.log.routes || []).slice(-1)[0];
  check('route starts only after both are picked, with their exact points', (t.log.routes || []).length === routes0 + 1 && r2.locations[0].lat === 28.644 && r2.locations[1].lat === 28.6469, r2 && r2.locations);
  t.w.goNext(); await tick(100);
  check('"Choose ride" works once both are confirmed', t.w.eval('WIZARD_STEPS[currentStep]') === 'vehicle', t.w.eval('WIZARD_STEPS[currentStep]'));
  check('no script errors', t.errors.length === 0, t.errors);

  group = 'start empty, choose by tapping';
  t = load({ state: 'Karnataka' }); await tick(400);
  const planBtn = () => t.d.getElementById('plan-next').getAttribute('aria-disabled');
  const frS = t.d.getElementById('from'), toS = t.d.getElementById('to');
  check('pickup starts empty with "Enter pickup location"', frS.value === '' && frS.placeholder === 'Enter pickup location', frS.value + ' | ' + frS.placeholder);
  check('destination starts empty with "Enter destination"', toS.value === '' && toS.placeholder === 'Enter destination', toS.value + ' | ' + toS.placeholder);
  check('no route and no place markers on start', (t.log.routes || []).length === 0 && !(t.log.markers || []).some(m => m.o.color), t.log.markers);
  check('"Choose ride" looks unavailable on start', planBtn() === 'true', planBtn());
  t.w.goNext(); await tick(50);
  check('tapping it on start explains what is missing and focuses pickup', t.w.eval('WIZARD_STEPS[currentStep]') === 'plan' && /Enter your pickup/.test(status(t)) && t.d.activeElement === frS, status(t));
  await type(t, 'Whitefield Metro Station', 'from', 120);
  check('saved place still offered as a suggestion ("Saved")', items(t).some(b => /Whitefield Metro Station/.test(b.textContent) && /Saved/.test(b.textContent)), boxText(t, 'from'));
  frS.dispatchEvent(new t.w.Event('change')); await tick(500);
  check('typing a saved place\'s exact name does NOT select it', (t.log.routes || []).length === 0 && planBtn() === 'true' && !(t.log.markers || []).some(m => m.o.color));
  await type(t, 'Whitefield Metro Station', 'from', 120); items(t)[0].click(); await tick(100);
  check('tapping the saved suggestion selects it (pin, still unavailable with no drop)', (t.log.markers || []).some(m => m.o.color) && planBtn() === 'true', planBtn());
  await type(t, 'HSR Layout, Sector 2', 'to', 120); items(t, 'to')[0].click(); await tick(500);
  check('both tapped → route, and "Choose ride" available', (t.log.routes || []).length >= 1 && planBtn() === 'false', planBtn());
  check('nothing was filled in automatically after a restart of the page', load({ state: 'Karnataka' }).d.getElementById('from').value === '');

  group = 'confirm: other choices';
  const toB = t.d.getElementById('to');
  toB.value = 'Somewhere typed'; toB.dispatchEvent(new t.w.Event('input')); toB.dispatchEvent(new t.w.Event('change'));
  await tick(600);
  check('changing the drop to unpicked text clears the old route from the map', t.d.getElementById('route-summary').hidden && /Choose your drop/.test(status(t)), status(t));
  check('editing a chosen place makes "Choose ride" unavailable again', planBtn() === 'true', planBtn());
  t.w.goNext(); await tick(50);
  check('"Choose ride" blocked with an unconfirmed drop', t.w.eval('WIZARD_STEPS[currentStep]') === 'plan');
  toB.value = ''; toB.dispatchEvent(new t.w.Event('input'));
  t.w.goNext(); await tick(50);
  check('"Choose ride" blocked with an empty drop', t.w.eval('WIZARD_STEPS[currentStep]') === 'plan' && /Enter your drop/.test(status(t)), status(t));

  group = 'attribution';
  t = load(); await tick(200);
  await type(t, 'Karol Bagh');
  let attr = box(t).querySelector('.loc-attr');
  check('live results: "Powered by Geoapify" link + OpenStreetMap link', attr && attr.querySelector('a[href="https://www.geoapify.com/"]') && attr.querySelector('a[href="https://www.openstreetmap.org/copyright"]'), attr && attr.innerHTML);
  await type(t, 'Patel Nagar'); await type(t, 'Karol Bagh');
  attr = box(t).querySelector('.loc-attr');
  check('cached results (from the phone cache) keep the Geoapify credit', attr && /Geoapify/.test(attr.textContent));
  const cacheRaw = JSON.parse(t.w.localStorage.getItem('ridersStopSearchCache'));
  const entry = Object.values(cacheRaw)[0];
  check('credit stored with each cached answer', /Geoapify/.test(entry.attribution) && entry.items.every(i => i.provider === 'geoapify'), entry);
  items(t)[0].click(); await tick(200);
  const pa = t.d.getElementById('place-attr');
  check('chosen Geoapify place → credit shown under the place boxes', !pa.hidden && pa.querySelector('a[href="https://www.geoapify.com/"]'));
  const fr2 = t.d.getElementById('from');
  await type(t, 'Karol');
  const recentBtn = items(t).find(b => /Recent/.test(b.textContent));
  attr = box(t).querySelector('.loc-attr');
  check('reused recent place (from Geoapify) → credit shown in the list', recentBtn && attr && /Geoapify/.test(attr.textContent));
  t.w.eval("document.getElementById('from').value=''; document.getElementById('from').dispatchEvent(new Event('input'))");
  check('credit hidden once no Geoapify place is chosen', pa.hidden);
  t.log.proxyMode = '500';
  await type(t, 'Anand Vihar');
  attr = box(t).querySelector('.loc-attr');
  check('Photon backup results → OpenStreetMap credit', attr && /OpenStreetMap/.test(attr.textContent) && !/Geoapify/.test(attr.textContent), attr && attr.textContent);
  check('no script errors', t.errors.length === 0, t.errors);

  group = 'without Worker';
  t = load({ proxy: '' }); await tick(200);
  await type(t, 'Karol Bagh');
  check('no searchProxyUrl → Photon is the main search, as before (no "Backup" tag)', (t.log.photon || []).length > 0 && !(t.log.proxy || []).length && items(t).length > 0 && !/Backup search/.test(boxText(t)), boxText(t));
  check('no script errors', t.errors.length === 0, t.errors);

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed (SIMULATED Worker / Photon / network; mocked map)`);
  if (failed.length){ console.log('Failed:\n' + failed.map(f => ` - [${f.group}] ${f.name}`).join('\n')); process.exitCode = 1; }
  process.exit();
})();
