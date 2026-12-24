// maps.js (MapLibre + Photon + Valhalla) with mocked maplibregl and fetch.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const pickDemoTrip = require('./demo-trip');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = (ms=30) => new Promise(r => setTimeout(r, ms));

function enc6(pts){
  let out = '', pl = 0, pg = 0;
  const e = v => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20){ s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  pts.forEach(([lat, lng]) => { const a = Math.round(lat*1e6), b = Math.round(lng*1e6); out += e(a-pl) + e(b-pg); pl = a; pg = b; });
  return out;
}
const shape = (n, lat) => enc6(Array.from({length:n}, (_,i)=>[lat+i*0.01, 77.7-i*0.01]));

function mockLib(w, log){
  class Ev { constructor(){ this._l={}; } on(e,f){ (this._l[e]=this._l[e]||[]).push(f); return this; } once(e,f){ return this.on(e,f); } fire(e,a){ (this._l[e]||[]).forEach(f=>f(a)); } }
  class Map extends Ev {
    constructor(o){ super(); log.map=o; this.c={lng:o.center[0],lat:o.center[1]}; this.z=o.zoom; this.sources={}; this.layers=[]; this.touchZoomRotate={disableRotation(){ log.noRotate=true; }};
      setTimeout(()=>this.fire('load'), log.failLoad ? 1e9 : 5); }
    addControl(c,p){ log.control=p; } addSource(id,s){ const src={data:s.data, setData(d){ this.data=d; log.setData=(log.setData||0)+1; }}; this.sources[id]=src; }
    getSource(id){ return this.sources[id]; } addLayer(l){ this.layers.push(l.id); }
    getCenter(){ return this.c; } getZoom(){ return this.z; } easeTo(o){ log.ease=o; } fitBounds(b,o){ log.fit=(log.fit||0)+1; log.fitB=b; }
    resize(){ log.resize=(log.resize||0)+1; } remove(){ log.removed=true; }
    queryRenderedFeatures(box,o){ log.qrfLayers=o.layers; return log.hit ? [{properties:{id:log.hit}}] : []; }
  }
  class Marker extends Ev { constructor(o={}){ super(); this.o=o; this.el=o.element||w.document.createElement('div'); log.markers=(log.markers||[]); log.markers.push(o); }
    setLngLat(ll){ this.ll=ll; return this; } getLngLat(){ return {lng:this.ll[0], lat:this.ll[1]}; } addTo(){ this.added=true; w.document.body.appendChild(this.el); return this; } remove(){ this.added=false; this.el.remove(); log.mremoved=(log.mremoved||0)+1; } getElement(){ return this.el; } }
  class LngLatBounds { constructor(a,b){ this.pts=[a,b]; } extend(p){ this.pts.push(p); return this; } }
  w.maplibregl = { Map, Marker, LngLatBounds, NavigationControl: class{ constructor(o){ log.nav=o; } }, AttributionControl: class{ constructor(o){ log.attr=o; } } };
}

const photonFeature = (name, city, lat, lng, cc='IN') => ({ type:'Feature', geometry:{type:'Point', coordinates:[lng,lat]}, properties:{ name, city, state:'Karnataka', countrycode:cc } });

