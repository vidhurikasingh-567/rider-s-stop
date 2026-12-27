// Shared route links (Cloudflare Workers Free plan, same SQLite Durable Object as search).
//
// POST   /v1/routes               body: one route (see checkRoute)  → 201 { id, key, expiresAt }
// GET    /v1/routes/<id>          → 200 { route, expiresAt, reports }  (anyone with the link)
//                                    with header X-Share-Key: the owner's view (views, reports by reason)
// DELETE /v1/routes/<id>          header X-Share-Key → 200 { revoked: true }
// GET    /v1/routes/<id>/status   → 200 { active, expiresAt } or 410/404; no route data, not counted as a view
//                                    (lets a saved copy notice that the sender removed the link)
// POST   /v1/routes/<id>/report   body { reason }   → 200 { ok: true }
//
// Privacy and safety:
//   * Only the route the owner chose to share is stored: no account, no device id, no times of
//     day, no live location. IP addresses are used only as salted hashes for rate limits.
//   * The link id is 128 random bits; the owner's key is 256 random bits and only its SHA-256
//     hash is stored. Anyone with the link can view the route; only the key holder can revoke it.
//   * On revoke or expiry the route itself is deleted; a small record stays for 30 days so the
//     link can say "removed" or "expired" instead of "not found".
//   * The server measures the distance itself and never accepts "community verified" from a
//     client. The road check result is labelled as coming from the sender's app.
import { authenticate } from './auth.js';

const INDIA = { minLon: 68, maxLon: 98, minLat: 6, maxLat: 38 };
const STATUSES = new Set(['personal', 'repeated', 'unavailable', 'demo']);   // demo: sample route included with the app
const CHECKS = new Set(['matched', 'partial', 'failed', 'unchecked']);
const VEHICLES = new Set(['two-wheeler', 'three-wheeler', 'car']);
const WARNINGS = new Set(['mismatch', 'not-on-map', 'unchecked', 'unpaved', 'private', 'narrow', 'not-for-cars', 'stale', 'gap', 'gap-missing', 'unavailable']);
const REASONS = new Set(['closed', 'blocked', 'one-way', 'private', 'unsafe', 'wrong']);
const EXPIRY_DAYS = new Set([1, 7, 30]);
const KEYS = new Set(['name', 'from', 'to', 'poly', 'distanceM', 'travelSec', 'estSec', 'status', 'check', 'warnings',
  'vehicle', 'recordedMonth', 'ownerName', 'endsHidden', 'expiryDays']);
export const MAX_BODY = 65536, MAX_POINTS = 5000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const log = (level, obj) => console[level](JSON.stringify(obj));   // event names and counts only

