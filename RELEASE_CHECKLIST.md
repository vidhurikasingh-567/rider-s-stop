# Before a public release

Rider's Stop is in **private development** right now. These must be done before the app or
website is released to the public.

## Sign-in and the search Worker

**Decision for the college demonstration (24 Dec 2026):** keep the demo sign-in (OTP 1234) and the
Worker's development mode (`REQUIRE_AUTH = "false"`). No Firebase phone sign-in, no paid services.
The accepted risk: anyone who finds the Worker address can use searches until the daily cap
(2,000) or their per-IP limit is reached. That costs nothing, but for the rest of that day search
falls back to Photon.
- [x] The sign-in card says **"Demo Login – Not real authentication"** while real sign-in isn't set up.
- [ ] Keep `DAILY_CREDIT_LIMIT = "2000"` (below Geoapify's free 3,000 a day) and the per-IP limits
      (`IP_PER_MINUTE = "30"`, `IP_PER_DAY = "500"`).
- [ ] Check the admin status now and then during the demo period.

Only if the app ever goes beyond a demo:
- [ ] Turn on real Firebase phone sign-in (`firebase` block in `www/js/config.js`,
      `android/app/google-services.json`), remove the demo sign-in, set `REQUIRE_AUTH = "true"`,
      redeploy the Worker, and check that signed-out requests get `401`.
- [ ] Review `IP_PER_MINUTE`, `IP_PER_DAY` and `USER_PER_DAY` against real usage.
- [ ] In `ALLOWED_ORIGINS`, keep only the website and `https://localhost` (the Android app, checked
      with `location.origin` on a phone). Remove the `http://localhost…`, `127.0.0.1` and
      `capacitor://localhost` development entries.
- [ ] All of `DEVICE_TEST_CHECKLIST.md` passed on at least one real phone (first run on a Galaxy A17
      on 24 Dec; the open items are listed there).
- [x] Pickup and Destination start empty every time the app opens; places count only when tapped
      in the suggestions or pinned; "Choose ride" stays unavailable until both are chosen.
- [ ] Ask Geoapify support to confirm that 24-hour caching of Autocomplete results is fine (see
      `worker/README.md`, "Caching and attribution").

## Driver ratings, fair fares and complaints (demo since 26 Dec 2026)
- [ ] Before anything beyond a demo: move rides, ratings, complaints, decisions and the audit trail
      to a server (see `DEVELOPMENT_HISTORY.md` section 21), with real driver and admin accounts.
- [ ] Remove or replace the seeded demo data (`www/js/fairness-demo.js`).
- [ ] The demo review page (`_review-demo.html`, `js/review-demo.js`) stays off the website
      (hosting ignore list). It is still copied into the APK, unlinked; remove it from release builds.

## Route recording and share links (since 26 Dec 2026)
- [ ] Deploy the Worker with `src/shares.js` and the website with `route.html` before telling
      anyone about share links (both need approval). Then test a link end to end.
- [ ] With real sign-in: require a token to create links (`REQUIRE_AUTH = "true"`) and tie links
      to accounts, so the owner can remove them from any device.
- [ ] Review `SHARE_PER_IP_DAY`, `SHARE_MAX_ACTIVE` and `SHARE_READ_PER_IP_MINUTE`.
- [ ] Deploy the Worker before (or with) the website: the website's report reason "blocked" and the
      saved-copy check (`/status`) need the new Worker.
- [ ] Decide on background recording (foreground service, new permission, Play Store declaration).
- [ ] Optional: verified Android App Links (`.well-known/assetlinks.json`) so `https` links open
      the app directly.
- [ ] Add the route pages and share links to the privacy policy: what is stored, for how long,
      and that anyone with a link can see the route.

## Costs
- [ ] Cloudflare: Workers **Free** plan, no payment method.
- [ ] Geoapify: **Free** plan, no payment method. The Worker cap (`DAILY_CREDIT_LIMIT`) stays below
      Geoapify's 3,000 a day.
- [ ] Firebase: **Spark** plan.

## Keys and secrets
- [ ] The Geoapify key exists only in Cloudflare Worker secrets (not in `config.js`, the APK, the
      website or git).
- [ ] `ADMIN_TOKEN` and `IP_SALT` are at least 32 random characters, kept only in Cloudflare and your
      password manager.

## Attribution
- [ ] "Powered by Geoapify" and "© OpenStreetMap contributors" stay visible where Geoapify results
      are shown. Both are required on Geoapify's free plan.
