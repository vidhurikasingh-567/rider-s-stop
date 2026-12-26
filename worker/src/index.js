// Rider's Stop search proxy (Cloudflare Workers, Free plan).
//
// POST /v1/autocomplete   JSON body {"text":"…", "bbox":"lon1,lat1,lon2,lat2"?, "lat":n?, "lon":n?}
//   Forwards place autocomplete to Geoapify with the key held as a Worker secret.
//   POST, so search text and coordinates are never part of a URL that could end up in logs.
// GET /v1/health          → { ok, authMode }   (no counts)
// GET /v1/admin/status    → today's counts; needs  Authorization: Bearer <ADMIN_TOKEN>
// /v1/routes…             shared route links: create, view, revoke, report (see src/shares.js)
//
// Safeguards (see worker/README.md):
//   * The Geoapify key is only read from the GEOAPIFY_KEY secret and is never returned or logged.
//   * Daily credit budget (DAILY_CREDIT_LIMIT, warning at DAILY_CREDIT_WARN) is reserved
//     atomically in one SQLite Durable Object before any Geoapify request, retries included.
//     Cached answers cost nothing.
//   * Rate limits per IP (secondary) and per verified Firebase user, stored in SQLite.
//   * REQUIRE_AUTH="true" demands a valid Firebase ID token. "false" is DEVELOPMENT MODE:
//     demo sign-in is not authentication and every request is treated as anonymous.
//   * Strict input checks; India-only filter, language and result count are fixed here.
//   * Logs hold event names, counts and status codes only: never search text,
//     coordinates, IP addresses, tokens or keys.
import { DurableObject } from 'cloudflare:workers';
import { authenticate } from './auth.js';
import { handleShares, shareCors, shareTables, shareSweep, shareMethods } from './shares.js';

const GEOAPIFY_DEFAULT = 'https://api.geoapify.com';
const CREDIT_COST = { autocomplete: 1 };     // every Geoapify endpoint must be listed here
const INDIA = { minLon: 68, maxLon: 98, minLat: 6, maxLat: 38 };
// Required on Geoapify's free plan (a follow-link to Geoapify near the results) and always for
// OpenStreetMap data. Stored with every cached answer and returned with every reply.
const ATTRIBUTION = 'Powered by Geoapify · © OpenStreetMap contributors';
const ATTRIBUTION_LINKS = [
  { text: 'Geoapify', url: 'https://www.geoapify.com/' },
  { text: 'OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
];
const credit = () => ({ attribution: ATTRIBUTION, attributionLinks: ATTRIBUTION_LINKS });

// ------------------------------------------------------------------ helpers
const log = (level, obj) => console[level](JSON.stringify(obj));   // never pass user data here
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const utcDay = t => new Date(t).toISOString().slice(0, 10);
const nextMidnight = t => { const d = new Date(t); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;

function baseHeaders(cors){
  return Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }, cors || {});
}
function json(status, body, cors, extra){
  return new Response(JSON.stringify(body), { status, headers: Object.assign(baseHeaders(cors), extra || {}) });
}

