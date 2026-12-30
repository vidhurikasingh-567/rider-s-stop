<div align="center">

# Rider's Stop

### Beyond Navigation. Remember Your Routes.

A route-planning app for India that **remembers the routes you discover**, so you can compare
them, reuse them and share them.

![Platform: Android 8.0+](https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white)
![Website](https://img.shields.io/badge/Website-HTML%20%7C%20CSS%20%7C%20JS-1572B6)
![Capacitor 9](https://img.shields.io/badge/Capacitor-9-119EFF?logo=capacitor&logoColor=white)
![Map data: OpenStreetMap](https://img.shields.io/badge/Map%20data-OpenStreetMap-7EBC6F?logo=openstreetmap&logoColor=white)
![Status: demo](https://img.shields.io/badge/status-demo-orange)

</div>

---

## Vision

Map apps calculate a route from road data. Riders often know something better: the lane that
avoids a jam, the road that is well lit at night, the way their regular auto driver takes.
That knowledge usually lives only in their heads.

**Rider's Stop turns a trip you have actually taken into a route you can keep.** It records the
trip with your phone's GPS, saves it on your phone, and puts it next to the calculated routes
the next time you travel, so **you** choose the way.

Rider's Stop is an **Android app** and a **website**, built from one shared code base of plain
HTML, CSS and JavaScript in `www/`, packaged for Android with [Capacitor](https://capacitorjs.com/).

> **Project status: demo.** Maps, search, routing, road warnings and GPS route recording work
> for real. Rides, drivers, ratings, complaints, fares and the in-ride safety tools are
> **simulated or use demo data**. Route sharing is built and tested locally, but its
> **deployment is pending**. See [Known limitations](#known-limitations-and-demo-features).

## Route Memory: the core feature

| Step | What happens |
|---|---|
| **1. Record** | Your phone's real GPS traces the trip, with Pause, Resume and Stop. Readings less accurate than 35 m, impossible jumps and the jitter of standing still are dropped. A signal gap starts a new piece instead of being drawn as a straight line. |
| **2. Review** | A preview shows the route, distance, recorded time and GPS quality before anything is saved. |
| **3. Save** | Name the route. It is stored **only on your phone**. |
| **4. Remember** | Open **Saved Routes** to view, rename or delete your routes at any time. |
| **5. Reuse** | **Use for a trip** puts the saved route next to up to 3 calculated routes, with distance and time, plus warnings for one-way, narrow, unpaved, private or not-passable roads. You choose; the app never switches your route just because another one is shorter. |

Recording uses GPS only while the app is open, and Saved Routes keeps three clearly labelled
**demo routes** ("DEMO ROUTE – NOT PERSONALLY RECORDED") apart from your own.

## Main features

| Feature | How it works | Status |
|---|---|---|
| **Live map** | MapLibre GL with OpenFreeMap styles and OpenStreetMap data, in light and dark themes | Working |
| **Place search** | Geoapify autocomplete through the project's Cloudflare Worker, which keeps the key on the server, with Photon (OpenStreetMap) as the backup | Working |
| **Route comparison** | Valhalla routing: a main route plus 2 alternatives, compared with your saved route | Working |
| **Road warnings** | Worked out from the OpenStreetMap road details (surface, road type, access, lanes) that Valhalla returns along each route | Working |
| **Route Memory** | Record, review, save, rename, delete and reuse routes (above) | Working; stored on the phone |
| **Route sharing** | A link through WhatsApp, Telegram, SMS or copy. The first and last 150 m are hidden by default; links expire after 1, 7 or 30 days and can be revoked; a web page shows the shared route. Only the route is shared, never your live location. | **Built and tested locally; deployment pending** |
| **Suggest Another Way** | During a ride, other ways to the drop, including your saved routes, are suggested. Nothing changes unless you agree. | Simulated: the suggestion is made on the same phone |
| **Ratings, complaints, fair fare** | Rules engine in `www/js/fairness.js`: rating bands, a minimum number of ratings, dispute handling and a platform-funded discount | Demo data on the phone |
| **Safety tools** | Silent SOS, check-in alerts, emergency contacts, companion match, women-only rides | **Simulated: no alert or message is sent** |
| **First-time guide** | Short tips the first time each screen opens | Working |

## Screenshots

<!--
  SCREENSHOTS: enable this block only after real captures are added to docs/screenshots/
  (a separate, approved step). Every image must be a genuine capture of the current build
  showing demo data only: no personal names, phone numbers or real locations.

| Plan a trip | Compare with a saved route | Saved Routes |
|---|---|---|
| ![Planner](docs/screenshots/plan.png) | ![Route comparison](docs/screenshots/compare.png) | ![Saved Routes](docs/screenshots/saved-routes.png) |

| Recording | Preview before saving | Share a route |
|---|---|---|
| ![Recording](docs/screenshots/recording.png) | ![Recording preview](docs/screenshots/recording-preview.png) | ![Share link](docs/screenshots/share.png) |
-->

Screenshots of the current build will be added here.

## Technology and architecture

| Layer | Technology |
|---|---|
| App and website | Plain HTML, CSS and JavaScript (no framework, no bundler) |
| Android | Capacitor 9 (App, Geolocation and Splash Screen plugins); minimum Android 8.0 (API 26), target SDK 37 |
| Map | MapLibre GL JS 6 (bundled) with OpenFreeMap styles |
| Routing | Valhalla (public OpenStreetMap server) |
| Search | Geoapify via a Cloudflare Worker; Photon as the backup |
| Worker | Cloudflare Workers (Free plan) with a SQLite Durable Object for the daily budget, rate limits, cache and share links |
| Website hosting | Firebase Hosting |
| Optional real sign-in | Firebase phone authentication, Firestore and Storage; **off by default** (demo login) |
| Tests | Node's built-in test runner, jsdom (app tests with a mocked map), Wrangler local runtime (Worker tests) |

```mermaid
flowchart LR
    App["Android app / website<br/>(www/)"] -->|map tiles| OFM[OpenFreeMap]
    App -->|routes| VAL[Valhalla]
    App -->|backup search| PH[Photon]
    App -->|search, share links| W["Cloudflare Worker<br/>+ Durable Object"]
    W -->|adds the key on the server| GEO[Geoapify]
    App -. "saved routes, profile" .-> LS[("Phone storage")]
```

The Geoapify API key exists **only** in the Worker's encrypted secrets. It is never in the app,
the website, `config.js` or Git. The Worker logs no search text, coordinates, IP addresses,
tokens or keys. Details are in [worker/README.md](worker/README.md).

## Project structure

```
rider-s-stop/
├── www/                       App code (shared by the Android app and the website)
│   ├── index.html             Main app
│   ├── route.html             Page that shows a shared route
│   ├── css/  fonts/           Styles and bundled fonts
│   ├── vendor/                Bundled libraries (MapLibre, Firebase, Capacitor)
│   └── js/
│       ├── route-memory.js    Recording and saved-route rules (no screen code)
│       ├── route-ui.js        Record, save, reuse, suggest and share screens
│       ├── maps.js            Live map, search and routing
│       ├── fairness.js        Ratings, fair-fare and complaint rules (demo data in fairness-demo.js)
│       ├── demo-routes.js     The three demo saved routes
│       ├── app.js             Trip planner and the simulated ride
│       └── config.example.js  Configuration template (copy to config.js)
├── android/                   Android project (Capacitor, Gradle)
├── worker/                    Cloudflare Worker: search proxy and share links
├── tests/                     Rules tests and app tests (see tests/README.md)
├── tools/                     Local web server and library copying
├── firebase/                  Firebase rules and optional setup guide
├── DEVICE_TEST_CHECKLIST.md   Testing on a real Android phone
├── RELEASE_CHECKLIST.md       Before a public release
└── DEVELOPMENT_HISTORY.md     Record of changes and decisions
```

## Getting started

**Prerequisites:** [Git](https://git-scm.com/) and [Node.js](https://nodejs.org/), a current
release (the project is developed with Node.js 26). Building the Android app also needs
[Android Studio](https://developer.android.com/studio) (Android SDK) and JDK 21.

```bash
git clone https://github.com/vidhurikasingh-567/rider-s-stop.git
cd rider-s-stop
git checkout feature/ui-layout

npm ci                  # app dependencies (exact versions from the lockfile)
npm ci --prefix worker  # Worker dependencies
```

Then create your configuration file (next section) and start the website locally:

```bash
npm run serve           # http://localhost:8080
```

A narrow browser window, or the browser's device toolbar, shows the phone layout.

## Configuration

The app reads its settings from `www/js/config.js`. That file is **not** in the repository:
each developer creates their own copy from the template.

```bash
copy www\js\config.example.js www\js\config.js     # Windows
cp www/js/config.example.js www/js/config.js       # macOS / Linux
```

The template works as it is, with no keys:

| Setting | Default | Notes |
|---|---|---|
| `map` | OpenFreeMap, Photon, Valhalla | Free public OpenStreetMap services with fair-use limits |
| `map.searchProxyUrl` | `''` (empty) | Empty means Photon is the main search. The project's Worker address is shared privately with collaborators who need it. **Never commit it.** |
| `region`, `defaultCenter` | `IN`, Bengaluru | Search and routes stay in India |
| `firebase` | `null` | Keeps the demo login (OTP `1234`). Real phone sign-in is optional: see [firebase/SETUP.md](firebase/SETUP.md). |

To run your own Worker for Geoapify search and share links, follow
[worker/README.md](worker/README.md). The Geoapify key goes into the Worker's encrypted secrets
only (`wrangler secret put`), never into a file.

## Testing

Create `www/js/config.js` first: some app tests read it.

```bash
npm test                # all of the suites below, in order
npm run test:fairness   # ratings, fares and complaint rules
npm run test:routes     # route recording and saved-route rules
npm run test:app        # app tests (jsdom, mocked map)
npm run test:worker     # Worker tests (local runtime, simulated services)
```

`npm test` makes no calls to real services and needs no keys. Maps, search, routing, GPS and
sign-in are mocked, so it does **not** replace testing on a phone: use
[DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md) for that. `npm run test:live` is an
optional project-owner test against the real Worker. It needs private files that are not in the
repository, and without them it prints `SKIPPED`. Each test is described in
[tests/README.md](tests/README.md).

## Building the Android app

```bash
npm run build:debug
# → android/app/build/outputs/apk/debug/app-debug.apk
```

This copies the bundled libraries, syncs `www/` into the Android project (`cap sync android`)
and runs Gradle.

- The npm build scripts call `gradlew.bat`, so they run on **Windows**. On macOS or Linux, run
  `npm run sync`, then `cd android && ./gradlew assembleDebug`.
- If Gradle can't find Java, set `JAVA_HOME` to a JDK 21. If it can't find the Android SDK, open
  `android/` once in Android Studio, or set `ANDROID_HOME`.
- Install on a phone with USB debugging:
  `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.
- After changing anything in `www/`, run `npm run sync` (or a build) again.

**Release builds** (`npm run build:release`) are signed with the project owner's private key,
read from a file outside the repository; without it the release APK is unsigned. Official APKs
are published by the project owner only. Collaborators only need debug builds.

## Known limitations and demo features

- **Not an emergency service.** Silent SOS, check-in alerts and the other safety tools are
  **simulated**: the SOS button only changes on screen, and **no alert or message is sent** to
  emergency contacts, a control room, the police or a helpline. Companion match shows sample
  text, and the women-only option filters the demo driver list. In an emergency in India, call
  **112**.
- **Rides and drivers are simulated.** There is no live driver dispatch and no real-time
  driver–passenger communication.
- **Ratings, complaints and the fair-fare discount** run on the phone with demo data.
- **Sign-in is a demo login** (OTP `1234`) unless Firebase is set up.
- **Route sharing: deployment pending.** Built and tested locally; the updated Cloudflare Worker
  and website are not deployed yet, so share links won't open until that deployment is done
  and verified.
- **GPS recording works only while the app is open.**
- **Saved routes stay on the phone.** They are not backed up and are deleted on uninstall.
- Map, routing and backup search use free public services with fair-use limits.
- Search and routing are limited to India.

## Contributing

Contributions go through branches and pull requests into **`feature/ui-layout`**. Never push
directly to `feature/ui-layout` or `main`.

1. Start from the latest `feature/ui-layout` (collaborators) or fork the repository (everyone
   else), and create a branch such as `feature/short-description`.
2. Use your GitHub **noreply** email for commits (GitHub → Settings → Emails) to keep your
   personal address private:
   ```bash
   git config user.name "your-github-username"
   git config user.email "your-id+your-github-username@users.noreply.github.com"
   ```
3. Run `npm test` and check `git status`. Add only the files you changed (avoid `git add .`).
4. Push your branch and open a pull request with **base: `feature/ui-layout`** (GitHub suggests
   `main`; change it). Describe the change and how you tested it, with screenshots for visual
   changes.
5. The project owner reviews and merges. Deployments and releases are done only by the project
   owner: please don't run `npm run deploy:web`, `wrangler deploy` or other deploy commands.

**Never commit:**

| File | Why |
|---|---|
| `www/js/config.js` | Local configuration; may hold private service addresses |
| API keys (for example Geoapify), `.env`, `.dev.vars`, tokens, salts, passwords | Anyone could misuse them |
| `*.jks`, `*.keystore`, `keystore.properties` | They control who can publish app updates |
| `google-services.json`, service-account or credential files | Firebase and Google project credentials |
| `*.apk`, `*.aab`, `node_modules/`, `android/app/build/`, `android/build/`, `android/.gradle/`, `android/app/src/main/assets/`, `android/local.properties` | Build outputs and machine-specific files |
| Screenshots, logs or test data with personal details | Names, phone numbers and precise locations are private |

If a secret is committed by mistake, **don't just delete it in a new commit**: tell the project
owner right away so the secret can be replaced.

Found a bug? Open an issue, but please don't include personal information.

## More documentation

[tests/README.md](tests/README.md) · [worker/README.md](worker/README.md) ·
[firebase/SETUP.md](firebase/SETUP.md) · [DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md) ·
[RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) · [DEVELOPMENT_HISTORY.md](DEVELOPMENT_HISTORY.md)

<sub>Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Map styles
by OpenFreeMap. Routing by Valhalla. Search by Photon and Geoapify.</sub>
