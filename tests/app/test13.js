// End-to-end journey with the REAL config.js, the REAL deployed Worker (cached searches only,
// enforced by a guard) and REAL Valhalla routing. MapLibre is mocked (no WebGL in jsdom).
// OPTIONAL LIVE TEST: not part of "npm test". It runs only when asked for (npm run test:live), and it
// skips itself unless all three are present: RIDERS_STOP_LIVE=1, www/js/config.js with a searchProxyUrl,
// and the local Worker secrets file (outside the project). The Worker address is read from config.js
// at run time, so it never appears in this file. Nothing secret is printed.
//   node test13.js <www> [worker secrets file]   (or set RIDERS_STOP_WORKER_SECRETS)
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = process.argv[2];
const secretsFile = process.argv[3] || process.env.RIDERS_STOP_WORKER_SECRETS || '';
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
function skip(why){ console.log('SKIPPED live test: ' + why); process.exit(0); }
if (process.env.RIDERS_STOP_LIVE !== '1') skip('set RIDERS_STOP_LIVE=1 to run it (it calls the real Worker, Valhalla and Photon).');
if (!fs.existsSync(path.join(root, 'js/config.js'))) skip('www/js/config.js not found.');
let W = '';
try {
  const sandbox = { window: {} };
  vm.runInNewContext(read('js/config.js'), sandbox, { timeout: 1000 });
  const c = sandbox.window.RIDERS_STOP_CONFIG;
  W = String((c && c.map && c.map.searchProxyUrl) || '').replace(/\/+$/, '');
} catch (e) { skip('www/js/config.js could not be read.'); }
if (!/^https:\/\//.test(W)) skip('no searchProxyUrl in www/js/config.js.');
if (!secretsFile || !fs.existsSync(secretsFile)) skip('Worker secrets file not given (argument or RIDERS_STOP_WORKER_SECRETS).');
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms){ if (fn()) return true; await tick(100); } return false; };
const adminMatch = fs.readFileSync(secretsFile, 'utf8').match(/^ADMIN_TOKEN=(.+)$/m);
if (!adminMatch) skip('no ADMIN_TOKEN line in the secrets file.');
const ADMIN = adminMatch[1].trim();
const ORIGIN = 'http://localhost:8080';
const BOX = '76.63,28.20,77.55,29.09';
const CACHED = new Set(['karol bagh', 'patel nagar']);   // already in the Worker's cache

