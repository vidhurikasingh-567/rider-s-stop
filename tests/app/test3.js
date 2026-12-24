// LEGACY (kept for the record, not in "npm test"): tests the earlier Google Maps version of the map,
// whose page elements no longer exist. The MapLibre map is covered by test5, test9, test10 and test11.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = (ms=30) => new Promise(r => setTimeout(r, ms));

function mockGoogle(w, log){
  class MVC { constructor(o={}){ Object.assign(this,o); this._l={}; } addListener(e,f){ (this._l[e]=this._l[e]||[]).push(f); return {remove(){}}; } fire(e,a){ (this._l[e]||[]).forEach(f=>f(a)); } }
  class LatLng { constructor(a,b){ this._a=a; this._b=b; } lat(){return this._a;} lng(){return this._b;} }
  class Map extends MVC { constructor(el,o){ super(o); this.el=el; this.center=o.center; this.zoom=o.zoom; log.map=o; } getCenter(){ return new LatLng(this.center.lat,this.center.lng); } fitBounds(b){ log.fit=(log.fit||0)+1; } panTo(ll){ log.pan=ll; } getZoom(){return this.zoom;} setZoom(z){ this.zoom=z; } }
  class Poly extends MVC { setMap(m){ this.map=m; } setOptions(o){ Object.assign(this,o); } }
  class Circle extends MVC { setCenter(c){this.center=c;} setRadius(r){this.radius=r;} setMap(){} }
  class Bounds { extend(){ } }
  class Marker extends MVC { constructor(o){ super(o); log.markers=(log.markers||0)+1; } }
  class Pin { constructor(o){ this.element = w.document.createElement('div'); this.o=o; } }
  const pred = (main, sub, lat, lng) => ({ text:{toString:()=>main+', '+sub}, mainText:{toString:()=>main}, secondaryText:{toString:()=>sub},
     toPlace:()=>({ fetchFields: async()=>{}, location:new LatLng(lat,lng), displayName:main }) });
  const places = {
    AutocompleteSessionToken: class{},
    AutocompleteSuggestion: { fetchAutocompleteSuggestions: async (req) => { log.acReq = req; return { suggestions:[ {placePrediction:pred('Koramangala 5th Block','Bengaluru, Karnataka',12.93,77.62)}, {placePrediction:pred('Koramangala <b>x</b>','Bengaluru',12.94,77.63)} ] }; } },
  };
  const geocoding = { Geocoder: class { async geocode(){ return { results:[{ formatted_address:'12, 80 Feet Rd, Koramangala, Bengaluru, Karnataka 560034, India' }] }; } } };
  const path = (n, lat) => Array.from({length:n}, (_,i)=>({lat:lat+i*0.01, lng:77.7-i*0.01}));
  const routes = { Route: { computeRoutes: async (req) => { log.routeReqs=(log.routeReqs||[]); log.routeReqs.push(req);
      return { routes:[ { description:'Outer Ring Rd', distanceMeters:6400, durationMillis:18*60000, path:path(5,12.97) },
                        { description:'Sarjapur Rd', distanceMeters:7800, durationMillis:15*60000, path:path(6,12.96) } ] }; } } };
  w.google = { maps: { importLibrary: async (n) => ({ maps:{Map}, marker:{AdvancedMarkerElement:Marker, PinElement:Pin}, places, geocoding, routes, geometry:{} })[n],
    Polyline: Poly, Circle, LatLngBounds: Bounds, ColorScheme:{FOLLOW_SYSTEM:'FOLLOW_SYSTEM'} } };
}

function load({ key, google }){
  const errors = [], warns = [], log = {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo/.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.join(' '))); vc.on('warn', (...a) => warns.push(a.map(String).join(' ')));
  let html = read('index.html')
    .replace('<script src="vendor/capacitor.js"></script>', '<script>' + read('vendor/capacitor.js') + '</script>')
    .replace('<script src="js/config.js"></script>', `<script>window.RIDERS_STOP_CONFIG={googleMapsApiKey:${JSON.stringify(key)},googleMapId:'DEMO_MAP_ID',region:'IN'}</script>`)
    .replace('<script src="js/app.js"></script>', '<script>' + read('js/app.js') + '</script>')
    .replace('<script src="js/native.js"></script>', '<script>' + read('js/native.js') + '</script>')
    .replace('<script src="js/maps.js"></script>', '<script>' + read('js/maps.js') + '</script>');
  const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole:vc, url:'http://localhost:8080/', pretendToBeVisual:true,
    beforeParse(w){ w.scrollTo=()=>{}; if (google) mockGoogle(w, log);
      Object.defineProperty(w.navigator, 'geolocation', { value: { watchPosition:(ok)=>{ setTimeout(()=>ok({coords:{latitude:12.95,longitude:77.6,accuracy:12}}),10); return 7; }, clearWatch:()=>{ log.cleared=(log.cleared||0)+1; } } });
    }});
  return { w:dom.window, d:dom.window.document, errors, warns, log };
}
const vis = (d,id) => !d.getElementById(id).hidden;
const names = d => [...d.querySelectorAll('.route-name')].map(e=>e.textContent);
const fares = d => [...d.querySelectorAll('.vehicle-card .v-fare .num')].map(e=>e.textContent).join(' ');

