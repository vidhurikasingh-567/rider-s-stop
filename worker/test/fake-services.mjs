// SIMULATED services for local tests only. Nothing here talks to the real Geoapify or Google.
//   /v1/geocode/autocomplete   fake Geoapify (a few Delhi places with approximate coordinates)
//   /jwks                      fake "Google" public keys for test Firebase tokens
//   /__mode?m=…  /__stats      test controls
import http from 'node:http';
import crypto from 'node:crypto';

// approximate real-world coordinates, for checking that the chosen point is passed through unchanged
export const PLACES = [
  { place_id: 'p-karolbagh', name: 'Karol Bagh', suburb: 'Karol Bagh', city: 'New Delhi', state: 'Delhi', lat: 28.6519, lon: 77.1909, result_type: 'suburb' },
  { place_id: 'p-karolbagh-metro', name: 'Karol Bagh Metro Station', suburb: 'Karol Bagh', city: 'New Delhi', state: 'Delhi', lat: 28.6440, lon: 77.1886, result_type: 'amenity' },
  { place_id: 'p-patelnagar', name: 'Patel Nagar', suburb: 'Patel Nagar', city: 'New Delhi', state: 'Delhi', lat: 28.6527, lon: 77.1618, result_type: 'suburb' },
  { place_id: 'p-patelnagar-metro', name: 'Patel Nagar Metro Station', suburb: 'East Patel Nagar', city: 'New Delhi', state: 'Delhi', lat: 28.6450, lon: 77.1693, result_type: 'amenity' },
  { place_id: 'p-anandvihar', name: 'Anand Vihar', suburb: 'Anand Vihar', city: 'Delhi', state: 'Delhi', lat: 28.6469, lon: 77.3159, result_type: 'suburb' },
  { place_id: 'p-anandvihar-isbt', name: 'Anand Vihar ISBT', suburb: 'Anand Vihar', city: 'Delhi', state: 'Delhi', lat: 28.6490, lon: 77.3150, result_type: 'amenity' },
  { place_id: 'p-igdtuw', name: 'Indira Gandhi Delhi Technical University for Women (IGDTUW)', suburb: 'Kashmere Gate', city: 'Delhi', state: 'Delhi', lat: 28.6648, lon: 77.2322, result_type: 'amenity' },
];
const compact = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// crude matcher: substring of the compacted name, or of the name without "h" (bag / bagh)
function match(text){
  const t = compact(text.split(',')[0]);
  return PLACES.filter(p => {
    const n = compact(p.name + ' ' + (p.place_id === 'p-igdtuw' ? 'igdtuw' : ''));
    return n.includes(t) || n.replace(/h/g, '').includes(t.replace(/h/g, ''));
  });
}
const asResult = p => Object.assign({ country: 'India', country_code: 'in', address_line1: p.name, address_line2: [p.suburb, p.city, p.state, 'India'].join(', ') }, p);

export function startFake(port){
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });   // attacker's key
  const kid = 'test-kid-1';
  const jwk = Object.assign(publicKey.export({ format: 'jwk' }), { kid, alg: 'RS256', use: 'sig' });

  const st = { mode: 'ok', delayMs: 0, geoapifyCalls: 0, jwksCalls: 0, lastQuery: null, keysSeen: new Set() };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/__mode'){
      st.mode = u.searchParams.get('m') || 'ok';
      st.delayMs = Number(u.searchParams.get('delay') || 0);
      res.end('ok'); return;
    }
    if (u.pathname === '/__stats'){
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ geoapifyCalls: st.geoapifyCalls, jwksCalls: st.jwksCalls, lastQuery: st.lastQuery, keysSeen: [...st.keysSeen] }));
      return;
    }
    if (u.pathname === '/__reset'){ st.geoapifyCalls = 0; st.lastQuery = null; st.keysSeen.clear(); res.end('ok'); return; }
    if (u.pathname === '/jwks'){
      st.jwksCalls++;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.end(JSON.stringify({ keys: [jwk] })); return;
    }
    if (u.pathname === '/v1/geocode/autocomplete'){
      st.geoapifyCalls++;
      st.lastQuery = Object.fromEntries([...u.searchParams].filter(([k]) => k !== 'apiKey'));
      st.keysSeen.add(u.searchParams.get('apiKey'));
      const reply = () => {
        const m = st.mode;
        if (m === 'reset'){ req.socket.destroy(); return; }
        if (m === 'slow') return;   // never answers in time (the Worker times out)
        if (/^\d{3}$/.test(m)){ res.statusCode = Number(m); res.end(JSON.stringify({ error: 'simulated ' + m, message: 'Invalid apiKey' })); return; }
        const text = u.searchParams.get('text') || '';
        let results = m === 'empty' ? [] : match(text).map(asResult);
        if (results.length){
          results = [results[0]].concat(results);   // a duplicate, to check de-duplication
          results.push(asResult({ place_id: 'p-abroad', name: text + ' (abroad)', city: 'Lahore', state: 'Punjab', lat: 31.5, lon: 74.3 }));
          results[results.length - 1].country_code = 'pk';
        }
        if (m === 'unique') results = [asResult({ place_id: 'u-' + text, name: 'Place ' + text, city: 'Delhi', state: 'Delhi', lat: 28.6, lon: 77.2 })];
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ results, query: { text } }));
      };
      if (st.delayMs) setTimeout(reply, st.delayMs); else reply();
      return;
    }
    res.statusCode = 404; res.end();
  });

  const b64u = b => Buffer.from(b).toString('base64url');
  function signToken(claims, opts = {}){
    const header = { alg: opts.alg || 'RS256', kid: opts.kid || kid, typ: 'JWT' };
    const data = b64u(JSON.stringify(header)) + '.' + b64u(JSON.stringify(claims));
    if (opts.alg === 'none') return data + '.';
    const sig = crypto.sign('sha256', Buffer.from(data), opts.attacker ? other.privateKey : privateKey);
    return data + '.' + b64u(sig);
  }

  return new Promise(res => server.listen(port, '127.0.0.1', () => res({ server, st, signToken, close: () => new Promise(r => server.close(r)) })));
}
