# Rider's Stop search Worker

A small Cloudflare Worker, on the **Workers Free plan only**, that forwards place autocomplete
to Geoapify. The Geoapify API key is stored only as an encrypted Worker secret. It is never in
the website, the Android app, `config.js` or git.

```
App / website ──POST /v1/autocomplete──▶ Worker ──(adds key)──▶ Geoapify
                                          │
                                          └─ Durable Object (SQLite): daily credits, rate limits, cache
```

## Safeguards

| Area | What it does |
|---|---|
| Key | Read only from the `GEOAPIFY_KEY` secret and added on the server side. Responses carry cleaned-up results only. Geoapify's URL, headers and error text are never passed on. |
| Daily budget | `DAILY_CREDIT_LIMIT` (2000) and `DAILY_CREDIT_WARN` (1800). One credit is reserved **before** each Geoapify request, retries included, in a single SQLite transaction inside one Durable Object, so simultaneous requests can't go over the limit. Failed and timed-out requests count too. Cached answers cost nothing. At the limit, no new Geoapify requests are sent until 00:00 UTC (05:30 IST), and the app uses Photon and saved places instead. |
| Rate limits | Per IP: `IP_PER_MINUTE` and `IP_PER_DAY`, a **secondary** safeguard. Raise them if many riders share one network. Per verified Firebase user: `USER_PER_DAY`. All counters are stored in SQLite and survive restarts. IPs and user IDs are stored only as keyed hashes (`IP_SALT`). |
| Sign-in | `REQUIRE_AUTH="true"` requires a Firebase ID token. The Worker checks its RS256 signature against Google's keys, the project, the issuer, the expiry time and the issued-at time. `"false"` is **development mode**: the demo sign-in (OTP 1234) is *not* authentication, and every request is anonymous. |
| Input | JSON body ≤ 2 KB. `text` 2–100 characters. `bbox` and `lat`/`lon` must be numbers inside India, and the location is rounded to about 1 km. Unknown fields are refused. The India filter, `limit=5`, `lang=en` and the output format are fixed by the Worker. |
| Origin | Only the listed origins get CORS. This is an extra filter, **not** authentication. |
| Provider errors | 4 s time limit. One retry, only after a network error, with its own credit. A 401/403 pauses Geoapify for 10 minutes, a 429 for 60 s, and 3 server errors in a row for 60 s. |
| Logs | Event names, counts and status codes only. No search text, coordinates, IPs, tokens or keys. Search text travels in the POST body, never in the URL. Cloudflare's automatic per-request logs are off (`invocation_logs = false`). |
| Admin | `GET /v1/admin/status` with `Authorization: Bearer <ADMIN_TOKEN>` (at least 32 characters, compared in constant time). It's read-only, and there is no reset or credit control at all. 5 wrong tries from one IP lock it for about 10 minutes. |
| Cache | Answers are kept for 24 h (`CACHE_TTL_SECONDS`), keyed by a SHA-256 hash of the normalised search. Every cached answer is stored **with its attribution** and returned with it, and the app shows it wherever cached or recent places appear. See "Caching and attribution" below. |

## Shared route links (added 26 Dec 2026, not deployed yet)

The same Worker and the same SQLite Durable Object also keep **shared route links**
(`src/shares.js`). Nothing else is added: no new service, no paid plan.