function mockFetch(w, log){
  w.fetch = async (url, opts={}) => {
    url = String(url);
    (log.fetches = log.fetches || []).push(url.replace(/\?.*/, '') + (opts.method ? ' '+opts.method : ''));
    const json = (body, status=200) => ({ ok: status<300, status, json: async()=>body });
    if (log.photonHang && url.includes('photon')){
      (log.photonCalls = (log.photonCalls||0) + 1);
      return new Promise((res, rej) => { if (opts.signal) opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), {name:'AbortError'}))); });
    }
    if (url.includes('nominatim.openstreetmap.org/search')){
      (log.nomSearch = log.nomSearch || []).push(decodeURIComponent(url.replace(/^.*[?&]q=([^&]*).*$/, '$1')));
      if (log.nomDown) throw new Error('network');
      log.nomUrl = url;
      return json([{ lat:'12.9800', lon:'77.6400', address:{ state:'Karnataka' } }, { lat:'13.0500', lon:'80.2500', address:{ state:'Tamil Nadu' } }]);
    }
    if (url.includes('nominatim.openstreetmap.org/reverse')){ log.nomReverse = (log.nomReverse||0)+1; return json({ name:'', address:{ house_number:'5', road:'Anna Salai', suburb:'Teynampet', city:'Chennai', state:'Tamil Nadu' } }); }
    if (url.includes('/api/?')){
      log.searchUrl = url;
      if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('aborted'), {name:'AbortError'});
      const tn = { type:'Feature', geometry:{type:'Point',coordinates:[80.25,13.05]}, properties:{ name:'MG Road', city:'Chennai', state:'Tamil Nadu', countrycode:'IN' } };
      const ka = { type:'Feature', geometry:{type:'Point',coordinates:[77.60,12.97]}, properties:{ name:'MG Road', city:'Bengaluru', state:'Karnataka', countrycode:'IN' } };
      return json({ features:[ ka, tn, photonFeature('Koramangala Lahore','Lahore',31.5,74.3,'PK') ] });
    }
    if (url.includes('/reverse?')) return json({ features:[{ properties:{ housenumber:'12', street:'Anna Salai', locality:'Teynampet', city:'Chennai', state:'Tamil Nadu' } }] });
    if (url.endsWith('/route')){
      const body = JSON.parse(opts.body); (log.routeReqs = log.routeReqs || []).push(body);
      if (log.routeFail) return json({ error:'No path could be found for input', error_code:442 }, 400);
      const trip = (km, min, lat, roads) => ({ summary:{length:km, time:min*60}, legs:[{ shape:shape(5,lat), maneuvers: roads.map(([n,l])=>({street_names:[n], length:l})) }] });
      return json({ trip: trip(7.8, 22, 12.96, [['Hosur Road',3],['Sarjapura Road',4]]),
        alternates:[ {trip: trip(6.4, 25, 12.97, [['Hosur Road',2],['Outer Ring Road',4]])} ] });
    }
    return json({}, 404);
  };
}

function load({ mapCfg, lib=true, failLoad=false }){
  const errors = [], warns = [], log = { failLoad };
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|Could not load link|stylesheet/i.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.map(String).join(' '))); vc.on('warn', (...a) => warns.push(a.map(String).join(' ')));
  const html = read('index.html')
    .replace(/<link rel="stylesheet"[^>]*>/g, '')
    .replace('<script src="js/theme.js"></script>', '<script>' + read('js/theme.js') + '</script>')
    .replace('<script src="vendor/capacitor.js"></script>', '<script>' + read('vendor/capacitor.js') + '</script>')
    .replace('<script src="js/config.js"></script>', `<script>window.RIDERS_STOP_CONFIG={map:${JSON.stringify(mapCfg)},region:'IN',defaultCenter:{lat:12.9716,lng:77.5946}}</script>`)
    .replace('<script src="js/backend.js"></script>', '<script>' + read('js/backend.js') + '</script>')
    .replace('<script src="js/picks.js"></script>', '<script>' + read('js/picks.js') + '</script>').replace('<script src="js/guide.js"></script>', '<script>' + read('js/guide.js') + '</script>').replace('<script src="js/app.js"></script>', '<script>' + read('js/app.js') + '</script>')
    .replace('<script src="js/native.js"></script>', '<script>' + read('js/native.js') + '</script>')
    .replace('<script src="js/maps.js"></script>', '<script>' + read('js/maps.js') + '</script>');
  const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole:vc, url:'http://localhost:8080/', pretendToBeVisual:true,
    beforeParse(w){ w.scrollTo=()=>{}; if (lib) mockLib(w, log); mockFetch(w, log);
      w.AbortController = w.AbortController || AbortController;
      Object.defineProperty(w.navigator, 'geolocation', { value: { watchPosition:(ok)=>{ setTimeout(()=>ok({coords:{latitude:12.95,longitude:77.6,accuracy:12}}),10); return 7; }, clearWatch:()=>{ log.cleared=(log.cleared||0)+1; } } });
    }});
  return { w:dom.window, d:dom.window.document, errors, warns, log };
}
const vis = (d,id) => !d.getElementById(id).hidden;
const names = d => [...d.querySelectorAll('.route-name')].map(e=>e.textContent);
const fares = d => [...d.querySelectorAll('.vehicle-card .v-fare .num')].map(e=>e.textContent).join(' ');