const results = []; let group = '';
function check(name, ok, detail){ results.push({ group, name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail) : ''}`); }

function nodeSignal(sig){
  if (!sig) return undefined;
  const c = new AbortController();
  if (sig.aborted) c.abort(); else sig.addEventListener('abort', () => c.abort());
  return c.signal;
}

function load({ proxyOverride } = {}){
  const log = { worker: [], blocked: [], photon: 0, valhalla: 0, markers: [] }, errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|stylesheet|navigation/i.test(e.message)) errors.push(e.message); });
  let config = read('js/config.js');
  if (proxyOverride != null) config += `\nwindow.RIDERS_STOP_CONFIG.map.searchProxyUrl = ${JSON.stringify(proxyOverride)};`;
  const html = read('index.html').replace(/<link rel="stylesheet"[^>]*>/g, '')
    .replace(/<script src="(js\/[a-z.]+|vendor\/capacitor\.js)"><\/script>/g, (m, f) => '<script>' + (f === 'js/config.js' ? config : read(f)) + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: ORIGIN + '/', pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {}; w.localStorage.setItem('ridersStopState', 'Delhi');
      class Ev { constructor(){ this.h = {}; } on(e, f){ (this.h[e] = this.h[e] || []).push(f); return this; } once(e, f){ if (e === 'load') setTimeout(f, 5); return this; } }
      class Map extends Ev { constructor(o){ super(); this.c = { lng: o.center[0], lat: o.center[1] }; this.touchZoomRotate = { disableRotation(){} }; this.s = {}; }
        addControl(){} addSource(i, s){ this.s[i] = { data: s.data, setData(d){ this.data = d; } }; } getSource(i){ return this.s[i]; } addLayer(){} getCenter(){ return this.c; }
        easeTo(){} fitBounds(){} remove(){} resize(){} queryRenderedFeatures(){ return []; } }
      class Marker extends Ev { constructor(o = {}){ super(); this.o = o; this.el = w.document.createElement('div'); log.markers.push(this); } setLngLat(l){ this.ll = l; return this; } getLngLat(){ return { lng: this.ll[0], lat: this.ll[1] }; } addTo(){ return this; } remove(){} getElement(){ return this.el; } }
      w.maplibregl = { Map, Marker, LngLatBounds: class { constructor(a, b){ this.p = [a, b]; } extend(){ return this; } }, NavigationControl: class {}, AttributionControl: class {} };
      w.fetch = async (url, o = {}) => {
        url = String(url);
        const fake = b => ({ ok: true, status: 200, json: async () => b, headers: { get: () => null } });
        if (url.includes('/v1/autocomplete')){
          const b = JSON.parse(o.body);
          const allowed = CACHED.has(String(b.text).toLowerCase()) && b.bbox === BOX && b.lat === undefined;
          if (!allowed && !url.includes('.invalid')){ log.blocked.push(b.text); throw new TypeError('blocked by test guard (not a cached search)'); }
          log.worker.push(b.text);
          const r = await fetch(url, { method: 'POST', headers: Object.assign({}, o.headers, { Origin: ORIGIN }), body: o.body, signal: nodeSignal(o.signal) });
          log.lastWorker = r.clone ? await r.clone().json().catch(() => null) : null;
          return r;
        }
        if (url.endsWith('/route')){ log.valhalla++; return fetch(url, { method: 'POST', headers: o.headers, body: o.body, signal: nodeSignal(o.signal) }); }
        if (url.includes('photon.komoot.io/api/')){ log.photon++; return fetch(url, { signal: nodeSignal(o.signal) }); }
        if (url.includes('/reverse')) return fake({ features: [] });
        return fake({});
      };
    } });
  return { w: dom.window, d: dom.window.document, log, errors };
}
const credits = async () => (await (await fetch(W + '/v1/admin/status', { headers: { Authorization: 'Bearer ' + ADMIN } })).json());
const box = (t, id) => t.d.getElementById(id + '-suggest');
const items = (t, id) => [...box(t, id).querySelectorAll('button.loc-item')];
async function type(t, id, text){ const el = t.d.getElementById(id); el.focus(); el.value = text; el.dispatchEvent(new t.w.Event('input')); }
const status = t => t.d.getElementById('map-status').hidden ? '' : t.d.getElementById('map-status').textContent;
const step = t => t.w.eval('WIZARD_STEPS[currentStep]');

(async () => {
  const s0 = await credits();
  console.log(`credits before: ${s0.credits.used} / ${s0.credits.limit} | auth mode: ${s0.authMode}`);

  // ============================================ full journey against the real Worker
  group = 'journey';
  let t = load(); await tick(300);
  check('app opens with the live map and the Worker configured', t.w.eval('!!window.liveMaps') && t.w.RIDERS_STOP_CONFIG.map.searchProxyUrl === W);
  check('opening the app makes no search request', t.log.worker.length === 0 && t.log.blocked.length === 0);

  await type(t, 'from', 'Karol Bagh, New Delhi');
  await until(() => items(t, 'from').length > 0 && !box(t, 'from').querySelector('.loc-loading'));
  check('pickup "Karol Bagh, New Delhi" → sent to the Worker as "Karol Bagh"', t.log.worker[0] === 'Karol Bagh', t.log.worker);
  check('answered from the Worker cache (no Geoapify call)', t.log.lastWorker && t.log.lastWorker.source === 'cache', t.log.lastWorker && t.log.lastWorker.source);
  const kb = items(t, 'from')[0];
  console.log('   pickup suggestions:', items(t, 'from').map(b => b.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
  check('real suggestion: Karol Bagh with its area line', /Karol Bagh/.test(kb.querySelector('.loc-main').textContent) && /Delhi/.test(kb.querySelector('.loc-sub').textContent));
  check('Geoapify + OpenStreetMap credit shown', /Powered by Geoapify/.test(box(t, 'from').textContent));
  kb.click(); await tick(200);
  const pm = t.log.markers.find(m => m.ll && m.ll[1] === 28.652998 && m.ll[0] === 77.189023);
  check('pickup marker at the real coordinates (28.652998, 77.189023)', !!pm, t.log.markers.map(m => m.ll));
  check('no route yet: drop not chosen', t.log.valhalla === 0);

  await type(t, 'to', 'Patel Nagar');
  await until(() => items(t, 'to').length > 0 && !box(t, 'to').querySelector('.loc-loading'));
  console.log('   drop suggestions:', items(t, 'to').map(b => b.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
  check('drop "Patel Nagar" answered from the Worker cache', t.log.lastWorker && t.log.lastWorker.source === 'cache');
  const subs = items(t, 'to').filter(b => b.querySelector('.loc-main').textContent.trim() === 'Patel Nagar').map(b => b.querySelector('.loc-sub').textContent);
  check('the three "Patel Nagar" results have different second lines', subs.length === 3 && new Set(subs).size === 3, subs);
  const pick = items(t, 'to').find(b => /Satguru Ram Singh Road/.test(b.textContent));
  pick.click();
  const routed = await until(() => t.d.querySelectorAll('.route-name').length > 0 && t.log.valhalla > 0, 20000);
  check('both confirmed → route calculated by Valhalla (real)', routed && t.log.valhalla === 1, { valhalla: t.log.valhalla, status: status(t) });
  check('route cards shown', t.d.querySelectorAll('.route-name').length > 0, status(t));
  console.log('   routes:', [...t.d.querySelectorAll('.route-card, .route-name')].slice(0, 3).map(e => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 60)).join(' | '));
  check('place credit shown under the boxes', !t.d.getElementById('place-attr').hidden);
  t.w.goNext(); await tick(200);
  check('ride-selection screen opens', step(t) === 'vehicle', step(t));
  check('vehicle fares shown for the real route', t.d.querySelectorAll('.vehicle-card').length > 0);

  group = 'recent places';
  const recent = JSON.parse(t.w.localStorage.getItem('ridersStopRecentPlaces') || '[]');
  check('both picks saved as recent places', recent.length === 2 && recent.some(r => r.main === 'Karol Bagh') && recent.some(r => r.main === 'Patel Nagar'), recent.map(r => r.main));
  t.w.goBack(); await tick(100);
  await type(t, 'from', 'Ka'); await tick(500);
  check('typing "Ka" offers the recent place first (no request needed for it)', items(t, 'from')[0] && /Karol Bagh/.test(items(t, 'from')[0].textContent) && /Recent/.test(items(t, 'from')[0].textContent));

  group = 'invalid / empty';
  const w0 = t.log.worker.length, b0 = t.log.blocked.length;
  await type(t, 'from', 'k'); await tick(500);
  check('1 character → no request', t.log.worker.length === w0 && t.log.blocked.length === b0);
  await type(t, 'from', ''); await tick(500);
  check('empty box → no request', t.log.worker.length === w0 && t.log.blocked.length === b0);
  t.w.goNext(); await tick(100);
  check('"Choose ride" blocked with an empty pickup', step(t) === 'plan' && /Enter your pickup/.test(status(t)), status(t));
  check('no script errors', t.errors.length === 0, t.errors);

  // ============================================ Worker unreachable → real Photon backup
  const blockedJourney = t.log.blocked.slice();
  group = 'Worker unavailable';
  t = load({ proxyOverride: 'https://riders-stop-search.invalid' }); await tick(300);
  await type(t, 'from', 'Karol Bagh');
  await until(() => !box(t, 'from').querySelector('.loc-loading') && box(t, 'from').textContent.length > 0, 15000);
  console.log('   backup suggestions:', items(t, 'from').map(b => b.textContent.replace(/\s+/g, ' ').trim()).slice(0, 3).join(' | '));
  check('Worker unreachable → Photon backup answered (real Photon, 1 request)', t.log.photon === 1 && items(t, 'from').length > 0, { photon: t.log.photon, text: box(t, 'from').textContent });
  check('backup results marked "Backup search" with OpenStreetMap credit', items(t, 'from').some(b => /Backup search/.test(b.textContent)) && /OpenStreetMap/.test(box(t, 'from').textContent));
  check('no script errors', t.errors.length === 0, t.errors);

  group = 'credits';
  const s1 = await credits();
  console.log(`credits after: ${s1.credits.used} / ${s1.credits.limit} | today: ${JSON.stringify(s1.today)}`);
  check(`Geoapify credits unchanged (${s0.credits.used} → ${s1.credits.used})`, s1.credits.used === s0.credits.used, s1.credits);
  check('the guard blocked nothing (no uncached search was attempted)', blockedJourney.length === 0, blockedJourney);

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed (real Worker cache + real Valhalla + real Photon; mocked map drawing)`);
  if (failed.length){ console.log('Failed:\n' + failed.map(f => ` - [${f.group}] ${f.name}`).join('\n')); process.exitCode = 1; }
  process.exit();
})();