| Request | What it does |
|---|---|
| `POST /v1/routes` | Stores one route that a user chose to share. Returns `{ id, key, expiresAt }`. Only the app and the website (allowed origins) can create links. |
| `GET /v1/routes/<id>` | Anyone with the link can view the route. With `X-Share-Key` (the owner's key): views and reports too. |
| `DELETE /v1/routes/<id>` | With `X-Share-Key`: removes the link and deletes the route. |
| `GET /v1/routes/<id>/status` | Whether the link is still on: `{ active, expiresAt }`, or 410 / 404. No route data, and not counted as a view. Saved copies use it to notice that the sender removed the link. Counts towards the view limit. |
| `POST /v1/routes/<id>/report` | `{ "reason": "closed" | "blocked" | "one-way" | "private" | "unsafe" | "wrong" }`: one report per network per link per day. |

| Area | What it does |
|---|---|
| Ids and keys | The link id is 128 random bits and can't be guessed. The owner key is 256 random bits; only its SHA-256 hash is stored. |
| Stored | Only the shared route: name, the two labels, the path, distance, times, status, road notes, vehicle type, month recorded, and a name only if the owner chose to include it. No account, device id, times of day, live location or other trips. |
| Checks | JSON ≤ 64 KB, at most 5,000 points, all inside India, 50 m to 300 km. Unknown fields refused. The server measures the distance itself. Status is one of personal, repeated, unavailable or demo (a sample route included with the app; added 27 Dec, needs a Worker deploy). "Community verified" can't be claimed by a client. The road check is labelled as the sender's. |
| Expiry and removal | 1, 7 (default) or 30 days. On removal or expiry the route itself is deleted; a small record stays for 30 days so the link can say "removed" or "expired". |
| Limits | `SHARE_PER_IP_DAY` (20 new links), `SHARE_MAX_ACTIVE` (2,000 live links), `SHARE_READ_PER_IP_MINUTE` (60 views). |
| Sign-in | With `REQUIRE_AUTH="true"`, creating a link needs a Firebase token; viewing never does (the link is the permission). In development mode there are no accounts, so the owner is "whoever holds the key", which stays on the phone that made the link. |
| Logs | Event names and results only: no route names, places, paths or keys. |

Tests: `node test/share-tests.mjs` (also part of `npm test`), against the local runtime.

## Caching and attribution (checked 24 Dec 2026)

* Geoapify's Geocoding API page (geoapify.com/geocoding-api, FAQ "Do your terms & conditions allow
  storing the received result?") says: "we do not restrict you from storing results". The
  condition: "you have to keep all the attributions to the data source with the stored object or
  make it visible in some other way when you reuse the data."
* No Geoapify page names **Address Autocomplete** results specifically, or any time limit. Their
  Terms (version 5, 2 Feb 2024) have no storage clause. Applying the Geocoding statement to
  Autocomplete is a reasonable reading, but it isn't written down. Ask Geoapify support to
  confirm. If they say no, set `CACHE_TTL_SECONDS` lower or to `0`, and the app's phone cache
  (`CACHE_TTL_MS` in `www/js/maps.js`) likewise.
* Free-plan credit: a follow-link "Powered by Geoapify" (https://www.geoapify.com/) near the results,
  and "© OpenStreetMap contributors" (https://www.openstreetmap.org/copyright). The Worker stores
  both with each cached answer and returns them with every reply (`attribution`, `attributionLinks`).
  The app shows them under the suggestion list, including for cached and recent places, and under
  the place boxes while a chosen place came from Geoapify. Photon results show the OpenStreetMap credit.

## Free-plan limits (check the current Cloudflare docs before you deploy)

* Workers Free: 100,000 requests a day, with a short CPU time limit per request.
* SQLite Durable Objects (Free): about 100,000 requests a day, 5 GB storage, and 100,000 rows written a day.
  One search writes about 3–5 rows (rate counters, the credit counter, the cache, stats), so the
  Durable Object allows roughly 20,000 searches a day, far more than the 2,000 Geoapify budget.
* On the Free plan, going over a limit makes requests fail (the app falls back to Photon). It
  doesn't create a charge. **Don't add a payment method or upgrade the plan.**
* Geoapify Free: 3,000 credits a day, with 1 autocomplete request = 1 credit. Geoapify calls its limits "soft" and
  its terms reserve the right to apply overage charges, so this Worker stops at 2,000. Keep the
  Geoapify account **without a payment method**. Geoapify's dashboard is the final word on usage.

## Local tests (simulated)

```
cd worker
npm install
npm test
```

`npm test` runs the real Worker code in wrangler's local runtime, with a **simulated** Geoapify
and **simulated** Firebase signing keys. Nothing is deployed and no real service is called.

## Setting it up later: steps you do yourself

Do these only after you've approved deployment. None of them needs a payment method.

1. **Geoapify**: sign up at geoapify.com (free plan, no card). Create a project just for
   Rider's Stop and copy its API key. Don't paste it into chat, code or files.
2. **Cloudflare**: sign up at dash.cloudflare.com (free plan). Don't add a payment method.
3. In a terminal, in this `worker` folder:
   ```
   npx wrangler login
   ```
   A browser window opens. Approve access for wrangler.
4. Create two long random secrets (at least 32 characters) for `ADMIN_TOKEN` and `IP_SALT`, for example
   in PowerShell:
   ```
   -join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})
   ```
   Run it twice and keep the admin one in your password manager.
5. Deploy and add the secrets. Each `secret put` command asks you to paste the value at a hidden prompt:
   ```
   npx wrangler deploy
   npx wrangler secret put GEOAPIFY_KEY
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put IP_SALT
   ```
   Until `GEOAPIFY_KEY` and `IP_SALT` are set, search replies `503 not_configured` and the app keeps
   using Photon. Without a 32+ character `ADMIN_TOKEN`, the status page stays switched off.
   `wrangler deploy` prints the Worker's address, like `https://riders-stop-search.<name>.workers.dev`.
6. Check it in PowerShell (replace the address and token):
   ```
   curl.exe https://riders-stop-search.<name>.workers.dev/v1/health
   curl.exe -H "Authorization: Bearer <ADMIN_TOKEN>" https://riders-stop-search.<name>.workers.dev/v1/admin/status
   ```
   Then one real search (uses 1 Geoapify credit):
   ```
   curl.exe -X POST -H "Origin: https://localhost" -H "Content-Type: application/json" --data-raw '{"text":"Karol Bagh, New Delhi"}' https://riders-stop-search.<name>.workers.dev/v1/autocomplete
   ```
   Expect `"source":"geoapify"` with Karol Bagh near lat 28.65, lon 77.19. The same command again
   should say `"source":"cache"`. The admin status should show `"used": 1`.
7. Put the address (not a key) in `www/js/config.js` as `searchProxyUrl`.
8. Build a **debug** APK and go through `../DEVICE_TEST_CHECKLIST.md` on a real phone.
9. Only after that, and each with approval: redeploy the website (`npm run deploy:web`) and build a release APK.

Before any **public** release, follow `../RELEASE_CHECKLIST.md`, especially turning on real
Firebase sign-in and setting `REQUIRE_AUTH = "true"`.
