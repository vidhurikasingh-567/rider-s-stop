// Local tests of shared route links: the real Worker code in wrangler's local runtime
// (workerd + a local SQLite Durable Object). Nothing is deployed; no outside service is called.
//   node test/share-tests.mjs
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RS = createRequire(import.meta.url)(path.resolve(ROOT, '..', 'www', 'js', 'route-memory.js'));
const PORT = 8797, W = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'https://rider-s-stop-cd277.web.app';
const SALT = 'SIMULATED-ip-salt-0123456789abcdef0123456', ADMIN = 'SIMULATED-admin-token-0123456789abcdef0123';

const results = [];
let group = '';
function check(name, ok, detail){
  results.push({ ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail).slice(0, 300) : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let worker = null, logs = '';
async function startWorker(persist, vars){
  const all = Object.assign({ GEOAPIFY_KEY: 'SIMULATED-geoapify-key', ADMIN_TOKEN: ADMIN, IP_SALT: SALT, GEOAPIFY_BASE: 'http://127.0.0.1:9' }, vars);
  const args = [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(PORT),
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

let ipN = 0;
const freshIp = () => '198.18.7.' + (++ipN % 250);
async function call(method, p, { body, raw, ip = freshIp(), origin = ORIGIN, key, type = 'application/json' } = {}){
  const h = { 'CF-Connecting-IP': ip };
  if (origin) h.Origin = origin;
  if (key) h['X-Share-Key'] = key;
  if (body !== undefined || raw !== undefined) h['Content-Type'] = type;
  const r = await fetch(W + p, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try{ json = JSON.parse(text); }catch(e){}
  return { status: r.status, body: json, text, headers: r.headers };
}

// a route in Bengaluru (MG Road towards Cubbon Park), as the app would send it
const PATH = [];
for (let i = 0; i <= 40; i++) PATH.push({ lat: 12.9755 + i * 0.00002, lng: 77.6066 - i * 0.00034 });
const route = (extra = {}) => Object.assign({
  name: 'Test shortcut', from: 'MG Road', to: 'Cubbon Park', poly: RS.encode(PATH), distanceM: 999999,
  travelSec: 540, estSec: 600, status: 'personal', check: 'matched', warnings: ['narrow'], vehicle: 'car',
  recordedMonth: '2026-12', ownerName: null, endsHidden: true, expiryDays: 7,
}, extra);

async function main(){
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-share-'));
  try{
    await startWorker(path.join(tmp, 'p1'), { SHARE_PER_IP_DAY: '3', SHARE_MAX_ACTIVE: '12', SHARE_READ_PER_IP_MINUTE: '25' });

    group = 'create';
    const c = await call('POST', '/v1/routes', { body: route() });
    check('valid route → 201', c.status === 201, c.body);
    check('link id is 22 characters (128 random bits)', /^[A-Za-z0-9_-]{22}$/.test(c.body && c.body.id || ''), c.body);
    check('owner key is 43 characters (256 random bits)', /^[A-Za-z0-9_-]{43}$/.test(c.body && c.body.key || ''));
    const days = (Date.parse(c.body.expiresAt) - Date.now()) / 864e5;
    check('expires in 7 days by default', days > 6.9 && days < 7.01, c.body.expiresAt);
    const c2 = await call('POST', '/v1/routes', { body: route() });
    check('two links for the same route get different ids and keys', c2.status === 201 && c2.body.id !== c.body.id && c2.body.key !== c.body.key);
    const id = c.body.id, key = c.body.key;

    group = 'view';
    const v = await call('GET', '/v1/routes/' + id, { origin: null });
    check('anyone with the link can view it (no sign-in, no origin needed)', v.status === 200, v.body);
    const back = RS.decode(v.body.route.poly);
    check('the exact path comes back (same points)', back.length === PATH.length && back.every((p, i) => Math.abs(p.lat - PATH[i].lat) < 1e-6 && Math.abs(p.lng - PATH[i].lng) < 1e-6));
    const realM = Math.round(RS.pathLength(PATH));
    check('the server measures the distance itself (ignores the 999999 sent)', Math.abs(v.body.route.distanceM - realM) <= 2, [v.body.route.distanceM, realM]);
    check('no owner name unless chosen', v.body.route.ownerName === null);
    check('the road check is labelled as the sender\'s', v.body.route.senderCheck === 'matched' && !('check' in v.body.route));
    check('the public view has no owner details (key, views)', !v.body.owner && !('views' in v.body) && !v.text.includes(key));
    check('no-store cache header', v.headers.get('cache-control') === 'no-store');
    const named = await call('POST', '/v1/routes', { body: route({ ownerName: 'Asha' }) });
    const nv = await call('GET', '/v1/routes/' + named.body.id);
    check('owner name shown only when included', nv.body.route.ownerName === 'Asha');
    const cors = await call('GET', '/v1/routes/' + id);
    check('CORS allows the website', cors.headers.get('access-control-allow-origin') === ORIGIN);
    const evil = await call('GET', '/v1/routes/' + id, { origin: 'https://evil.example' });
    check('no CORS header for other sites', !evil.headers.get('access-control-allow-origin'));

    group = 'not found';
    const rnd = await call('GET', '/v1/routes/' + 'A'.repeat(22));
    check('a guessed id → 404', rnd.status === 404);
    const bad = await call('GET', '/v1/routes/../admin');
    check('malformed id → 404', bad.status === 404);
    const odd = await call('GET', '/v1/routes/' + id + '/x');
    check('unknown sub-path → 404', odd.status === 404);

    group = 'input checks';
    const rej = async (what, b, want, opts) => { const r = await call('POST', '/v1/routes', Object.assign({ body: b }, opts)); check(what + ' → ' + want, r.status === 400 && r.body && r.body.error === want, r.body); };
    await rej('unknown field', route({ email: 'x' }), 'unknown_field');
    await rej('claiming "community verified"', route({ status: 'community' }), 'bad_status');
    const demo = await call('POST', '/v1/routes', { body: route({ status: 'demo', name: 'DEMO ROUTE – Sample', travelSec: null }) });
    check('a demo route (sample data) can be shared, and stays marked "demo"', demo.status === 201 && !!demo.body.id, demo.body);
    if (demo.status === 201){
      const g = await call('GET', '/v1/routes/' + demo.body.id);
      check('the demo link returns status "demo" and the DEMO ROUTE name', g.body.route && g.body.route.status === 'demo' && g.body.route.name === 'DEMO ROUTE – Sample', g.body.route);
      await call('DELETE', '/v1/routes/' + demo.body.id, { key: demo.body.key });   // not left live: the limits below count live links
    }
    await rej('outside India', route({ poly: RS.encode([{ lat: 51.5, lng: -0.12 }, { lat: 51.51, lng: -0.13 }]) }), 'outside_area');
    await rej('broken path', route({ poly: '??' }), 'bad_path');
    await rej('one point only', route({ poly: RS.encode([PATH[0]]) }), 'bad_path');
    await rej('unknown warning', route({ warnings: ['<script>'] }), 'bad_warnings');
    await rej('expiry not offered (2 days)', route({ expiryDays: 2 }), 'bad_expiry');
    await rej('bad vehicle', route({ vehicle: 'tank' }), 'bad_vehicle');
    await rej('bad time', route({ travelSec: -5 }), 'bad_time');
    const tooBig = await call('POST', '/v1/routes', { raw: JSON.stringify(route({ name: 'x'.repeat(70000) })) });
    check('over 64 KB → 400 too_large', tooBig.status === 400 && tooBig.body.error === 'too_large', tooBig.body);
    const wrongType = await call('POST', '/v1/routes', { raw: JSON.stringify(route()), type: 'text/plain' });
    check('wrong content type → 400', wrongType.status === 400);
    const tags = await call('POST', '/v1/routes', { body: route({ name: '<b>Mine</b>' }) });
    const tv = await call('GET', '/v1/routes/' + tags.body.id);
    check('HTML characters removed from names', tv.body.route.name === 'bMine/b' || !/[<>]/.test(tv.body.route.name), tv.body.route.name);
    const noOrigin = await call('POST', '/v1/routes', { body: route(), origin: null });
    check('create without an allowed origin → 403', noOrigin.status === 403);
    const otherOrigin = await call('POST', '/v1/routes', { body: route(), origin: 'https://evil.example' });
    check('create from another site → 403', otherOrigin.status === 403);

    group = 'reports';
    const ipR = '198.51.100.20';
    const r1 = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'closed' }, ip: ipR });
    check('report "road closed" → counted', r1.status === 200 && r1.body.counted === true, r1.body);
    const r2 = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'closed' }, ip: ipR });
    check('same network again the same day → not counted twice', r2.status === 200 && r2.body.counted === false, r2.body);
    const r3 = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'one-way' } });
    check('another network → counted', r3.body && r3.body.counted === true);
    const rbl = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'blocked' } });
    check('report "blocked or can’t get through" → counted', rbl.status === 200 && rbl.body.counted === true, rbl.body);
    const rb = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'spam' } });
    check('unknown reason → 400', rb.status === 400);
    const pv = await call('GET', '/v1/routes/' + id);
    check('the public view shows the report count only', pv.body.reports.total === 3 && !pv.body.reports.byReason, pv.body.reports);

    group = 'owner';
    const ov = await call('GET', '/v1/routes/' + id, { key });
    check('the owner key shows views and reports by reason', ov.status === 200 && ov.body.owner === true && ov.body.views >= 3
      && ov.body.reports.byReason.closed === 1 && ov.body.reports.byReason['one-way'] === 1 && ov.body.reports.byReason.blocked === 1, ov.body);
    const st1 = await call('GET', '/v1/routes/' + id + '/status');
    check('status of a live link → active, with no route data', st1.status === 200 && st1.body.active === true && !st1.text.includes('poly') && !st1.text.includes('MG Road'), st1.body);
    const ov2 = await call('GET', '/v1/routes/' + id, { key });
    check('a status check isn’t counted as a view', ov2.body.views === ov.body.views, [ov.body.views, ov2.body.views]);
    const stMissing = await call('GET', '/v1/routes/' + 'Z'.repeat(22) + '/status');
    check('status of an unknown link → 404', stMissing.status === 404);
    const stPost = await call('POST', '/v1/routes/' + id + '/status', { body: {} });
    check('status only answers GET → 405', stPost.status === 405);
    const stBare = await call('GET', '/v1/routes/status');
    check('/v1/routes/status is not a link id → 404', stBare.status === 404);
    const wrongKey = await call('GET', '/v1/routes/' + id, { key: 'B'.repeat(43) });
    check('a wrong key → 403', wrongKey.status === 403);
    const delWrong = await call('DELETE', '/v1/routes/' + id, { key: 'B'.repeat(43) });
    check('revoke with a wrong key → 403', delWrong.status === 403);
    const delNone = await call('DELETE', '/v1/routes/' + id);
    check('revoke without a key → 403', delNone.status === 403);
    const otherKey = await call('DELETE', '/v1/routes/' + id, { key: c2.body.key });
    check('another link\'s key can\'t revoke this one', otherKey.status === 403);
    const still = await call('GET', '/v1/routes/' + id);
    check('still viewable after the failed attempts', still.status === 200);

    group = 'revoke';
    const del = await call('DELETE', '/v1/routes/' + id, { key });
    check('the owner revokes the link → 200', del.status === 200 && del.body.revoked === true, del.body);
    const gone = await call('GET', '/v1/routes/' + id);
    check('revoked link → 410 link_revoked, no route data', gone.status === 410 && gone.body.error === 'link_revoked' && !gone.text.includes('poly'), gone.body);
    const goneOwner = await call('GET', '/v1/routes/' + id, { key });
    check('the route is gone for the owner too', goneOwner.status === 410);
    const repGone = await call('POST', '/v1/routes/' + id + '/report', { body: { reason: 'closed' } });
    check('reporting a revoked link → 410', repGone.status === 410);
    const stGone = await call('GET', '/v1/routes/' + id + '/status');
    check('status of a revoked link → 410 link_revoked', stGone.status === 410 && stGone.body.error === 'link_revoked', stGone.body);
    const other = await call('GET', '/v1/routes/' + c2.body.id);
    check('the other link still works', other.status === 200);

    group = 'limits';
    const ipL = '198.51.100.30';
    const made = [];
    for (let i = 0; i < 4; i++) made.push((await call('POST', '/v1/routes', { body: route(), ip: ipL })).status);
    check('4th new link from one network in a day → 429 (limit 3 here)', made.join() === '201,201,201,429', made);
    let lastStatus = 0;
    // Views are counted per clock minute. If fewer than 15 s of this minute are left, wait for the
    // next one, so all 26 views land in the same minute and the result doesn't depend on timing.
    const msLeft = 60000 - (Date.now() % 60000);
    if (msLeft < 15000) await sleep(msLeft + 250);
    for (let i = 0; i < 26; i++) lastStatus = (await call('GET', '/v1/routes/' + c2.body.id, { ip: '198.51.100.40' })).status;
    check('26th view in a minute from one network → 429 (limit 25 here)', lastStatus === 429, lastStatus);
    const many = [];
    for (let i = 0; i < 8; i++) many.push((await call('POST', '/v1/routes', { body: route() })).status);
    check('live links capped in total (12 here; 6 live before) → 7th more is 429', many.join() === '201,201,201,201,201,201,429,429', many);

    group = 'logs';
    const leaked = ['MG Road', 'Cubbon Park', 'Test shortcut', 'Asha', key, RS.encode(PATH).slice(0, 20), '12.97', '77.60'].filter(s => logs.includes(s));
    check('Worker logs contain no names, places, keys or coordinates', !leaked.length, leaked);

    group = 'persistence';
    await stopWorker();
    await startWorker(path.join(tmp, 'p1'), {});
    const after = await call('GET', '/v1/routes/' + c2.body.id);
    check('after a restart: the link still works', after.status === 200);
    const afterGone = await call('GET', '/v1/routes/' + id);
    check('after a restart: the revoked link stays revoked', afterGone.status === 410);
    const search = await call('POST', '/v1/autocomplete', { body: { text: 'ab' } });
    check('place search endpoint still answers (no key reached here: not 404)', search.status !== 404, search.status);
    await stopWorker();

    group = 'auth required';
    await startWorker(path.join(tmp, 'p2'), { REQUIRE_AUTH: 'true' });
    const na = await call('POST', '/v1/routes', { body: route() });
    check('with real sign-in on, creating a link needs a token → 401', na.status === 401 && na.body.error === 'auth_required', na.body);
    await stopWorker();
  }finally{
    await stopWorker();
    try{ fs.rmSync(tmp, { recursive: true, force: true }); }catch(e){}
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (shared route links; local Worker runtime)`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); stopWorker().then(() => process.exit(1)); });
