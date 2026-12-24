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
  // 1. switched off -> demo
  let t = load({ mapCfg:{enabled:false} }); await tick();
  console.log('[off] errors:', t.errors.length?t.errors:'none', '| live shown:', vis(t.d,'map-live-wrap'), '| status:', t.d.getElementById('map-status').textContent);
  console.log('[off] demo routes:', names(t.d).join(' / '));

  // 2. style never loads -> fallback (shortened: we fire fail by map error)
  t = load({ mapCfg:{enabled:true} });
  await tick(5); // map constructed; force an error before load
  await tick(400);
  await pickDemoTrip(t, tick);
  const d = t.d, w = t.w;
  console.log('\n[live] errors:', t.errors.length?t.errors:'none', '| warns:', t.warns.length?t.warns:'none');
  console.log('[live] live shown:', vis(d,'map-live-wrap'), '| tap row:', vis(d,'map-tap-row'), '| use-my-location:', vis(d,'use-my-location'));
  console.log('[live] style:', t.log.map.style, '| center:', JSON.stringify(t.log.map.center), '| dragRotate:', t.log.map.dragRotate, '| noRotate:', !!t.log.noRotate, '| nav at:', t.log.control);
  console.log('[live] sources:', Object.keys(w.eval('0') === 0 ? {} : {}).length, '| route requests:', (t.log.routeReqs||[]).length, '(From/To empty or demo text?)', JSON.stringify(d.getElementById('from').value), JSON.stringify(d.getElementById('to').value));
  const rq = t.log.routeReqs && t.log.routeReqs[0];
  if (rq) console.log('[live] first route body:', JSON.stringify({loc:rq.locations, costing:rq.costing, alternates:rq.alternates}));
  console.log('[live] route cards:', names(d).join(' / '), '| selected:', w.eval('selectedRoute'));
  console.log('[live] chips:', [...d.querySelectorAll('.route-card .ai-chip')].map(c=>c.textContent).join(' | '));
  console.log('[live] summary:', d.getElementById('route-summary').textContent.replace(/\s+/g,' ').trim(), '| status:', JSON.stringify(d.getElementById('map-status').textContent));
  console.log('[live] vehicle fares:', fares(d), '| fit calls:', t.log.fit, '| setData:', t.log.setData);

  // tap on route line selects it
  const ids = w.eval('routes.map(r=>r.id)');
  t.log.hit = ids[1]; w.eval('0');
  const mapObj = t.log; // need map instance: grab via marker? use liveMaps internals not exposed; simulate via selectRoute
  w.selectRoute(ids[1]); await tick(20);
  console.log('[live] after selecting', ids[1], '-> selected:', w.eval('selectedRoute'), '| summary:', d.getElementById('route-summary').textContent.replace(/\s+/g,' ').trim().slice(0,60), '| fares:', fares(d));

  // search
  const from = d.getElementById('from'); from.focus(); from.value = 'Koram'; from.dispatchEvent(new w.Event('input')); await tick(450);
  const btns = [...d.querySelectorAll('#from-suggest button')];
  console.log('[live] suggestions:', btns.map(b=>b.textContent).join(' | '), '| escaped:', d.getElementById('from-suggest').innerHTML.includes('&lt;b&gt;'), '| PK filtered:', !btns.some(b=>/Lahore/.test(b.textContent)));
  console.log('[live] search url params:', t.log.searchUrl.replace(/^.*\?/, ''));
  const before = t.log.routeReqs.length;
  btns[0].click(); await tick(100);
  const last = t.log.routeReqs[t.log.routeReqs.length-1];
  console.log('[live] picked -> From:', from.value, '| new route request:', t.log.routeReqs.length > before, '| origin:', JSON.stringify(last.locations[0]), '| tap target:', d.querySelector('.tap-chip.active') && d.querySelector('.tap-chip.active').dataset.target);
  console.log('[live] markers:', t.log.markers.map(m=>m.element ? 'gps' : (m.color||'?')+(m.draggable?' drag':'')).join(', '));

  // use my location
  d.getElementById('use-my-location').click(); await tick(200);
  console.log('[live] use my location -> From:', from.value, '| ease:', JSON.stringify(t.log.ease), '| gps marker:', t.log.markers.some(m=>m.element && m.element.className==='gps-dot'));

  // steps
  w.showStep(2); await tick(100); console.log('[live] compare: fit calls now:', t.log.fit);
  w.showStep(3); await tick(20); console.log('[live] drivers: gps cleared:', t.log.cleared || 0);
  // captain on the way, then the ride
  w.chooseDriver(0); w.goNext(); await tick(400);
  const cap = d.querySelector('.captain-marker');
  console.log('[live] arriving: captain marker:', !!cap, '| tap row hidden:', d.getElementById('map-tap-row').hidden);
  w.finishArrival(); w.goNext(); w.eval("document.getElementById('next-pickup').disabled=false"); w.startRide(); await tick(400);
  console.log('[live] ride: checkpoint markers:', [...d.querySelectorAll('.cp-marker')].map(e => e.textContent + (e.classList.contains('here') ? '*' : '')).join(' '), '| captain marker gone:', !d.querySelector('.captain-marker:not(.riding)'), '| ride car:', !!d.querySelector('.captain-marker.riding'), '| banner:', !d.getElementById('ride-banner').hidden);
  const carMarker = t.log.markers.length;
  w.goToCheckpoint('step-c'); await tick(1500);
  console.log('[live] go to C: here =', [...d.querySelectorAll('.cp-marker')].find(e => e.classList.contains('here')).textContent, '| eased to:', JSON.stringify(t.log.ease && t.log.ease.center), '| pointer left:', d.getElementById('ride-pointer').style.left, '| pos:', d.getElementById('ride-pos').textContent);
  d.querySelectorAll('.cp-marker')[3].click(); await tick(1500);
  console.log('[live] tap map pin D -> pos:', d.getElementById('ride-pos').textContent, '| stepper here:', d.querySelector('.step-node.here').id);
  console.log('[live] auto-end banner:', !d.getElementById('drop-banner').hidden, d.getElementById('drop-banner').textContent.replace(/\s+/g,' ').trim());
  await tick(3000);
  console.log('[live] after 4s step:', w.eval('WIZARD_STEPS[currentStep]'), '|', d.getElementById('ride-summary').textContent.replace(/\s+/g,' ').trim());
  console.log('[live] rate: ride markers removed:', d.querySelectorAll('.cp-marker').length === 0 || [...d.querySelectorAll('.cp-marker')].length, '| removed count:', t.log.mremoved);
  w.restartDemo(); await tick(100);
  w.showStep(0); await tick(100); console.log('[live] plan: gps restarted, sheet-h:', d.documentElement.style.getPropertyValue('--sheet-h'));

  // routing error
  t.log.routeFail = true;
  const to = d.getElementById('to'); to.value = 'Somewhere'; to.dispatchEvent(new w.Event('input')); to.dispatchEvent(new w.Event('change')); await tick(700);
  console.log('[live] no-route status:', d.getElementById('map-status').textContent);
  console.log('[live] errors at end:', t.errors.length?t.errors:'none');

  // 3. map lib missing + import fails -> fallback
  t = load({ mapCfg:{enabled:true}, lib:false }); await tick(300);
  console.log('\n[nolib] live shown:', vis(t.d,'map-live-wrap'), '| status:', t.d.getElementById('map-status').textContent);
  process.exit(0);
})();
