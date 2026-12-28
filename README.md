# Rider's Stop

Rider's Stop is a ride-planning app for India, available as an **Android app** and a **website**.
Both are built from the same plain HTML, CSS and JavaScript code in `www/`, packaged for Android
with [Capacitor](https://capacitorjs.com/).

> **Project status: demo.** Rides and drivers are simulated (there is no real driver-to-rider
> communication), the sign-in is a demo login (not real authentication), and the demo saved
> routes are sample data.

## Features

- **Live map and place search:** MapLibre with OpenStreetMap data; place search through a
  Cloudflare Worker, with Photon as the backup.
- **Route comparison:** alternative routes with distance and estimated time (Valhalla routing).
- **Route recording and route memory:** record a trip, save it, and reuse it later
  ("Use for a trip").
- **Demo saved routes:** three clearly labelled sample routes, kept separate from personal routes.
- **Suggest Another Way:** during a ride, other ways to the drop (including your saved routes)
  are suggested and the rider decides. Rides are simulated, so this happens on one phone.
- **Route sharing:** expiring, revocable share links, plus a page that shows a shared route.
- **Driver ratings, fair fares and passenger complaints** (demo data, stored on the phone).
- **Safety features:** safety contacts, checkpoints, women-only ride preference and reports.

## Folder structure

```
rider-s-stop/
├── www/                     App code (shared by the Android app and the website)
│   ├── index.html           Main app page
│   ├── route.html           Page that shows a shared route
│   ├── css/                 Styles
│   ├── js/                  App scripts
│   │   └── config.example.js   Configuration template (copy to config.js, see below)
│   ├── fonts/               Bundled web fonts
│   └── vendor/              Bundled third-party libraries (MapLibre, Firebase, Capacitor)
├── android/                 Android project (Capacitor, Gradle)
├── worker/                  Cloudflare Worker: place-search proxy and route share links
│   ├── src/                 Worker code
│   ├── test/                Worker tests (run locally with simulated services)
│   └── README.md            Worker setup and limits
├── tests/                   Rules tests and app tests (see tests/README.md)
├── tools/                   Helper scripts (local web server, library copying)
├── firebase/                Firebase rules and setup guide
├── capacitor.config.js      Capacitor settings (app ID, plugins)
├── firebase.json            Website hosting settings
├── package.json             Scripts and dependencies
├── DEVICE_TEST_CHECKLIST.md What to test on a real Android phone
├── RELEASE_CHECKLIST.md     What must be done before a public release
└── DEVELOPMENT_HISTORY.md   Record of changes and decisions
```

## Prerequisites

| Tool | Notes |
|---|---|
| [Git](https://git-scm.com/) | To clone the repository and work on branches |
| [Node.js](https://nodejs.org/) | A current release (the project is developed with Node.js 26); includes npm |
| [Android Studio](https://developer.android.com/studio) | Installs the Android SDK; the app compiles against SDK 37 and supports Android 8.0 (API 26) and newer |
| JDK 21 | Needed by the Android build (Android Studio includes one) |

You only need Node.js to run the tests and the website locally. Android Studio and the JDK are
needed only to build the Android app.

## Setup from a fresh clone

**1. Clone the repository and switch to the main working branch**

Copy the repository address from the green **Code** button on GitHub, then:

```bash
git clone <repository-url>
cd rider-s-stop
git checkout feature/ui-layout
```

The repository is private: you need to have accepted the collaborator invitation first. The
first time you connect, Git opens a browser window to sign in to GitHub with your own account.

**2. Install the dependencies** (both the app and the Worker have their own)

```bash
npm ci
cd worker
npm ci
cd ..
```

`npm ci` installs the exact versions listed in the lockfiles.

**3. Create your local configuration file**

The app reads its settings from `www/js/config.js`. That file is **not** in the repository,
because each developer keeps their own copy. Create it from the template:

Windows (Command Prompt or PowerShell):

```bash
copy www\js\config.example.js www\js\config.js
```

macOS or Linux:

```bash
cp www/js/config.example.js www/js/config.js
```

The template works as it is:

- The map, routing and Photon place search use free public OpenStreetMap services; no keys needed.
- `searchProxyUrl` is empty, so place search uses Photon. The project owner can give you the
  Worker address privately if you need it. Never commit it.
- `firebase` is `null`, so the app uses the demo sign-in (OTP `1234`).

Some tests read `www/js/config.js`, so **create it before running the tests**.

**4. Run the tests**

```bash
npm test
```

All tests should pass. See [Testing](#testing) below.

## Running the website locally

```bash
npm run serve
```

Then open <http://localhost:8080> in your browser. On a narrow browser window, or with the
browser's device toolbar, it looks and behaves like the phone app.

## Testing

```bash
npm test                # everything below, in order
npm run test:fairness   # rules for ratings, fares and complaints
npm run test:routes     # rules for route recording and saved routes
npm run test:app        # app tests (the app runs in jsdom with a mocked map)
npm run test:worker     # Worker tests (local runtime, simulated services)
```

`npm test` makes no calls to real services and needs no keys or secrets. Maps, place search,
routing, GPS and sign-in are mocked or simulated, so the tests do **not** replace testing on a
real phone: use `DEVICE_TEST_CHECKLIST.md` for that. Details of each test file are in
[tests/README.md](tests/README.md).

Please run `npm test` before every pull request.

## Building the Android debug app

```bash
npm run build:debug
```

This copies the bundled libraries, syncs `www/` into the Android project (`cap sync android`)
and builds a debug APK:

```
android/app/build/outputs/apk/debug/app-debug.apk
```

Notes:

- The npm build scripts call `gradlew.bat`, so they run on **Windows**. On macOS or Linux run
  `npm run sync`, then `cd android && ./gradlew assembleDebug`.
- If Gradle cannot find Java, set `JAVA_HOME` to your JDK 21 folder. If it cannot find the
  Android SDK, open the `android/` folder once in Android Studio (it creates
  `android/local.properties`), or set `ANDROID_HOME`.
- To open the project in Android Studio: `npm run open`.
- To install on a phone with USB debugging turned on:
  `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`

After changing anything in `www/`, run `npm run sync` (or a build) again so the Android
project gets the new files.

**Release builds** are signed with the project owner's private key and are made only by the
project owner. Collaborators only need debug builds.

## Files that must never be committed

Most of these are already blocked by `.gitignore`, but always check `git status` before you
commit.

| Never commit | Why |
|---|---|
| `www/js/config.js` | Your local configuration; may contain private service addresses |
| API keys of any kind (for example Geoapify) | The Geoapify key exists **only** in the Cloudflare Worker's encrypted secrets, never in code, the app or Git |
| Secrets and tokens (`.env`, `.dev.vars`, admin tokens, salts, passwords) | Anyone with repository access could misuse them |
| Keystores and signing files (`*.jks`, `*.keystore`, `keystore.properties`) | They control who can publish updates to the app |
| `google-services.json`, service-account or credentials files | Firebase and Google project credentials |
| APK and app bundle files (`*.apk`, `*.aab`) | Build outputs; releases are distributed separately |
| Build and generated folders (`android/app/build/`, `android/build/`, `android/.gradle/`, `android/app/src/main/assets/`) | Recreated by the build and by `npm run sync` |
| `node_modules/` and `worker/node_modules/` | Reinstalled by `npm ci` |
| `android/local.properties` | Specific to your computer (Android SDK path) |
| Screenshots, logs or test data containing personal details | Names, phone numbers and precise locations are private |

If you accidentally commit a secret, **do not just delete it in a new commit**: tell the
project owner right away so the secret can be replaced.

## Collaboration workflow

All work goes through branches and pull requests. Never commit or push directly to
`feature/ui-layout` or `main`.

**1. Start from the latest `feature/ui-layout`**

```bash
git checkout feature/ui-layout
git pull
```

**2. Create your own feature branch**

Use a short, descriptive name that starts with `feature/`:

```bash
git checkout -b feature/new-app-logo
```

**3. Set your own name and email** (once per clone)

```bash
git config user.name "your-github-username"
git config user.email "your-id+your-github-username@users.noreply.github.com"
```

Your private GitHub "noreply" address is shown under GitHub → Settings → Emails. Using it keeps
your personal email out of the project history.

**4. Make your changes, test them, and commit**

```bash
git status                  # check which files changed
npm test                    # make sure everything still passes
git add <the files you changed>
git commit -m "Short description of the change"
```

Add only the files you meant to change (avoid `git add .`), and check that none of the files
listed in [Files that must never be committed](#files-that-must-never-be-committed) are included.

**5. Push your branch**

```bash
git push -u origin feature/new-app-logo
```

**6. Open a pull request into `feature/ui-layout`**

1. On GitHub, click **Compare & pull request** (or **Pull requests → New pull request**).
2. Set **base** to **`feature/ui-layout`** (GitHub suggests `main` by default; change it) and
   **compare** to your branch.
3. Describe what you changed and how you tested it. Add screenshots for visual changes.
4. Click **Create pull request**.

**7. Review and updates**

The project owner reviews the pull request. If changes are requested, make them on the same
branch, commit and push again; the pull request updates automatically. The project owner merges
the pull request once it is approved.

**Keeping your branch up to date:** if `feature/ui-layout` has moved on while you were working:

```bash
git checkout feature/ui-layout
git pull
git checkout feature/new-app-logo
git merge feature/ui-layout
```

## Deployments and releases

Deploying the website (Firebase Hosting), deploying the Cloudflare Worker, signing release
builds and publishing releases are done **only by the project owner**. Please do not run
`npm run deploy:web`, `wrangler deploy` or any other deployment command.

## More documentation

- [tests/README.md](tests/README.md): what each test covers
- [worker/README.md](worker/README.md): the Cloudflare Worker, its limits and its setup
- [firebase/SETUP.md](firebase/SETUP.md): optional real Firebase sign-in setup
- [DEVICE_TEST_CHECKLIST.md](DEVICE_TEST_CHECKLIST.md): testing on a real Android phone
- [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md): what must be done before a public release