function allowedOrigins(env){
  return String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
}
function corsFor(origin, env){
  if (!origin || !allowedOrigins(env).includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Expose-Headers': 'Retry-After',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
}

async function hmacHex(secret, value){
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return [...new Uint8Array(sig)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function sha256Hex(value){
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function safeEqual(a, b){
  // compare digests in constant time, so length and content don't leak through timing
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}

// ------------------------------------------------------------------ input checks
const ALLOWED_PARAMS = new Set(['text', 'bbox', 'lat', 'lon']);

async function readBody(request){
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return { error: 'bad_content_type' };
  if (Number(request.headers.get('Content-Length') || 0) > 2048) return { error: 'too_large' };
  const raw = await request.text();
  if (raw.length > 2048) return { error: 'too_large' };
  let body;
  try{ body = JSON.parse(raw); }catch(e){ return { error: 'bad_json' }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'bad_json' };
  return { body };
}

function parseQuery(p){
  for (const k of Object.keys(p)){
    if (!ALLOWED_PARAMS.has(k)) return { error: 'unknown_parameter' };
  }
  const raw = p.text;
  if (typeof raw !== 'string' || raw.length > 300) return { error: 'bad_text' };
  const text = raw.normalize('NFKC').replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
  const len = [...text].length;
  if (len < 2 || len > 100) return { error: 'bad_text' };

  let bbox = null;
  const b = p.bbox;
  if (b != null){
    if (typeof b !== 'string') return { error: 'bad_bbox' };
    const p = b.split(',').map(Number);
    if (p.length !== 4 || !p.every(Number.isFinite)) return { error: 'bad_bbox' };
    const [lon1, lat1, lon2, lat2] = p;
    const inLon = v => v >= INDIA.minLon && v <= INDIA.maxLon, inLat = v => v >= INDIA.minLat && v <= INDIA.maxLat;
    if (!inLon(lon1) || !inLon(lon2) || !inLat(lat1) || !inLat(lat2) || lon1 >= lon2 || lat1 >= lat2) return { error: 'bad_bbox' };
    bbox = p.map(v => round(v, 2).toFixed(2)).join(',');
  }

  let near = null;
  const la = p.lat, lo = p.lon;
  if (la != null || lo != null){
    const lat = la, lon = lo;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)
      || lat < INDIA.minLat || lat > INDIA.maxLat || lon < INDIA.minLon || lon > INDIA.maxLon) return { error: 'bad_location' };
    near = { lat: round(lat, 2), lon: round(lon, 2) };   // ~1 km: enough to rank nearby places
  }
  return { text, bbox, near };
}

// ------------------------------------------------------------------ Geoapify
function geoapifyUrl(env, q){
  const u = new URL(String(env.GEOAPIFY_BASE || GEOAPIFY_DEFAULT).replace(/\/+$/, '') + '/v1/geocode/autocomplete');
  u.searchParams.set('text', q.text);
  u.searchParams.set('format', 'json');
  u.searchParams.set('limit', '5');
  u.searchParams.set('lang', 'en');
  u.searchParams.set('filter', (q.bbox ? 'rect:' + q.bbox + '|' : '') + 'countrycode:in');
  u.searchParams.set('bias', (q.near ? 'proximity:' + q.near.lon.toFixed(2) + ',' + q.near.lat.toFixed(2) + '|' : '') + 'countrycode:in');
  u.searchParams.set('apiKey', env.GEOAPIFY_KEY);
  return u.toString();
}

const str = v => (typeof v === 'string' ? v.slice(0, 160) : '');
function cleanResults(data){
  const list = Array.isArray(data && data.results) ? data.results
    : Array.isArray(data && data.features) ? data.features.map(f => Object.assign({}, f.properties)) : [];
  const out = [], seen = new Set();
  for (const r of list){
    const lat = Number(r.lat), lon = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (String(r.country_code || '').toLowerCase() !== 'in') continue;
    const name = str(r.name) || str(r.address_line1);
    const key = r.place_id ? 'id:' + r.place_id : name.toLowerCase() + '@' + lat.toFixed(4) + ',' + lon.toFixed(4);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: str(r.place_id),
      name,
      line1: str(r.address_line1),
      line2: str(r.address_line2),
      locality: str(r.suburb) || str(r.district) || str(r.neighbourhood),
      city: str(r.city) || str(r.county),
      state: str(r.state),
      country: str(r.country) || 'India',
      type: str(r.result_type),
      lat: round(lat, 6), lon: round(lon, 6),
    });
    if (out.length >= 5) break;
  }
  return out;
}

