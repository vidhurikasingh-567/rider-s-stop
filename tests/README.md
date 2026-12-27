# Tests

```
npm install        # once: installs jsdom (development only)
npm test           # rules tests + app tests + Worker tests
npm run test:fairness  # rules tests for ratings, fares and complaints
npm run test:routes    # rules tests for route recording and saved routes
npm run test:app   # app tests only
npm run test:worker
npm run test:live  # optional live test (see below)
```

`npm test` makes no network calls and needs no keys, secrets or `www/js/config.js`.

## App tests (`tests/app/`)

These tests load `www/index.html` and the app scripts in [jsdom](https://github.com/jsdom/jsdom).
The map (MapLibre), place search, routing and the sign-in are mocked or simulated.
They do not replace testing on a real phone (see `DEVICE_TEST_CHECKLIST.md`).

Each file runs as `node tests/app/<file> <path to www>`. The runner is `tests/run-app-tests.js`.
A test fails if it exits with an error, prints a `FAIL` line, or reports page errors.

| File | Covers | In `npm test` |
|---|---|---|
| test2.js | browser vs native app shell, Android Back | yes |
| test4.js | login checks, safety setup, profile, live labels | yes |
| test5.js | live map: search, markers and routes | yes |
| test6.js | smart picks, guide, time/return, drivers, ride, rating | yes |
| test7.js | cancel, women-only rides, contacts, checkpoints, reports | yes |
| test8.js | ride ended early, auto-end at drop | yes |
| test9.js | live map: GPS, map taps and state picker | yes |
| test10.js | live map: typed-but-not-picked places, auto state | yes |
| test11.js | place search with a simulated Worker, Photon and network (109 checks) | yes |
| test12.js | search result labels (takes a second argument: the maps.js to load) | yes |
| test14.js | no-map fallback and the demo-login label (8 checks) | yes |
| test15.js | driver ratings, fair fares, complaints, review page; demo data (56 checks) | yes |
| test16.js | route recording, saved routes, another way, share links, web version (129 checks; starts the local Worker) | yes |
| test18.js | demo saved routes (labels, sharing, remove/hide, no duplicates), Saved Routes list, compact route cards, map/panel balance (84 checks; starts the local Worker) | yes |
| test17.js | **live**: road check and gap filling with the real Valhalla | no, `npm run test:live` |
| test13.js | **live**: real Worker cache, Valhalla and Photon | no, `npm run test:live` |
| test.js | legacy: from when the app was one script file | no |
| test3.js | legacy: the earlier Google Maps version | no |
| demo-trip.js | helper: picks the two demo places by tapping, as a user must | (helper) |

Tests 2, 4–10 and 12 mostly print what they observe for a person to read.
The runner fails them only on errors. Tests 11, 14, 15, 16 and 18 (and 13, 17) check each expected value.

`fixtures/maps-before-search-fixes.js` is the maps.js from before the two search fixes. To see the
before/after difference: `node tests/app/test12.js www tests/app/fixtures/maps-before-search-fixes.js`.

## Optional live test (test13)

`npm run test:live` uses the real Worker. It runs only if both of these are present:

- `www/js/config.js` (not committed) with `map.searchProxyUrl` set; the Worker address is read from there.
- the Worker secrets file outside the project. The default is `%USERPROFILE%\.riders-stop\worker-secrets.txt`;
  `RIDERS_STOP_WORKER_SECRETS` can point somewhere else. It is used only to read the credit count.

If either is missing, the test prints `SKIPPED` and passes. Searches are allowed only for the two
places expected to be in the Worker's 24-hour cache. If a place has dropped out of the cache, the test
guard still lets the request through, and the Worker may then use Geoapify credits for it; the
"credits unchanged" check will show this. Valhalla and Photon are called for real.

## Rules tests (`tests/fairness/`)

`npm run test:fairness` runs `fairness.test.js` (28 tests, Node's built-in test runner) against
`www/js/fairness.js`: rating averages and bands, the rolling window, the discount and its cap,
complaints, misuse checks, reviews, appeals and the audit trail.

The demo review page can be opened with `npm run serve` and then
`http://localhost:8080/_review-demo.html`.

## Route rules tests (`tests/routes/`)

`npm run test:routes` runs `route-memory.test.js` (22 tests) against `www/js/route-memory.js`.
The GPS readings are **simulated**: made along a real road route saved from Valhalla
(`fixtures/mg-road-cubbon-park.json`, MG Road to Cubbon Park, Bengaluru), with noise, bad
readings, pauses and gaps added. Real GPS is tested on a phone (`DEVICE_TEST_CHECKLIST.md`).

test16 also starts the Worker locally (`worker/node_modules` must be installed:
`npm --prefix worker install`) so share links are tested against the real Worker code.

## Worker tests (`worker/test/`)

`npm run test:worker` (same as `npm --prefix worker test`) tests the Cloudflare Worker locally.
