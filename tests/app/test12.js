// Before / after the two search fixes, with MOCK Worker answers modelled on the real
// diagnostic responses (same names, areas and coordinates; street lines are illustrative).
//   node test12.js <www> <maps.js to load>
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const [root, mapsFile] = process.argv.slice(2);
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const R = (name, locality, type, lat, lon, line2) => ({ id: name + lat, name, line1: name, line2, locality, city: 'Delhi', state: 'Delhi', country: 'India', type, lat, lon });
const REAL = {
  'karol bagh, new delhi': [R('Novotel New Delhi City Centre', 'Karol Bagh', 'amenity', 28.646908, 77.206437, 'Asaf Ali Road, Karol Bagh, New Delhi, Delhi, India'),
    R('New Patel Nagar', 'New Patel Nagar', 'suburb', 28.652423, 77.155366, 'Delhi, Delhi, India'), R('New Ashok Park', 'New Ashok Park', 'suburb', 28.671458, 77.15265, 'Delhi, Delhi, India'),
    R('New Moti Nagar', 'New Moti Nagar', 'suburb', 28.663721, 77.142878, 'Delhi, Delhi, India'), R('New Rajendra Nagar', 'New Rajendra Nagar', 'suburb', 28.63574, 77.181033, 'Delhi, Delhi, India')],
  'karol bagh': [R('Karol Bagh', 'Karol Bagh', 'suburb', 28.652998, 77.189023, 'Delhi, Delhi, India')],
  'patel nagar': [R('Patel Nagar', 'Patel Nagar', 'amenity', 28.645013, 77.169282, 'Patel Road, Patel Nagar, Delhi, Delhi, India'),
    R('Patel Nagar', 'Patel Nagar', 'amenity', 28.659809, 77.156957, 'Shadipur Main Road, Patel Nagar, Delhi, Delhi, India'),
    R('Patel Nagar', 'Patel Nagar', 'suburb', 28.64962, 77.164364, 'Delhi, Delhi, India'),
    R('Patel Nagar Railway Station', 'Patel Nagar', 'amenity', 28.661449, 77.157926, 'Railway Colony, Patel Nagar, Delhi, Delhi, India'),
    R('West Patel Nagar', 'West Patel Nagar', 'suburb', 28.651928, 77.162923, 'Delhi, Delhi, India')],
};
function load(){
  const log = { sent: [] }, errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/scrollTo|stylesheet|navigation/i.test(e.message)) errors.push(e.message); });
  const html = read('index.html').replace(/<link rel="stylesheet"[^>]*>/g, '')
    .replace(/<script src="(js\/[a-z.]+|vendor\/capacitor\.js)"><\/script>/g, (m, f) =>
      f === 'js/config.js' ? `<script>window.RIDERS_STOP_CONFIG={map:{enabled:true,searchProxyUrl:'https://proxy.test'},region:'IN'}</script>`
      : '<script>' + (f === 'js/maps.js' ? fs.readFileSync(mapsFile, 'utf8') : read(f)) + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: 'http://localhost:8080/', pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {}; w.localStorage.setItem('ridersStopState', 'Delhi');
      class Ev { on(){ return this; } once(e, f){ if (e === 'load') setTimeout(f, 5); return this; } }
      class Map extends Ev { constructor(o){ super(); this.c = { lng: o.center[0], lat: o.center[1] }; this.touchZoomRotate = { disableRotation(){} }; this.s = {}; }
        addControl(){} addSource(i, s){ this.s[i] = { setData(){} }; } getSource(i){ return this.s[i]; } addLayer(){} getCenter(){ return this.c; } easeTo(){} fitBounds(){} remove(){} }
      class Marker extends Ev { constructor(){ super(); this.el = w.document.createElement('div'); } setLngLat(l){ this.ll = l; return this; } addTo(){ return this; } remove(){} getElement(){ return this.el; } }
      w.maplibregl = { Map, Marker, LngLatBounds: class { extend(){ return this; } }, NavigationControl: class {}, AttributionControl: class {} };
      w.fetch = async (url, o = {}) => {
        const ok = b => ({ ok: true, status: 200, json: async () => b, headers: { get: () => null } });
        if (String(url).startsWith('https://proxy.test')){ const b = JSON.parse(o.body); log.sent.push(b.text); return ok({ results: REAL[b.text.toLowerCase()] || [] }); }
        if (String(url).endsWith('/route')) return ok({ trip: { summary: { length: 5, time: 900 }, legs: [{ shape: '', maneuvers: [] }] } });
        return ok({ features: [] });
      };
    } });
  return { w: dom.window, d: dom.window.document, log, errors };
}
(async () => {
  const t = load(); await tick(150);
  for (const q of ['Karol Bagh, New Delhi', 'Patel Nagar']){
    const el = t.d.getElementById('from'); el.focus(); el.value = q; el.dispatchEvent(new t.w.Event('input')); await tick(480);
    console.log(`\n  typed "${q}"  →  sent to Geoapify: "${t.log.sent.slice(-1)[0]}"`);
    [...t.d.querySelectorAll('#from-suggest button.loc-item')].forEach((b, i) =>
      console.log(`    ${i + 1}. ${b.querySelector('.loc-main').textContent.padEnd(30)} ${b.querySelector('.loc-sub') ? b.querySelector('.loc-sub').textContent : ''}`));
  }
  console.log('\n  errors:', t.errors.length ? t.errors : 'none');
  process.exit();
})();