// one request to Geoapify; the credit for it was reserved by the caller
async function callGeoapify(env, q){
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), num(env.PROVIDER_TIMEOUT_MS, 4000));
  try{
    const res = await fetch(geoapifyUrl(env, q), { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (res.status === 200){
      let data;
      try{ data = await res.json(); }catch(e){ return { outcome: 'server' }; }
      return { outcome: 'ok', results: cleanResults(data) };
    }
    try{ await res.body?.cancel(); }catch(e){}
    if (res.status === 401 || res.status === 403) return { outcome: 'auth', http: res.status };
    if (res.status === 429) return { outcome: 'busy', http: 429 };
    if (res.status >= 500) return { outcome: 'server', http: res.status };
    return { outcome: 'rejected', http: res.status };
  }catch(e){
    return { outcome: ctrl.signal.aborted ? 'timeout' : 'network' };
  }finally{
    clearTimeout(timer);
  }
}

function retryAfterHeader(sec){ return { 'Retry-After': String(Math.max(1, Math.ceil(sec))) }; }

// ------------------------------------------------------------------ routes
async function autocomplete(request, env, cors){
  if (!cors) return json(403, { error: 'origin_not_allowed' });   // extra filter, not authentication
  if (!env.GEOAPIFY_KEY || String(env.IP_SALT || '').length < 32){
    log('error', { ev: 'config_missing', geoapifyKey: !!env.GEOAPIFY_KEY, ipSalt: String(env.IP_SALT || '').length >= 32 });
    return json(503, { error: 'not_configured' }, cors);
  }

  const rb = await readBody(request);
  if (rb.error){ log('log', { ev: 'rejected', reason: rb.error }); return json(400, { error: rb.error }, cors); }
  const q = parseQuery(rb.body);
  if (q.error){ log('log', { ev: 'rejected', reason: q.error }); return json(400, { error: q.error }, cors); }

  const who = await authenticate(request, env);
  if (who.error){ log('log', { ev: 'rejected', reason: who.error }); return json(401, { error: who.error }, cors); }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hmacHex(env.IP_SALT, 'ip:' + ip);
  const userHash = who.uid ? await hmacHex(env.IP_SALT, 'user:' + who.uid) : null;
  const cacheKey = await sha256Hex(['v1', q.text.toLowerCase(), q.bbox || '', q.near ? q.near.lat + ',' + q.near.lon : ''].join('|'));

  const store = env.QUOTA.get(env.QUOTA.idFromName('global'));
  const cost = CREDIT_COST.autocomplete;
  const gate = await store.admit({ ipHash, userHash, cacheKey, cost });

  if (gate.status === 'cache'){
    log('log', { ev: 'search', result: 'cache' });
    const stored = JSON.parse(gate.body);
    return json(200, Object.assign({ source: 'cache' }, credit(), { attribution: stored.attribution || ATTRIBUTION, results: stored.results }), cors);
  }
  if (gate.status === 'rate_limited'){
    log('log', { ev: 'search', result: 'rate_limited', scope: gate.scope });
    return json(429, { error: 'rate_limited' }, cors, retryAfterHeader(gate.retryAfter));
  }
  if (gate.status === 'daily_limit'){
    log('log', { ev: 'search', result: 'daily_limit' });
    return json(429, { error: 'daily_limit' }, cors, retryAfterHeader(gate.retryAfter));
  }
  if (gate.status === 'paused'){
    log('log', { ev: 'search', result: 'provider_paused' });
    return json(503, { error: 'provider_unavailable' }, cors, retryAfterHeader(gate.retryAfter));
  }

  // credit reserved: call Geoapify; one retry only after a network error, with its own credit
  let r = await callGeoapify(env, q);
  if (r.outcome === 'network'){
    const again = await store.reserve({ cost });
    if (again.status === 'reserved') r = await callGeoapify(env, q);
  }
  await store.record({ cacheKey, outcome: r.outcome, body: r.outcome === 'ok' ? JSON.stringify(Object.assign(credit(), { results: r.results })) : null });
  log('log', { ev: 'search', result: 'provider_' + r.outcome, http: r.http || (r.outcome === 'ok' ? 200 : 0) });

  switch (r.outcome){
    case 'ok':      return json(200, Object.assign({ source: 'geoapify' }, credit(), { results: r.results }), cors);
    case 'auth':    return json(503, { error: 'provider_unavailable' }, cors);
    case 'busy':    return json(503, { error: 'provider_busy' }, cors, retryAfterHeader(60));
    case 'timeout': return json(504, { error: 'provider_timeout' }, cors);
    default:        return json(502, { error: 'provider_error' }, cors);
  }
}

async function adminStatus(request, env){
  const token = String(env.ADMIN_TOKEN || '');
  if (token.length < 32) return json(503, { error: 'admin_disabled' });   // no weak admin passwords
  const store = env.QUOTA.get(env.QUOTA.idFromName('global'));
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hmacHex(env.IP_SALT || token, 'admin:' + ip);
  if (await store.adminLocked({ ipHash })) return json(429, { error: 'too_many_attempts' }, null, retryAfterHeader(600));
  const m = /^Bearer (.+)$/.exec(request.headers.get('Authorization') || '');
  if (!m || !(await safeEqual(m[1], token))){
    await store.adminFailed({ ipHash });
    log('warn', { ev: 'admin_denied' });
    return json(401, { error: 'unauthorized' });
  }
  const s = await store.status();
  s.authMode = env.REQUIRE_AUTH === 'true'
    ? 'ON: a valid Firebase ID token is required'
    : 'OFF (development mode): demo sign-in is not authentication; all requests are anonymous';
  return json(200, s);
}

export default {
  async fetch(request, env){
    try{
      const url = new URL(request.url);
      const cors = corsFor(request.headers.get('Origin'), env);
      if (url.pathname === '/v1/autocomplete'){
        if (request.method === 'OPTIONS') return cors ? new Response(null, { status: 204, headers: cors }) : json(403, { error: 'origin_not_allowed' });
        if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);
        return await autocomplete(request, env, cors);
      }
      if (url.pathname === '/v1/routes' || url.pathname.startsWith('/v1/routes/')){
        const sc = shareCors(request.headers.get('Origin'), allowedOrigins(env));
        const ipHashOf = req => hmacHex(env.IP_SALT, 'ip:' + (req.headers.get('CF-Connecting-IP') || 'unknown'));
        const res = await handleShares(request, env, url, sc, ipHashOf);
        if (res) return res;
        return json(404, { error: 'not_found' }, sc);
      }
      if (url.pathname === '/v1/health' && request.method === 'GET'){
        return json(200, { ok: true, authMode: env.REQUIRE_AUTH === 'true' ? 'required' : 'development-anonymous' }, cors);
      }
      if (url.pathname === '/v1/admin/status'){
        if (request.method !== 'GET') return json(405, { error: 'method_not_allowed' });
        return await adminStatus(request, env);
      }
      return json(404, { error: 'not_found' }, cors);
    }catch(e){
      log('error', { ev: 'internal_error', name: e && e.name });
      return json(500, { error: 'internal' });
    }
  },
};

