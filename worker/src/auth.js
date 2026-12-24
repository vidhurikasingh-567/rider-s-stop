// Firebase ID token check (RS256), done in the Worker with Google's public keys.
//
// REQUIRE_AUTH="true":  a valid token is required → per-user limits with the verified uid.
// REQUIRE_AUTH="false": DEVELOPMENT MODE. Requests without a token are anonymous (the demo
//                       sign-in with OTP 1234 is NOT authentication and sends no token).
//                       A token that is sent is still checked, and refused if invalid.
// Tokens are never logged or stored.
const GOOGLE_JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const SKEW_S = 60;

let jwksCache = { url: '', keys: null, expires: 0, lastFetch: 0 };

function b64urlBytes(s){
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64urlJson(s){
  try{ return JSON.parse(new TextDecoder().decode(b64urlBytes(s))); }catch(e){ return null; }
}

async function loadKeys(env, force){
  const url = env.FIREBASE_JWKS_URL || GOOGLE_JWKS;
  const now = Date.now();
  if (!force && jwksCache.url === url && jwksCache.keys && now < jwksCache.expires) return jwksCache.keys;
  if (force && now - jwksCache.lastFetch < 60000 && jwksCache.url === url) return jwksCache.keys;   // at most once a minute
  jwksCache.lastFetch = now;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try{
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return jwksCache.url === url ? jwksCache.keys : null;
    const data = await res.json();
    const m = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
    const keys = {};
    for (const k of (data.keys || [])) if (k && k.kid && k.kty === 'RSA') keys[k.kid] = k;
    jwksCache = { url, keys, expires: now + Math.min(Number(m ? m[1] : 3600), 86400) * 1000, lastFetch: now };
    return keys;
  }catch(e){
    return jwksCache.url === url ? jwksCache.keys : null;
  }finally{
    clearTimeout(timer);
  }
}

// Returns the verified claims, or null.
export async function verifyFirebaseToken(token, env){
  const project = String(env.FIREBASE_PROJECT_ID || '');
  if (!project) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = b64urlJson(parts[0]), claims = b64urlJson(parts[1]);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== project) return null;
  if (claims.iss !== 'https://securetoken.google.com/' + project) return null;
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= now - SKEW_S) return null;
  if (typeof claims.iat !== 'number' || claims.iat > now + SKEW_S) return null;
  if (claims.auth_time != null && (typeof claims.auth_time !== 'number' || claims.auth_time > now + SKEW_S)) return null;

  let keys = await loadKeys(env, false);
  if (!keys || !keys[header.kid]) keys = await loadKeys(env, true);   // Google rotates keys
  const jwk = keys && keys[header.kid];
  if (!jwk) return null;
  try{
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]),
      new TextEncoder().encode(parts[0] + '.' + parts[1]));
    return ok ? claims : null;
  }catch(e){
    return null;
  }
}

// { anonymous:true } | { uid } | { error }
export async function authenticate(request, env){
  const required = env.REQUIRE_AUTH === 'true';
  const h = request.headers.get('Authorization');
  if (!h) return required ? { error: 'auth_required' } : { anonymous: true };
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(h);
  if (!m) return { error: 'invalid_token' };
  const claims = await verifyFirebaseToken(m[1], env);
  return claims ? { uid: claims.sub } : { error: 'invalid_token' };
}
