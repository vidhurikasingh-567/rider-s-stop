// LIVE: the app's road check and gap filling against the real Valhalla server (free, no key).
//   node test17.js <path to www>      (run by: npm run test:live)
// Runs the real maps.js code in jsdom (MapLibre mocked) with real network requests to
// valhalla1.openstreetmap.de. Uses a public route in Bengaluru (MG Road → Cubbon Park);
// no personal data. Share links are not tested here: the Worker with them isn't deployed.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const RS = require(path.join(root, 'js', 'route-memory.js'));
const FIX = require(path.join(__dirname, '..', 'routes', 'fixtures', 'mg-road-cubbon-park.json'));
const ROAD = RS.decode(FIX.routes[0].shape);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = []; let group = 'live Valhalla';
function check(name, ok, detail){ results.push({ ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail).slice(0, 300) : ''}`); }

function mockLib(w){
  class Ev { constructor(){ this._l = {}; } on(e, f){ (this._l[e] = this._l[e] || []).push(f); return this; } once(e, f){ return this.on(e, f); } fire(e, a){ (this._l[e] || []).forEach(f => f(a)); } }
  class Map extends Ev { constructor(o){ super(); this.sources = {}; this.touchZoomRotate = { disableRotation(){} }; setTimeout(() => this.fire('load'), 5); }
    addControl(){} addSource(id, s){ this.sources[id] = { data: s.data, setData(d){ this.data = d; } }; } getSource(id){ return this.sources[id]; } addLayer(){}
    getCenter(){ return { lng: 77.6, lat: 12.97 }; } getZoom(){ return 12; } easeTo(){} fitBounds(){} resize(){} setStyle(){} queryRenderedFeatures(){ return []; } }
  class Marker extends Ev { constructor(o = {}){ super(); this.el = o.element || w.document.createElement('div'); } setLngLat(){ return this; } addTo(){ return this; } remove(){} getElement(){ return this.el; } }
  w.maplibregl = { Map, Marker, LngLatBounds: class{ extend(){ return this; } }, NavigationControl: class{}, AttributionControl: class{} };
}

(async () => {
  const vc = new VirtualConsole();
  let html = read('index.html').replace(/<link rel="stylesheet"[^>]*>/g, '');
  for (const s of ['js/theme.js', 'vendor/capacitor.js', 'js/config.js', 'js/backend.js', 'js/picks.js', 'js/app.js', 'js/route-memory.js', 'js/maps.js'])
    html = html.replace(`<script src="${s}"></script>`, '<script>' + (s === 'js/config.js' ? "window.RIDERS_STOP_CONFIG={map:{enabled:true},region:'IN'}" : read(s)) + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: 'http://localhost:8080/', pretendToBeVisual: true,
    beforeParse(w){ w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener(){}, addListener(){} }); mockLib(w); w.fetch = (...a) => fetch(...a);
      w.localStorage.setItem('ridersStopUser', JSON.stringify({ name: 'Test' })); } });
  const w = dom.window;
  await sleep(800);
  try{
    if (!w.liveMaps) throw new Error('the map did not start');
    const L = RS.pathLength(ROAD);
    const fwd = await w.liveMaps.traceCheck(ROAD, 'auto');
    const okCheck = RS.roadCheck(Math.round(L), fwd.trip, fwd.edges, Date.now());
    check('the route driven the right way matches the road map', okCheck.status === 'matched', okCheck);
    check('road details come back (road classes from OpenStreetMap)', Object.keys(okCheck.roads).length > 0 && fwd.edges.length > 0, okCheck.roads);
    check('a map estimate is given (' + okCheck.estSec + ' s)', okCheck.estSec > 300 && okCheck.estSec < 1200);
    const rev = await w.liveMaps.traceCheck(ROAD.slice().reverse(), 'auto');
    const revCheck = RS.roadCheck(Math.round(L), rev.trip, rev.edges, Date.now());
    check('the same path the wrong way (MG Road is one-way) is flagged', revCheck.status !== 'matched' && revCheck.warnings.includes('mismatch'), revCheck);
    const moto = await w.liveMaps.traceCheck(ROAD, 'motorcycle');
    check('two-wheeler costing works too', !!moto.trip);
    const a = ROAD[20], b = ROAD[60];
    const fill = await w.liveMaps.routesBetween(a, b, 'auto');
    const gapPath = fill[0] && fill[0].path;
    check('a GPS gap is filled with a road route that follows the road', gapPath && gapPath.length > 3 && Math.max(...gapPath.map(p => RS.nearest(ROAD, p).offM)) < 40, gapPath && gapPath.length);
  }catch(e){ check('live requests worked: ' + e.message, false); }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (LIVE Valhalla; mocked map)`);
  process.exit(failed ? 1 : 0);
})();