// ------------------------------------------------------------------ the store
// One instance ("global") for the whole app. A Durable Object runs one call at a time, and
// each method below does all its reads and writes inside one synchronous SQLite transaction,
// so two simultaneous requests can never both take the last credit. Writes are saved before
// the reply leaves, so counters survive restarts.
export class QuotaStore extends DurableObject {
  constructor(ctx, env){
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS credits(day TEXT PRIMARY KEY, used INTEGER NOT NULL, warned INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS counters(key TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, v INTEGER NOT NULL)`);
    shareTables(this.sql);
    this.lastSweep = 0;
  }

  // ---- small SQL helpers (call only inside a transaction)
  _get(table, key){
    const row = this.sql.exec(`SELECT * FROM ${table} WHERE key = ?`, key).toArray()[0];
    return row || null;
  }
  _count(key){ const r = this._get('counters', key); return r ? r.n : 0; }
  _bump(key, expires){
    this.sql.exec(`INSERT INTO counters(key, n, expires) VALUES(?, 1, ?) ON CONFLICT(key) DO UPDATE SET n = n + 1`, key, expires);
  }
  _stat(name, now){ this._bump('stat:' + utcDay(now) + ':' + name, nextMidnight(now) + 31 * 864e5); }
  _state(key){ const r = this._get('state', key); return r ? r.v : 0; }
  _setState(key, v){ this.sql.exec(`INSERT INTO state(key, v) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET v = excluded.v`, key, v); }
  _sweep(now){
    if (now - this.lastSweep < 10 * 60000) return;
    this.lastSweep = now;
    this.sql.exec(`DELETE FROM counters WHERE expires < ?`, now);
    this.sql.exec(`DELETE FROM cache WHERE expires < ?`, now);
    this.sql.exec(`DELETE FROM credits WHERE day < ?`, utcDay(now - 31 * 864e5));
    shareSweep(this.sql, now);
  }

  _reserve(cost, now){
    const limit = num(this.env.DAILY_CREDIT_LIMIT, 2000), warnAt = num(this.env.DAILY_CREDIT_WARN, 1800);
    const day = utcDay(now);
    const row = this.sql.exec(`SELECT used, warned FROM credits WHERE day = ?`, day).toArray()[0] || { used: 0, warned: 0 };
    if (row.used + cost > limit){
      this._stat('daily_limit', now);
      return { status: 'daily_limit', retryAfter: (nextMidnight(now) - now) / 1000 };
    }
    const used = row.used + cost;
    const warnNow = used >= warnAt && !row.warned;
    this.sql.exec(`INSERT INTO credits(day, used, warned) VALUES(?, ?, ?) ON CONFLICT(day) DO UPDATE SET used = excluded.used, warned = excluded.warned`,
      day, used, (row.warned || warnNow) ? 1 : 0);
    if (warnNow) log('warn', { ev: 'credit_warning', used, limit });
    return { status: 'reserved', used };
  }

  // rate limits → cache → provider pause → credit reservation, all in one transaction
  admit({ ipHash, userHash, cacheKey, cost }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this._sweep(now);
      const day = utcDay(now), minute = Math.floor(now / 60000), dayEnd = nextMidnight(now) + 864e5;
      const checks = [
        ['ip_minute', 'ipm:' + ipHash + ':' + minute, num(this.env.IP_PER_MINUTE, 30), (minute + 2) * 60000, 60 - (now / 1000) % 60],
        ['ip_day', 'ipd:' + ipHash + ':' + day, num(this.env.IP_PER_DAY, 500), dayEnd, (nextMidnight(now) - now) / 1000],
      ];
      if (userHash) checks.push(['user_day', 'ud:' + userHash + ':' + day, num(this.env.USER_PER_DAY, 500), dayEnd, (nextMidnight(now) - now) / 1000]);
      for (const [scope, key, limit, , retryAfter] of checks){
        if (this._count(key) >= limit){ this._stat('rate_limited', now); return { status: 'rate_limited', scope, retryAfter }; }
      }
      for (const [, key, , expires] of checks) this._bump(key, expires);

      const hit = this.sql.exec(`SELECT body FROM cache WHERE key = ? AND expires > ?`, cacheKey, now).toArray()[0];
      if (hit){ this._stat('cache_hit', now); return { status: 'cache', body: hit.body }; }

      const pausedUntil = this._state('provider_paused_until');
      if (now < pausedUntil){ this._stat('provider_paused', now); return { status: 'paused', retryAfter: (pausedUntil - now) / 1000 }; }

      return this._reserve(cost, now);
    });
  }

  reserve({ cost }){
    return this.ctx.storage.transactionSync(() => this._reserve(cost, Date.now()));
  }

  // after a Geoapify call: cache good answers, pause the provider after key / limit / repeated errors
  record({ cacheKey, outcome, body }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this._stat('provider_' + outcome, now);
      if (outcome === 'ok'){
        this._setState('provider_failures', 0);
        if (body != null){
          this.sql.exec(`INSERT INTO cache(key, body, expires) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, expires = excluded.expires`,
            cacheKey, body, now + num(this.env.CACHE_TTL_SECONDS, 86400) * 1000);
        }
        return;
      }
      let pause = 0;
      if (outcome === 'auth') pause = num(this.env.PAUSE_AUTH_SECONDS, 600);           // bad / blocked key
      else if (outcome === 'busy') pause = num(this.env.PAUSE_BUSY_SECONDS, 60);       // Geoapify said 429
      else if (outcome === 'server' || outcome === 'timeout' || outcome === 'network'){
        const n = this._state('provider_failures') + 1;
        this._setState('provider_failures', n >= 3 ? 0 : n);
        if (n >= 3) pause = num(this.env.PAUSE_ERROR_SECONDS, 60);                    // 3 failures in a row
      }
      if (pause){
        this._setState('provider_paused_until', now + pause * 1000);
        log('warn', { ev: 'provider_paused', reason: outcome, seconds: pause });
      }
    });
  }

  adminLocked({ ipHash }){
    return this.ctx.storage.transactionSync(() => this._count('adm:' + ipHash + ':' + Math.floor(Date.now() / 600000)) >= 5);
  }
  adminFailed({ ipHash }){
    return this.ctx.storage.transactionSync(() => {
      const w = Math.floor(Date.now() / 600000);
      this._bump('adm:' + ipHash + ':' + w, (w + 2) * 600000);
    });
  }

  status(){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now(), day = utcDay(now);
      const limit = num(this.env.DAILY_CREDIT_LIMIT, 2000), warnAt = num(this.env.DAILY_CREDIT_WARN, 1800);
      const row = this.sql.exec(`SELECT used FROM credits WHERE day = ?`, day).toArray()[0];
      const used = row ? row.used : 0;
      const counts = {};
      for (const r of this.sql.exec(`SELECT key, n FROM counters WHERE key LIKE ?`, 'stat:' + day + ':%').toArray()){
        counts[r.key.slice(('stat:' + day + ':').length)] = r.n;
      }
      const pausedUntil = this._state('provider_paused_until');
      return {
        day, resetsAtUtc: new Date(nextMidnight(now)).toISOString(),
        credits: { used, limit, warnAt, remaining: Math.max(0, limit - used), warning: used >= warnAt, stopped: used >= limit },
        today: counts,
        providerPausedUntil: now < pausedUntil ? new Date(pausedUntil).toISOString() : null,
        limits: {
          ipPerMinute: num(this.env.IP_PER_MINUTE, 30), ipPerDay: num(this.env.IP_PER_DAY, 500),
          userPerDay: num(this.env.USER_PER_DAY, 500), cacheTtlSeconds: num(this.env.CACHE_TTL_SECONDS, 86400),
        },
      };
    });
  }
}

// shared route links: their store methods live in shares.js
Object.assign(QuotaStore.prototype, shareMethods);