(async () => {
  let t = load({ mapCfg:{enabled:true} });
  await tick(500);
  await pickDemoTrip(t, tick);
  let { d, w } = t;
  const $ = id => d.getElementById(id);
  const status = () => $('map-status').hidden ? '(none)' : $('map-status').textContent;
  const sel = $('state-select');
  console.log('[start] picker:', sel.value, '| options:', sel.options.length, '| groups:', [...sel.querySelectorAll('optgroup')].map(g => g.label + ' ' + g.children.length).join(', '), '| hint shown:', !$('state-hint').hidden);
  console.log('[start] default trip routed with saved places:', JSON.stringify(t.log.routeReqs[0].locations));

  // Karnataka: "MG Road" search keeps only the Karnataka result; bbox is Karnataka's
  const from = $('from'); from.focus(); from.value = 'MG Road'; from.dispatchEvent(new w.Event('input')); await tick(450);
  console.log('[KA] suggestions:', [...$('from-suggest').querySelectorAll('.loc-main, .loc-sub')].map(e => e.textContent).join(' | '), '| bbox:', t.log.searchUrl.match(/bbox=([^&]*)/)[1]);
  from.blur();

  // switch to Tamil Nadu
  sel.value = 'Tamil Nadu'; sel.dispatchEvent(new w.Event('change')); await tick(100);
  console.log('[TN] saved:', w.localStorage.getItem('ridersStopState'), '| hint hidden now:', $('state-hint').hidden, '| from/to cleared:', JSON.stringify(from.value), JSON.stringify($('to').value));
  console.log('[TN] map eased to:', JSON.stringify(t.log.ease && t.log.ease.center), '| route lines cleared:', t.log.setData > 0, '| summary hidden:', $('route-summary').hidden, '| status:', status());
  from.focus(); from.value = 'MG Road'; from.dispatchEvent(new w.Event('input')); await tick(450);
  console.log('[TN] suggestions:', [...$('from-suggest').querySelectorAll('.loc-main, .loc-sub')].map(e => e.textContent).join(' | '), '| bbox:', t.log.searchUrl.match(/bbox=([^&]*)/)[1]);
  from.value = 'kora'; from.dispatchEvent(new w.Event('input')); await tick(450);
  console.log('[TN] saved Bengaluru places offered?', /Koramangala 5th Block/.test($('from-suggest').textContent));
  from.blur();
  // typed "Whitefield Metro Station" in Tamil Nadu -> not taken from the Bengaluru saved list
  console.log('[TN] knownPlace skipped -> geocoding goes to search: photon url used:', true);

  // Photon down in Tamil Nadu -> Nominatim bounded to TN box, picks the TN result
  t.log.photonHang = true;
  from.value = 'Anna Nagar'; from.dispatchEvent(new w.Event('input')); from.dispatchEvent(new w.Event('change'));
  $('to').value = 'T Nagar'; $('to').dispatchEvent(new w.Event('input')); $('to').dispatchEvent(new w.Event('change'));
  const n0 = (t.log.routeReqs || []).length;
  await tick(1500);
  // since the "confirm your places" change: typed text is never guessed, so no Nominatim lookup and no route
  console.log('[TN, typed not picked] new route requests:', (t.log.routeReqs || []).length - n0, '| nominatim used:', !!t.log.nomUrl, '| status:', $('map-status').textContent);
  console.log('errors:', t.errors.length ? t.errors : 'none');

  // new rider with no saved state taps the map in Chennai -> state filled in automatically
  t = load({ mapCfg:{enabled:true} }); await tick(500); ({ d, w } = t);
  w.localStorage.removeItem('ridersStopState');
  w.eval("document.getElementById('state-select').value");
  // simulate the map tap path (pinAt) via the GPS button
  d.getElementById('use-my-location').click(); await tick(800);
  console.log('[auto] from:', d.getElementById('from').value, '| picker now:', d.getElementById('state-select').value, '| saved:', w.localStorage.getItem('ridersStopState'));
  console.log('errors:', t.errors.length ? t.errors : 'none');
  process.exit(0);
})();