(async () => {
  // 1. no key -> demo unchanged
  let t = load({ key:'', google:false }); await tick();
  console.log('[no key] errors:', t.errors.length?t.errors:'none', '| live map shown:', vis(t.d,'map-live-wrap'), '| demo art shown:', vis(t.d,'map-demo-art'));
  console.log('[no key] status:', JSON.stringify(t.d.getElementById('map-status').textContent));
  console.log('[no key] routes:', names(t.d).join(' / '), '| vehicle fares:', fares(t.d));
  t.d.getElementById('from').value='kora'; t.d.getElementById('from').dispatchEvent(new t.w.Event('input'));
  console.log('[no key] demo suggestions:', [...t.d.querySelectorAll('#from-suggest button')].map(b=>b.textContent).join(', '));

  // 2. key + mocked Google
  t = load({ key:'TEST_KEY', google:true }); await tick(400);
  const d = t.d, w = t.w;
  console.log('\n[live] errors:', t.errors.length?t.errors:'none', '| live map shown:', vis(d,'map-live-wrap'), '| demo art hidden:', !vis(d,'map-demo-art'), '| tap row:', vis(d,'map-tap-row'), '| use-my-location:', vis(d,'use-my-location'));
  console.log('[live] map opts: mapId', t.log.map.mapId, 'gesture', t.log.map.gestureHandling, 'colorScheme', t.log.map.colorScheme);
  const rq = t.log.routeReqs && t.log.routeReqs[0];
  console.log('[live] first route request:', rq && JSON.stringify({o:rq.origin,d:rq.destination,alt:rq.computeAlternativeRoutes,mode:rq.travelMode,dep:rq.departureTime && rq.departureTime.toString().slice(0,21)}));
  console.log('[live] route cards:', names(d).join(' / '), '| selected:', w.eval('selectedRoute'));
  console.log('[live] badges:', [...d.querySelectorAll('.route-card')].map(c=>c.querySelector('.ai-chip').textContent + (c.querySelector('.rec-badge')?' + '+c.querySelector('.rec-badge').textContent:'')).join(' | '));
  console.log('[live] no-reports notes:', d.querySelectorAll('.no-reports').length, '| summary:', d.getElementById('route-summary').textContent.replace(/\s+/g,' ').trim());
  console.log('[live] vehicle fares (fastest, 7.8 km):', fares(d), '| route fares:', [...d.querySelectorAll('.route-card .stat:nth-child(3) .num')].map(e=>e.textContent).join(' '));
  console.log('[live] markers placed:', t.log.markers, '| night note:', d.getElementById('night-note-text').textContent.slice(0,40)+'…');
  // pick the other route
  const ids = w.eval('routes.map(r=>r.id)'); w.selectRoute(ids[0]);
  console.log('[live] after selecting ORR -> vehicle fares (6.4 km):', fares(d), '| checkpoint fares:', [...d.querySelectorAll('#stepper .fare')].map(e=>e.textContent).join(' / '));
  // place search
  const from = d.getElementById('from'); from.focus(); from.value = 'Koram'; from.dispatchEvent(new w.Event('input')); await tick(400);
  const btns = [...d.querySelectorAll('#from-suggest button')];
  console.log('[live] suggestions:', btns.map(b=>b.textContent).join(' | '), '| escaped <b>:', d.getElementById('from-suggest').innerHTML.includes('&lt;b&gt;'), '| bias:', JSON.stringify(t.log.acReq.locationBias), '| region:', t.log.acReq.includedRegionCodes);
  btns[0].click(); await tick(400);
  const last = t.log.routeReqs[t.log.routeReqs.length-1];
  console.log('[live] after pick -> From:', from.value, '| next route origin:', JSON.stringify(last.origin), '| requests so far:', t.log.routeReqs.length);
  console.log('[live] stepper pickup:', d.querySelector('#step-a .sub').textContent, '| tap target now:', d.querySelector('.tap-chip.active').dataset.target);
  // use my location (browser geolocation mock)
  d.getElementById('use-my-location').click(); await tick(400);
  console.log('[live] use my location -> From:', from.value, '| panned:', JSON.stringify(t.log.pan));
  // step change moves map + stops gps
  w.showStep(2); await tick(80); console.log('[live] on compare: map card in compare slot:', d.getElementById('compare-map-slot').contains(d.getElementById('map-card')));
  w.showStep(3); await tick(20); console.log('[live] on drivers: gps watch cleared:', t.log.cleared || 0);
  w.showStep(0); await tick(80); console.log('[live] back on plan: map card in plan slot:', d.getElementById('plan-map-slot').contains(d.getElementById('map-card')));
  // key rejected
  w.gm_authFailure(); console.log('[live] after auth failure -> demo art shown:', vis(d,'map-demo-art'), '| status:', d.getElementById('map-status').textContent.slice(0,45)+'…');
  console.log('[live] errors at end:', t.errors.length?t.errors:'none');
  process.exit(0);
})();
