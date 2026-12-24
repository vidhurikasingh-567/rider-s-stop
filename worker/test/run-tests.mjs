// Local Worker tests: SIMULATED Geoapify and SIMULATED Firebase keys only.
// Runs the real Worker code in wrangler's local runtime (workerd + local SQLite Durable Object).
// Nothing is deployed and no real service is called.
//   node test/run-tests.mjs
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFake, PLACES } from './fake-services.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FAKE_PORT = 8788, W_PORT = 8787;
const W = `http://127.0.0.1:${W_PORT}`, FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const ORIGIN = 'https://rider-s-stop-cd277.web.app';
const FAKE_KEY = 'SIMULATED-geoapify-key-0f3a9c', ADMIN = 'SIMULATED-admin-token-0123456789abcdef0123', SALT = 'SIMULATED-ip-salt-0123456789abcdef0123456';

const results = [];
let group = '';
function check(name, ok, detail){
  results.push({ group, name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail) : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ wrangler dev control
let worker = null, logs = '';
async function startWorker(persist, vars){
  const all = Object.assign({
    GEOAPIFY_BASE: FAKE, FIREBASE_JWKS_URL: FAKE + '/jwks',
    GEOAPIFY_KEY: FAKE_KEY, ADMIN_TOKEN: ADMIN, IP_SALT: SALT,
    PROVIDER_TIMEOUT_MS: '1000', PAUSE_AUTH_SECONDS: '2', PAUSE_BUSY_SECONDS: '2', PAUSE_ERROR_SECONDS: '2',
  }, vars);
  const args = [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(W_PORT),
    '--persist-to', persist, '--show-interactive-dev-session=false', '--log-level', 'log'];
  for (const [k, v] of Object.entries(all)) if (v != null) args.push('--var', `${k}:${v}`);
  worker = spawn(process.execPath, args, { cwd: ROOT, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1' }) });
  worker.stdout.on('data', d => { logs += d; });
  worker.stderr.on('data', d => { logs += d; });
  for (let i = 0; i < 120; i++){
    await sleep(500);
    try{ const r = await fetch(W + '/v1/health'); if (r.ok) return; }catch(e){}
  }
  throw new Error('Worker did not start:\n' + logs.slice(-2000));
}
async function stopWorker(){
  if (!worker) return;
  try{ execSync(`taskkill /pid ${worker.pid} /T /F`, { stdio: 'ignore' }); }catch(e){ worker.kill('SIGKILL'); }
  worker = null;
  await sleep(1500);
}

// ------------------------------------------------------------------ request helpers
let ipSeq = 0;
async function ac(params, { ip = '198.18.' + (Math.floor(ipSeq / 250) % 250) + '.' + (ipSeq++ % 250), origin = ORIGIN, token, method = 'POST', raw, type = 'application/json' } = {}){
  const h = { 'CF-Connecting-IP': ip, 'Content-Type': type };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(W + '/v1/autocomplete', { method, headers: h, body: method === 'GET' ? undefined : (raw != null ? raw : JSON.stringify(params)) });
  const text = await r.text();
  let body = null; try{ body = JSON.parse(text); }catch(e){}
  return { status: r.status, body, text, headers: r.headers };
}
const fakeStats = async () => (await fetch(FAKE + '/__stats')).json();
const fakeMode = (m, delay) => fetch(FAKE + '/__mode?m=' + m + (delay ? '&delay=' + delay : ''));
const fakeReset = () => fetch(FAKE + '/__reset');
async function admin(token, ip = '198.51.100.9', method = 'GET', p = '/v1/admin/status'){
  const h = { 'CF-Connecting-IP': ip }; if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(W + p, { method, headers: h });
  let body = null; try{ body = await r.json(); }catch(e){}
  return { status: r.status, body };
}
const DELHI_BBOX = '76.64,28.20,77.55,28.08'.split(',');   // deliberately wrong order, see test
const BBOX = '76.64,28.20,77.55,29.08';

// ------------------------------------------------------------------ tests
async function main(){
  const fake = await startFake(FAKE_PORT);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-worker-'));
  const now = () => Math.floor(Date.now() / 1000);
  const goodClaims = (sub = 'user-A', extra = {}) => Object.assign({
    aud: 'rider-s-stop-cd277', iss: 'https://securetoken.google.com/rider-s-stop-cd277',
    sub, iat: now() - 10, exp: now() + 3600, auth_time: now() - 10,
  }, extra);

  try{
    // ============================================================== instance 1: development mode
    await startWorker(path.join(tmp, 'p1'), {});

    group = 'basics';
    let r = await fetch(W + '/v1/health').then(x => x.json());
    check('health says development mode (anonymous)', r.authMode === 'development-anonymous', r);

    r = await ac({ text: 'Karol Bagh, New Delhi', bbox: BBOX });
    let st = await fakeStats();
    check('Karol Bagh, New Delhi → 200 from Geoapify (simulated)', r.status === 200 && r.body.source === 'geoapify', r.status);
    check('first result is Karol Bagh', r.body && r.body.results[0] && r.body.results[0].name === 'Karol Bagh', r.body);
    const kb = PLACES.find(p => p.place_id === 'p-karolbagh');
    check('coordinates passed through unchanged', r.body.results[0].lat === kb.lat && r.body.results[0].lon === kb.lon, r.body.results[0]);
    check('duplicates removed', new Set(r.body.results.map(x => x.id)).size === r.body.results.length, r.body.results.map(x => x.id));
    check('non-India result dropped', !r.body.results.some(x => x.id === 'p-abroad'));
    check('at most 5 results', r.body.results.length <= 5);
    check('locality / city / state / country present', ['locality', 'city', 'state', 'country'].every(k => r.body.results[0][k]), r.body.results[0]);
    check('Geoapify attribution included', /Geoapify/.test(r.body.attribution));
    check('key added by the Worker (fake saw the secret)', st.keysSeen.length === 1 && st.keysSeen[0] === FAKE_KEY);
    check('key NOT in the response', !r.text.includes(FAKE_KEY));
    check('India filter + state box forced by the Worker', st.lastQuery.filter === 'rect:' + BBOX + '|countrycode:in', st.lastQuery);
    check('limit 5, lang en, json fixed by the Worker', st.lastQuery.limit === '5' && st.lastQuery.lang === 'en' && st.lastQuery.format === 'json', st.lastQuery);
    check('no-store on responses', r.headers.get('cache-control') === 'no-store');
    check('CORS allows the app origin only', r.headers.get('access-control-allow-origin') === ORIGIN);

    for (const [q, want] of [['Karol Bagh Metro Station', 'p-karolbagh-metro'], ['Patel Nagar', 'p-patelnagar'], ['Anand Vihar', 'p-anandvihar'], ['IGDTUW, Delhi', 'p-igdtuw'], ['karol bag', 'p-karolbagh'], ['anand vi', 'p-anandvihar']]){
      const x = await ac({ text: q, bbox: BBOX });
      check(`"${q}" → ${want} (simulated data)`, x.status === 200 && x.body.results.some(p => p.id === want), x.body);
    }

    group = 'cache';
    await fakeReset();
    r = await ac({ text: 'Karol Bagh, New Delhi', bbox: BBOX });
    st = await fakeStats();
    check('repeat search served from server cache', r.body.source === 'cache' && st.geoapifyCalls === 0, { src: r.body.source, calls: st.geoapifyCalls });
    r = await ac({ text: '  karol   BAGH, new delhi ', bbox: BBOX });
    st = await fakeStats();
    check('same search with different case/spaces also cached', r.body.source === 'cache' && st.geoapifyCalls === 0);
    check('cached answer keeps the Geoapify + OpenStreetMap credit', /Geoapify/.test(r.body.attribution) && /OpenStreetMap/.test(r.body.attribution) && r.body.attributionLinks.some(l => l.url === 'https://www.geoapify.com/') && r.body.attributionLinks.some(l => l.url === 'https://www.openstreetmap.org/copyright'), r.body);

    group = 'privacy';
    await ac({ text: 'Patel Nagar Metro', lat: 28.651234, lon: 77.190987 });
    st = await fakeStats();
    check('location rounded to 2 decimals before Geoapify', st.lastQuery.bias === 'proximity:77.19,28.65|countrycode:in', st.lastQuery.bias);
    await ac({ text: 'Patel Nagar no location' });
    st = await fakeStats();
    check('no location sent when the app sends none', st.lastQuery.bias === 'countrycode:in', st.lastQuery.bias);

    group = 'validation';
    await fakeReset();
    const bad = [
      [{}, 'missing text'], [{ text: 'k' }, '1 character'], [{ text: 'x'.repeat(101) }, '101 characters'],
      [{ text: 'karol', apiKey: 'steal' }, 'extra parameter (apiKey)'], [{ text: 'karol', limit: '100' }, 'extra parameter (limit)'],
      [{ text: 'karol', bbox: '1,2,3,4' }, 'box outside India'], [{ text: 'karol', bbox: DELHI_BBOX.join(',') }, 'box upside down'],
      [{ text: 'karol', bbox: 'a,b,c,d' }, 'box not numbers'], [{ text: 'karol', lat: 28.6 }, 'lat without lon'],
      [{ text: 'karol', lat: 51.5, lon: -0.1 }, 'location outside India'],
    ];
    for (const [p, why] of bad){
      const x = await ac(p);
      check(`rejected: ${why}`, x.status === 400, x.status);
    }
    check('rejected: text as a number', (await ac({ text: 12345 })).status === 400);
    check('rejected: lat as a string', (await ac({ text: 'karol', lat: '28.6', lon: '77.2' })).status === 400);
    check('rejected: broken JSON', (await ac(null, { raw: '{"text":' })).status === 400);
    check('rejected: JSON array', (await ac(null, { raw: '["karol"]' })).status === 400);
    check('rejected: wrong content type', (await ac({ text: 'karol' }, { type: 'text/plain' })).status === 400);
    check('rejected: body over 2 KB', (await ac(null, { raw: JSON.stringify({ text: 'karol', pad: 'x'.repeat(3000) }) })).status === 400);
    check('no Geoapify calls for rejected requests', (await fakeStats()).geoapifyCalls === 0);

    group = 'origin';
    r = await ac({ text: 'karol' }, { origin: null });
    check('no Origin header → 403', r.status === 403);
    r = await ac({ text: 'karol' }, { origin: 'https://evil.example' });
    check('unknown origin → 403', r.status === 403);
    let pre = await fetch(W + '/v1/autocomplete', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    check('preflight from the app → 204', pre.status === 204);
    pre = await fetch(W + '/v1/autocomplete?text=karol', { method: 'GET', headers: { Origin: ORIGIN } });
    check('GET (text in URL) → 405', pre.status === 405);

    group = 'provider errors';
    await fakeMode('empty');
    r = await ac({ text: 'Nowhere Placename' });
    check('empty result → 200 with no results (not an outage)', r.status === 200 && r.body.results.length === 0, r);
    await fakeMode('ok');
    r = await ac({ text: 'Karol Bagh Metro' });
    check('after an empty result, the next search still reaches Geoapify', r.status === 200 && r.body.source === 'geoapify');

    await fakeMode('401');
    r = await ac({ text: 'Patel Nagar 401' });
    check('invalid key (401) → 503 provider_unavailable', r.status === 503 && r.body.error === 'provider_unavailable', r.body);
    check('Geoapify error text is not passed on', !/Invalid apiKey/i.test(r.text));
    await fakeReset();
    r = await ac({ text: 'Patel Nagar after 401' });
    check('after a bad key, Geoapify is paused (no call, no credit)', r.status === 503 && (await fakeStats()).geoapifyCalls === 0);
    await sleep(2300); await fakeMode('ok');
    r = await ac({ text: 'Patel Nagar recovered' });
    check('pause ends and search recovers', r.status === 200, r.status);

    await fakeMode('403');
    r = await ac({ text: 'Anand 403' });
    check('403 → 503 provider_unavailable', r.status === 503);
    await sleep(2300);

    await fakeMode('429');
    r = await ac({ text: 'Anand 429' });
    check('Geoapify 429 → 503 provider_busy with Retry-After', r.status === 503 && r.body.error === 'provider_busy' && r.headers.get('retry-after'), r.body);
    await fakeReset();
    r = await ac({ text: 'Anand after 429' });
    check('after a 429, Geoapify is paused (no repeated calls)', r.status === 503 && (await fakeStats()).geoapifyCalls === 0);
    await sleep(2300);

    await fakeMode('500'); await fakeReset();
    const e1 = await ac({ text: 'err one' }), e2 = await ac({ text: 'err two' }), e3 = await ac({ text: 'err three' });
    check('server errors → 502 provider_error', [e1, e2, e3].every(x => x.status === 502), [e1.status, e2.status, e3.status]);
    const e4 = await ac({ text: 'err four' });
    check('3 server errors in a row → paused, 4th not sent', e4.status === 503 && (await fakeStats()).geoapifyCalls === 3, { s: e4.status, calls: (await fakeStats()).geoapifyCalls });
    await sleep(2300);

    await fakeMode('slow'); await fakeReset();
    const t0 = Date.now();
    r = await ac({ text: 'slow network' });
    check('slow Geoapify → 504 after the time limit (1 s in test)', r.status === 504 && Date.now() - t0 < 3500, { s: r.status, ms: Date.now() - t0 });
    check('timeout is not retried', (await fakeStats()).geoapifyCalls === 1);

    await fakeMode('reset'); await fakeReset();
    let before = (await admin(ADMIN)).body.credits.used;
    r = await ac({ text: 'connection drop' });
    let after = (await admin(ADMIN)).body.credits.used;
    st = await fakeStats();
    check('network error → exactly one retry', st.geoapifyCalls === 2, st.geoapifyCalls);
    check('the retry reserved its own credit', after - before === 2, { before, after });
    check('then 502 provider_error', r.status === 502);
    await sleep(2300); await fakeMode('ok');

    group = 'rate limits';
    // per-IP: 30/minute here. Cache hits count too, so one IP can't flood the store.
    const ipCodes = [];
    for (let i = 0; i < 31; i++) ipCodes.push((await ac({ text: 'Karol Bagh, New Delhi', bbox: BBOX }, { ip: '203.0.113.77' })).status);
    check('per-IP: 30 requests a minute allowed, 31st → 429', ipCodes.slice(0, 30).every(s => s === 200) && ipCodes[30] === 429, ipCodes.slice(28));
    r = await ac({ text: 'Karol Bagh, New Delhi', bbox: BBOX }, { ip: '203.0.113.78' });
    check('another IP is not affected', r.status === 200);

    group = 'admin';
    check('no token → 401', (await admin(null)).status === 401);
    check('wrong token → 401', (await admin('x'.repeat(40))).status === 401);
    for (let i = 0; i < 5; i++) await admin('wrong-' + i, '198.51.100.50');
    const lock = await admin(ADMIN, '198.51.100.50');
    check('after 5 wrong tries from one IP → locked (even with the right token)', lock.status === 429, lock.status);
    const ok = await admin(ADMIN, '198.51.100.51');
    check('right token from another IP → status', ok.status === 200 && ok.body.credits && ok.body.credits.limit === 2000, ok.body);
    check('status labels development mode', /development mode/.test(ok.body.authMode) && /not authentication/.test(ok.body.authMode));
    check('status shows today\'s counts', ok.body.today && ok.body.today.cache_hit >= 2, ok.body.today);
    check('no reset: POST → 405', (await admin(ADMIN, '198.51.100.52', 'POST')).status === 405);
    check('no reset endpoint exists', (await admin(ADMIN, '198.51.100.52', 'GET', '/v1/admin/reset')).status === 404);
    check('status does not contain the key or salt', !JSON.stringify(ok.body).includes(FAKE_KEY) && !JSON.stringify(ok.body).includes(SALT));

    group = 'dev-mode auth';
    r = await ac({ text: 'Patel Nagar' }, { token: '1234' });
    check('demo code "1234" as a token → 401 (not accepted as identity)', r.status === 401);
    r = await ac({ text: 'Patel Nagar' }, { token: fake.signToken(goodClaims(), { attacker: true }) });
    check('forged token → 401 even in development mode', r.status === 401);

    await stopWorker();

    // ============================================================== instance 2: real 2,000 / 1,800 limits under load
    group = 'credit limit';
    const p2 = path.join(tmp, 'p2');
    const mark2 = logs.length;
    await startWorker(p2, { IP_PER_MINUTE: '1000', IP_PER_DAY: '100000', PROVIDER_TIMEOUT_MS: '60000' });
    await fakeMode('unique'); await fakeReset();
    const N = 2100;
    const reqs = [];
    for (let i = 0; i < N; i++) reqs.push(ac({ text: 'unique place ' + i }, { ip: '10.0.' + Math.floor(i / 20) + '.' + (i % 20) }));
    const all = await Promise.all(reqs);
    const dist = {}; for (const x of all){ const k = x.status + ':' + (x.body && (x.body.error || x.body.source)); dist[k] = (dist[k] || 0) + 1; }
    console.log('  status counts:', JSON.stringify(dist));
    const ok200 = all.filter(x => x.status === 200).length, lim = all.filter(x => x.status === 429 && x.body && x.body.error === 'daily_limit').length;
    st = await fakeStats();
    let s2 = (await admin(ADMIN)).body;
    check(`${N} simultaneous new searches → exactly 2000 sent to Geoapify`, st.geoapifyCalls === 2000, st.geoapifyCalls);
    check('exactly 2000 answered, 100 got daily_limit', ok200 === 2000 && lim === 100, { ok200, lim });
    check('server counter = 2000, stopped, warning on', s2.credits.used === 2000 && s2.credits.stopped && s2.credits.warning, s2.credits);
    const l2 = logs.slice(mark2);
    check('warning logged once at 1800', (l2.match(/"ev":"credit_warning"/g) || []).length === 1 && /"used":1800/.test(l2), (l2.match(/credit_warning[^\n]*/g) || []));
    r = await ac({ text: 'unique place 5' });
    check('cached search still works after the limit (no credit)', r.status === 200 && r.body.source === 'cache');
    r = await ac({ text: 'brand new after limit' });
    check('new search after the limit → 429 daily_limit with Retry-After', r.status === 429 && r.body.error === 'daily_limit' && Number(r.headers.get('retry-after')) > 0);

    group = 'persistence';
    await stopWorker();
    await startWorker(p2, { IP_PER_MINUTE: '1000', IP_PER_DAY: '100000' });
    await fakeReset();
    s2 = (await admin(ADMIN)).body;
    check('after restart: counter still 2000', s2.credits.used === 2000, s2.credits);
    r = await ac({ text: 'another brand new' });
    check('after restart: still stopped (no Geoapify call)', r.status === 429 && (await fakeStats()).geoapifyCalls === 0);
    r = await ac({ text: 'unique place 7' });
    check('after restart: server cache survived', r.status === 200 && r.body.source === 'cache');
    check('after restart: cached answer still carries the credit', /Geoapify/.test(r.body.attribution) && /OpenStreetMap/.test(r.body.attribution));
    await stopWorker();

    // ============================================================== instance 3: REQUIRE_AUTH=true
    group = 'auth required';
    const p3 = path.join(tmp, 'p3');
    const authVars = { REQUIRE_AUTH: 'true', USER_PER_DAY: '3', IP_PER_DAY: '5' };
    await startWorker(p3, authVars);
    await fakeMode('ok');
    r = await fetch(W + '/v1/health').then(x => x.json());
    check('health says auth required', r.authMode === 'required');
    const cases = [
      [null, 'no token (as with demo sign-in)', 'auth_required'],
      ['1234', 'demo OTP "1234"', 'invalid_token'],
      ['not.a.jwt', 'garbage', 'invalid_token'],
      [fake.signToken(goodClaims(), { attacker: true }), 'signed with another key', 'invalid_token'],
      [fake.signToken(goodClaims('u', { aud: 'other-project' })), 'other Firebase project', 'invalid_token'],
      [fake.signToken(goodClaims('u', { iss: 'https://evil.example' })), 'wrong issuer', 'invalid_token'],
      [fake.signToken(goodClaims('u', { exp: now() - 3600, iat: now() - 7200 })), 'expired', 'invalid_token'],
      [fake.signToken(goodClaims('u', { iat: now() + 3600 })), 'issued in the future', 'invalid_token'],
      [fake.signToken(goodClaims('')), 'empty user id', 'invalid_token'],
      [fake.signToken(goodClaims(), { alg: 'none' }), 'alg "none"', 'invalid_token'],
      [fake.signToken(goodClaims(), { kid: 'unknown-kid' }), 'unknown key id', 'invalid_token'],
    ];
    await fakeReset();
    for (const [tok, why, code] of cases){
      const x = await ac({ text: 'Karol Bagh' }, { token: tok || undefined, ip: '192.0.2.200' });
      check(`rejected: ${why} → 401 ${code}`, x.status === 401 && x.body.error === code, x.body);
    }
    check('no Geoapify calls for rejected tokens', (await fakeStats()).geoapifyCalls === 0);

    const tokA = fake.signToken(goodClaims('user-A')), tokB = fake.signToken(goodClaims('user-B'));
    r = await ac({ text: 'Karol Bagh' }, { token: tokA, ip: '192.0.2.1' });
    check('valid test token (simulated Firebase) → 200', r.status === 200, r.body);
    await ac({ text: 'Patel Nagar' }, { token: tokA, ip: '192.0.2.2' });
    await ac({ text: 'Anand Vihar' }, { token: tokA, ip: '192.0.2.3' });
    r = await ac({ text: 'IGDTUW' }, { token: tokA, ip: '192.0.2.4' });
    check('per-user limit (3/day here) applies across IPs → 4th 429', r.status === 429 && r.body.error === 'rate_limited', r.body);
    r = await ac({ text: 'IGDTUW' }, { token: tokB, ip: '192.0.2.4' });
    check('another verified user is not affected', r.status === 200);

    const ipX = '192.0.2.99', codes = [];
    for (let i = 0; i < 6; i++) codes.push((await ac({ text: 'Karol Bagh' }, { token: fake.signToken(goodClaims('ipuser-' + i)), ip: ipX })).status);
    check('per-IP day limit (5 here) is a second layer → 6th 429', codes.slice(0, 5).every(s => s === 200) && codes[5] === 429, codes);

    group = 'persistence';
    await stopWorker();
    await startWorker(p3, authVars);
    r = await ac({ text: 'Karol Bagh' }, { token: fake.signToken(goodClaims('ipuser-9')), ip: ipX });
    check('after restart: per-IP day counter kept (still 429)', r.status === 429, r.status);
    r = await ac({ text: 'Karol Bagh' }, { token: tokA, ip: '192.0.2.5' });
    check('after restart: per-user day counter kept (still 429)', r.status === 429, r.status);
    await stopWorker();

    // ============================================================== instance 4: unsafe configuration
    group = 'configuration';
    await startWorker(path.join(tmp, 'p4'), { ADMIN_TOKEN: 'short', GEOAPIFY_KEY: null });
    check('admin token under 32 characters → admin page disabled', (await admin('short')).status === 503);
    r = await ac({ text: 'Karol Bagh' });
    check('missing Geoapify key → 503 not_configured (nothing sent)', r.status === 503 && r.body.error === 'not_configured');
    await stopWorker();

    // ============================================================== logs
    group = 'logs';
    const banned = [FAKE_KEY, ADMIN, SALT, 'Karol', 'karol', 'Patel', 'IGDTUW', '28.65', '77.19', '203.0.113', '192.0.2.', '10.0.', '198.18.', tokA.slice(0, 40)];
    const leaks = banned.filter(b => logs.includes(b));
    check('worker logs contain no key, tokens, search text, coordinates or IPs', leaks.length === 0, leaks);
  }finally{
    await stopWorker();
    await fake.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed (all against SIMULATED Geoapify / SIMULATED Firebase keys)`);
  if (failed.length){ console.log('Failed:\n' + failed.map(f => ` - [${f.group}] ${f.name}`).join('\n')); process.exitCode = 1; }
}

main().catch(e => { console.error(e); stopWorker().then(() => process.exit(1)); });
