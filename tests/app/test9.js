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
      return json(url.includes('Nowhere') ? [] : [{ lat:'12.9800', lon:'77.6400', display_name:'Somewhere' }]);
    }
    if (url.includes('nominatim.openstreetmap.org/reverse')){ log.nomReverse = (log.nomReverse||0)+1; return json({ name:'', address:{ house_number:'5', road:'CMH Road', suburb:'Indiranagar', city:'Bengaluru' } }); }
    if (url.includes('/api/?')){
      log.searchUrl = url;
      if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('aborted'), {name:'AbortError'});
      return json({ features:[ photonFeature('Koramangala 5th Block','Bengaluru',12.93,77.62), photonFeature('Koramangala <b>x</b>','Bengaluru',12.94,77.63), photonFeature('Koramangala Lahore','Lahore',31.5,74.3,'PK') ] });
    }
    if (url.includes('/reverse?')) return json({ features:[{ properties:{ housenumber:'12', street:'80 Feet Road', locality:'Koramangala', city:'Bengaluru' } }] });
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
  // Photon hangs (like today): defaults resolve from saved places, no wait, routes drawn
  let t = load({ mapCfg:{enabled:true} }); t.log.photonHang = true;
  await t.w.eval('0'); await tick(600);
  await pickDemoTrip(t, tick);
  let { d, w } = t;
  const status = () => d.getElementById('map-status').hidden ? '(none)' : d.getElementById('map-status').textContent;
  const rq = t.log.routeReqs && t.log.routeReqs[0];
  console.log('[down] default trip -> route requests:', (t.log.routeReqs||[]).length, '| from/to points:', rq && JSON.stringify(rq.locations), '| photon calls:', t.log.photonCalls || 0, '| status:', status());
  console.log('[down] route cards:', names(d).join(' / '));

  // typed place not in saved list -> Photon times out (5 s) -> Nominatim
  const from = d.getElementById('from');
  from.value = 'Cubbon Park'; from.dispatchEvent(new w.Event('input')); from.dispatchEvent(new w.Event('change'));
  w.eval("(function(){ const ev = new Event('input'); })()");
  // force a re-route with the typed text (drop the old resolved point the way typing does)
  await tick(50);
  const before = (t.log.routeReqs||[]).length;
  const t0 = Date.now();
  await new Promise(r => { const iv = setInterval(() => { if ((t.log.routeReqs||[]).length > before || Date.now() - t0 > 9000){ clearInterval(iv); r(); } }, 100); });
  console.log('[down] typed "Cubbon Park": nominatim asked for', JSON.stringify(t.log.nomSearch), '| new route request:', (t.log.routeReqs||[]).length > before, '| after ~', Math.round((Date.now()-t0)/1000), 's | origin:', JSON.stringify((t.log.routeReqs||[]).slice(-1)[0].locations[0]));

  // suggestions while Photon is down -> saved places, instantly, picking one sets a fixed point
  from.focus(); from.value = 'kora'; from.dispatchEvent(new w.Event('input')); await tick(450);
  const box = d.getElementById('from-suggest');
  console.log('[down] suggestions:', box.classList.contains('show'), '|', box.textContent.replace(/\s+/g,' ').trim(), '| nominatim used for typing?', (t.log.nomSearch||[]).includes('kora'));
  box.querySelector('button').click(); await tick(100);
  console.log('[down] picked ->', from.value, '| route origin:', JSON.stringify((t.log.routeReqs||[]).slice(-1)[0].locations[0]));

  // tap the map while Photon is down -> address from Nominatim
  w.eval("document.getElementById('to').value = ''");
  console.log('[down] errors:', t.errors.length ? t.errors : 'none');

  // both services down, unknown place -> honest message
  t = load({ mapCfg:{enabled:true} }); t.log.photonHang = true; t.log.nomDown = true;
  await tick(100); ({ d, w } = t);
  d.getElementById('from').value = 'Nowhere Lane'; d.getElementById('from').dispatchEvent(new w.Event('input')); d.getElementById('from').dispatchEvent(new w.Event('change'));
  await tick(6500);
  console.log('[both down] status:', status());
  // Photon up but no match -> "Couldn't find"
  t = load({ mapCfg:{enabled:true} }); t.log.nomDown = false;
  await tick(100); ({ d, w } = t);
  w.fetch = (orig => async (url, o) => String(url).includes('/api/?') ? ({ ok:true, status:200, json: async()=>({features:[]}) }) : orig(url, o))(w.fetch);
  d.getElementById('to').value = 'Nowhere Lane'; d.getElementById('to').dispatchEvent(new w.Event('input')); d.getElementById('to').dispatchEvent(new w.Event('change'));
  await tick(800);
  console.log('[no match] status:', status());
  console.log('errors:', t.errors.length ? t.errors : 'none');
  process.exit(0);
})();