function b64url(bytes){
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const randomToken = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256Hex(value){
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ checks
function cleanText(v, max){
  if (v == null) return '';
  if (typeof v !== 'string') return null;
  return v.normalize('NFKC').replace(/[\u0000-\u001F\u007F-\u009F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function decodePoly(str){
  const out = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length){
    let b, shift = 0, result = 0;
    do { if (i >= str.length) return null; b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { if (i >= str.length) return null; b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    out.push([lat / 1e6, lng / 1e6]);
    if (out.length > MAX_POINTS) return null;
  }
  return out;
}
function pathMeters(pts){
  let m = 0;
  for (let i = 1; i < pts.length; i++){
    const [la1, lo1] = pts[i - 1], [la2, lo2] = pts[i], r = Math.PI / 180;
    const h = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
    m += 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return m;
}

export function checkRoute(b){
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'bad_json' };
  for (const k of Object.keys(b)) if (!KEYS.has(k)) return { error: 'unknown_field' };
  const name = cleanText(b.name, 60), from = cleanText(b.from, 80), to = cleanText(b.to, 80);
  if (!name || from === null || to === null) return { error: 'bad_text' };
  if (typeof b.poly !== 'string' || b.poly.length < 4 || b.poly.length > 60000 || /[^\x3f-\x7e]/.test(b.poly)) return { error: 'bad_path' };
  const pts = decodePoly(b.poly);
  if (!pts || pts.length < 2) return { error: 'bad_path' };
  if (!pts.every(([la, lo]) => la >= INDIA.minLat && la <= INDIA.maxLat && lo >= INDIA.minLon && lo <= INDIA.maxLon)) return { error: 'outside_area' };
  const meters = Math.round(pathMeters(pts));
  if (meters < 50 || meters > 300000) return { error: 'bad_length' };
  const secs = v => v == null ? null : (Number.isInteger(v) && v > 0 && v <= 86400 ? v : undefined);
  const travelSec = secs(b.travelSec), estSec = secs(b.estSec);
  if (travelSec === undefined || estSec === undefined) return { error: 'bad_time' };
  if (!STATUSES.has(b.status)) return { error: 'bad_status' };          // "community" can't be claimed
  if (!CHECKS.has(b.check)) return { error: 'bad_check' };
  if (!VEHICLES.has(b.vehicle)) return { error: 'bad_vehicle' };
  const warnings = b.warnings == null ? [] : b.warnings;
  if (!Array.isArray(warnings) || warnings.length > 8 || !warnings.every(w => WARNINGS.has(w))) return { error: 'bad_warnings' };
  if (b.recordedMonth != null && !(typeof b.recordedMonth === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(b.recordedMonth))) return { error: 'bad_date' };
  const ownerName = b.ownerName == null ? null : cleanText(b.ownerName, 40);
  if (ownerName === null && b.ownerName != null) return { error: 'bad_text' };
  if (b.endsHidden != null && typeof b.endsHidden !== 'boolean') return { error: 'bad_json' };
  const expiryDays = b.expiryDays == null ? 7 : b.expiryDays;
  if (!EXPIRY_DAYS.has(expiryDays)) return { error: 'bad_expiry' };
  return {
    route: {
      name, from, to, poly: b.poly, points: pts.length, distanceM: meters, travelSec, estSec,
      status: b.status, senderCheck: b.check, warnings: [...new Set(warnings)], vehicle: b.vehicle,
      recordedMonth: b.recordedMonth || null, ownerName: ownerName || null, endsHidden: !!b.endsHidden,
    },
    expiryDays,
  };
}

// ------------------------------------------------------------------ HTTP handlers
function headers(cors){
  return Object.assign({
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  }, cors || {});
}
const reply = (status, body, cors, extra) => new Response(JSON.stringify(body), { status, headers: Object.assign(headers(cors), extra || {}) });

async function readJson(request, max){
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return { error: 'bad_content_type' };
  if (Number(request.headers.get('Content-Length') || 0) > max) return { error: 'too_large' };
  const raw = await request.text();
  if (raw.length > max) return { error: 'too_large' };
  try{ return { body: JSON.parse(raw) }; }catch(e){ return { error: 'bad_json' }; }
}

export function shareCors(origin, allowed){
  if (!origin || !allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Share-Key',
    'Access-Control-Expose-Headers': 'Retry-After',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
}

// everything under /v1/routes; returns null when the path isn't ours
export async function handleShares(request, env, url, cors, ipHashOf){
  const m = /^\/v1\/routes(?:\/([^/]+))?(\/report|\/status)?$/.exec(url.pathname);
  if (!m) return null;
  const id = m[1], isReport = m[2] === '/report', isStatus = m[2] === '/status';
  if (m[2] && !id) return reply(404, { error: 'not_found' }, cors);
  if (request.method === 'OPTIONS') return cors ? new Response(null, { status: 204, headers: cors }) : reply(403, { error: 'origin_not_allowed' });
  if (String(env.IP_SALT || '').length < 32) return reply(503, { error: 'not_configured' }, cors);
  if (id !== undefined && !ID_RE.test(id)) return reply(404, { error: 'not_found' }, cors);
  const store = env.QUOTA.get(env.QUOTA.idFromName('global'));
  const ipHash = await ipHashOf(request);

  // create
  if (!id){
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' }, cors);
    if (!cors) return reply(403, { error: 'origin_not_allowed' });   // only the app and the website create links
    const rb = await readJson(request, MAX_BODY);
    if (rb.error){ log('log', { ev: 'share_rejected', reason: rb.error }); return reply(400, { error: rb.error }, cors); }
    const c = checkRoute(rb.body);
    if (c.error){ log('log', { ev: 'share_rejected', reason: c.error }); return reply(400, { error: c.error }, cors); }
    const who = await authenticate(request, env);
    if (who.error) return reply(401, { error: who.error }, cors);
    const newId = randomToken(16), key = randomToken(32);
    const r = await store.shareCreate({ id: newId, keyHash: await sha256Hex(key), body: JSON.stringify(c.route), days: c.expiryDays, ipHash });
    if (r.status !== 'created'){
      log('log', { ev: 'share_create', result: r.status });
      return reply(429, { error: r.status }, cors, { 'Retry-After': String(Math.max(1, Math.ceil(r.retryAfter || 60))) });
    }
    log('log', { ev: 'share_create', result: 'created' });
    return reply(201, { id: newId, key, expiresAt: new Date(r.expires).toISOString() }, cors);
  }

  // report a problem with a shared route
  if (isReport){
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' }, cors);
    if (!cors) return reply(403, { error: 'origin_not_allowed' });
    const rb = await readJson(request, 256);
    if (rb.error) return reply(400, { error: rb.error }, cors);
    const reason = rb.body && rb.body.reason;
    if (!REASONS.has(reason) || Object.keys(rb.body).length !== 1) return reply(400, { error: 'bad_reason' }, cors);
    const r = await store.shareReport({ id, reason, ipHash });
    log('log', { ev: 'share_report', result: r.status });
    if (r.status === 'gone') return reply(410, { error: r.why }, cors);
    if (r.status === 'missing') return reply(404, { error: 'not_found' }, cors);
    if (r.status === 'rate_limited') return reply(429, { error: 'rate_limited' }, cors, { 'Retry-After': '3600' });
    return reply(200, { ok: true, counted: r.status === 'counted' }, cors);
  }

  // is the link still on? (no route data, no view counted)
  if (isStatus){
    if (request.method !== 'GET') return reply(405, { error: 'method_not_allowed' }, cors);
    const r = await store.shareStatus({ id, ipHash });
    log('log', { ev: 'share_status', result: r.status });
    if (r.status === 'rate_limited') return reply(429, { error: 'rate_limited' }, cors, { 'Retry-After': '60' });
    if (r.status === 'missing') return reply(404, { error: 'not_found' }, cors);
    if (r.status === 'gone') return reply(410, { error: r.why }, cors);
    return reply(200, { active: true, expiresAt: new Date(r.expires).toISOString() }, cors);
  }

  const keyHeader = request.headers.get('X-Share-Key');
  const keyHash = keyHeader && /^[A-Za-z0-9_-]{43}$/.test(keyHeader) ? await sha256Hex(keyHeader) : null;

  if (request.method === 'DELETE'){
    if (!keyHash) return reply(403, { error: 'not_owner' }, cors);
    const r = await store.shareRevoke({ id, keyHash });
    log('log', { ev: 'share_revoke', result: r.status });
    if (r.status === 'missing') return reply(404, { error: 'not_found' }, cors);
    if (r.status === 'not_owner') return reply(403, { error: 'not_owner' }, cors);
    return reply(200, { revoked: true }, cors);
  }

  if (request.method === 'GET'){
    const r = await store.shareGet({ id, keyHash, ipHash });
    log('log', { ev: 'share_view', result: r.status });
    if (r.status === 'rate_limited') return reply(429, { error: 'rate_limited' }, cors, { 'Retry-After': '60' });
    if (r.status === 'missing') return reply(404, { error: 'not_found' }, cors);
    if (r.status === 'gone') return reply(410, { error: r.why }, cors);
    if (keyHeader && !r.owner) return reply(403, { error: 'not_owner' }, cors);
    const out = { route: JSON.parse(r.body), expiresAt: new Date(r.expires).toISOString(), reports: { total: r.reportTotal } };
    if (r.owner){ out.owner = true; out.views = r.views; out.reports.byReason = r.byReason; }
    return reply(200, out, cors);
  }
  return reply(405, { error: 'method_not_allowed' }, cors);
}

// ------------------------------------------------------------------ Durable Object side
// Called with the QuotaStore as `self`, inside its transactions.
export function shareTables(sql){
  sql.exec(`CREATE TABLE IF NOT EXISTS shares(id TEXT PRIMARY KEY, keyhash TEXT NOT NULL, body TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS share_reports(id TEXT NOT NULL, reason TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(id, reason))`);
}

export function shareSweep(sql, now){
  // expired: delete the route itself now, the small record after 30 days
  sql.exec(`UPDATE shares SET body = '' WHERE expires < ? AND body != ''`, now);
  const old = now - 30 * 864e5;
  sql.exec(`DELETE FROM share_reports WHERE id IN (SELECT id FROM shares WHERE expires < ?)`, old);
  sql.exec(`DELETE FROM shares WHERE expires < ?`, old);
}

const limitKey = (kind, ipHash, slot) => kind + ':' + ipHash + ':' + slot;

export const shareMethods = {
  shareCreate({ id, keyHash, body, days, ipHash }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this._sweep(now);
      const day = Math.floor(now / 864e5);
      const k = limitKey('shc', ipHash, day);
      if (this._count(k) >= num(this.env.SHARE_PER_IP_DAY, 20)) return { status: 'rate_limited', retryAfter: (day + 1) * 864e5 / 1000 - now / 1000 };
      const active = this.sql.exec(`SELECT COUNT(*) AS n FROM shares WHERE revoked = 0 AND expires > ?`, now).toArray()[0].n;
      if (active >= num(this.env.SHARE_MAX_ACTIVE, 2000)) return { status: 'share_limit', retryAfter: 3600 };
      this._bump(k, (day + 2) * 864e5);
      const expires = now + days * 864e5;
      this.sql.exec(`INSERT INTO shares(id, keyhash, body, created, expires) VALUES(?, ?, ?, ?, ?)`, id, keyHash, body, now, expires);
      this._stat('share_created', now);
      return { status: 'created', expires };
    });
  },

  shareGet({ id, keyHash, ipHash }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const minute = Math.floor(now / 60000), k = limitKey('shv', ipHash, minute);
      if (this._count(k) >= num(this.env.SHARE_READ_PER_IP_MINUTE, 60)) return { status: 'rate_limited' };
      this._bump(k, (minute + 2) * 60000);
      const row = this.sql.exec(`SELECT * FROM shares WHERE id = ?`, id).toArray()[0];
      if (!row) return { status: 'missing' };
      if (row.revoked) return { status: 'gone', why: 'link_revoked' };
      if (row.expires <= now || !row.body) return { status: 'gone', why: 'link_expired' };
      const owner = !!keyHash && keyHash === row.keyhash;
      if (!owner && !keyHash) this.sql.exec(`UPDATE shares SET views = views + 1 WHERE id = ?`, id);
      const byReason = {};
      for (const r of this.sql.exec(`SELECT reason, n FROM share_reports WHERE id = ?`, id).toArray()) byReason[r.reason] = r.n;
      const reportTotal = Object.values(byReason).reduce((a, b) => a + b, 0);
      return { status: 'ok', body: row.body, expires: row.expires, owner, views: row.views + (owner || keyHash ? 0 : 1), byReason, reportTotal };
    });
  },

  shareStatus({ id, ipHash }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const minute = Math.floor(now / 60000), k = limitKey('shv', ipHash, minute);
      if (this._count(k) >= num(this.env.SHARE_READ_PER_IP_MINUTE, 60)) return { status: 'rate_limited' };
      this._bump(k, (minute + 2) * 60000);
      const row = this.sql.exec(`SELECT revoked, expires, body FROM shares WHERE id = ?`, id).toArray()[0];
      if (!row) return { status: 'missing' };
      if (row.revoked) return { status: 'gone', why: 'link_revoked' };
      if (row.expires <= now || !row.body) return { status: 'gone', why: 'link_expired' };
      return { status: 'ok', expires: row.expires };
    });
  },

  shareRevoke({ id, keyHash }){
    return this.ctx.storage.transactionSync(() => {
      const row = this.sql.exec(`SELECT keyhash, revoked FROM shares WHERE id = ?`, id).toArray()[0];
      if (!row) return { status: 'missing' };
      if (row.keyhash !== keyHash) return { status: 'not_owner' };
      this.sql.exec(`UPDATE shares SET revoked = 1, body = '' WHERE id = ?`, id);   // the route itself is deleted
      this.sql.exec(`DELETE FROM share_reports WHERE id = ?`, id);
      this._stat('share_revoked', Date.now());
      return { status: row.revoked ? 'already' : 'revoked' };
    });
  },

  shareReport({ id, reason, ipHash }){
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const row = this.sql.exec(`SELECT revoked, expires, body FROM shares WHERE id = ?`, id).toArray()[0];
      if (!row) return { status: 'missing' };
      if (row.revoked) return { status: 'gone', why: 'link_revoked' };
      if (row.expires <= now || !row.body) return { status: 'gone', why: 'link_expired' };
      const day = Math.floor(now / 864e5);
      const per = limitKey('shr', ipHash + ':' + id, day), all = limitKey('shra', ipHash, day);
      if (this._count(all) >= 20) return { status: 'rate_limited' };
      this._bump(all, (day + 2) * 864e5);
      if (this._count(per) >= 1) return { status: 'already' };   // one report per network per link per day
      this._bump(per, (day + 2) * 864e5);
      this.sql.exec(`INSERT INTO share_reports(id, reason, n) VALUES(?, ?, 1) ON CONFLICT(id, reason) DO UPDATE SET n = n + 1`, id, reason);
      return { status: 'counted' };
    });
  },
};
