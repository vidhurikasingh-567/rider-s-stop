# Firebase setup for Rider's Stop (free Spark plan, no card)

Until these steps are done the app uses its demo sign-in (OTP 1234) and keeps reviews on the phone only.

Everything below works on Firebase's free **Spark** plan, which never asks for a card.
The map doesn't need Firebase or Google Cloud at all: it uses OpenStreetMap services.

What the free plan does **not** include, so the app skips it:
- **Cloud Storage** (file uploads). The app doesn't upload anything yet and only loads Storage
  if an upload is ever attempted.
- **Real SMS codes.** On Spark, phone sign-in works only with the *test numbers* you add in step 2.
  Real riders' numbers get the message "Real SMS codes need Firebase's paid plan…".

## 1. Create the project
1. Go to https://console.firebase.google.com and sign in with your Google account.
2. Click **Create a project** (or **Get started with a Firebase project**).
3. Type a name, e.g. `riders-stop`. If it offers a list of existing Google Cloud projects and
   the list is empty, that's fine: just type the new name. Firebase makes the Cloud project for you.
4. Turn Google Analytics **off** (the app doesn't use it) › **Create project**.
5. New projects start on Spark. Don't click **Upgrade**, and you'll never be asked for a card.

## 2. Turn on phone sign-in and add test numbers
**Build › Authentication › Get started › Sign-in method › Phone › Enable › Save.**

On the same Phone page, open **Phone numbers for testing** and add a few, for example:

| Phone number      | Code   |
|-------------------|--------|
| +91 99999 00001   | 123456 |
| +91 99999 00002   | 123456 |

In the app, enter the 10 digits (`9999900001`), tap Send OTP, then type the code. No SMS is sent.

Authentication › Settings › **Authorized domains** should list `localhost` (it does by default).
That covers both the Android app (`https://localhost`) and browser testing (`http://localhost:8080`).

## 3. Create the database
**Build › Firestore Database › Create database** › choose a location close to your riders
(e.g. `asia-south1`, Mumbai; it can't be changed later) › start in **production mode**.

Skip **Storage**: it asks for the paid Blaze plan.

## 4. Add the security rules
Open `firestore.rules` from this folder, copy all of it into **Firestore Database › Rules**,
and click **Publish**. (`storage.rules` is only for later, if you ever move to Blaze.)

(Or with the Firebase CLI: `npx firebase-tools deploy --only firestore:rules`.)

## 5. Register the web app (used by the app's JavaScript, on Android too)
**Project settings (gear) › Your apps › Web (`</>`)** › nickname `Rider's Stop web` ›
leave "Firebase Hosting" unticked › Register.
Copy the `firebaseConfig` values into `www/js/config.js`, replacing `firebase: null`:

```js
firebase: {
  apiKey: '…',
  authDomain: '…firebaseapp.com',
  projectId: '…',
  storageBucket: '…',
  messagingSenderId: '…',
  appId: '…',
},
```

(The web API key isn't a secret: Firebase web keys are meant to be in the app. The security
rules are what protect the data.)

## 6. Register the Android app (needed for phone sign-in on Android)
**Project settings › Your apps › Add app › Android**
- Package name: `com.ridersstop.app`
- Debug signing certificate SHA-1 (this computer's debug key):
  `01:3B:FC:FB:9E:8B:17:E7:2C:56:B7:1A:F4:EB:13:54:28:46:DD:33`

After registering, open the Android app's settings and also **Add fingerprint** with the SHA-256:
`2A:09:44:D0:FA:D5:26:7D:0A:0D:0A:D6:A8:22:91:55:CF:39:7A:1E:00:E0:4B:89:0F:A4:D7:4F:73:56:1C:AE`

Download **google-services.json** and save it as exactly
`riders-stop\android\app\google-services.json` (next to `build.gradle` in that folder; check
Windows didn't rename it `google-services (1).json`).
Then run `npm run build:debug`: the native sign-in plugin is included automatically once that file exists.

Also add the **release** key's fingerprints (the key that signs `app-release.apk`),
or sign-in will fail in the release app:
- Release SHA-1: `2E:8F:11:3A:3A:7B:A7:DE:0C:49:E9:BE:03:04:44:A1:34:45:00:B2`
- Release SHA-256: `09:31:4B:95:9D:60:8C:65:37:9E:83:C3:E1:7A:B0:A8:04:24:07:F9:01:B5:F4:6F:2F:9D:31:A8:F7:31:30:7F`

If you later publish on Google Play with Play App Signing, Play re-signs the app with its own key:
add the "App signing key" fingerprints from Play Console › Setup › App signing as well.

## Free-plan limits worth knowing
- Firestore on Spark: 1 GiB stored, 50,000 reads, 20,000 writes and 20,000 deletes per day.
  Past that, requests fail until the next day; nothing is charged.
- If you later want real SMS for real riders, that needs the Blaze plan (card required, pay per SMS).
  A free alternative is Google sign-in, which works on Spark.

## Website link (Firebase Hosting)

The web version of the app is published at **https://rider-s-stop-cd277.web.app**
(also https://rider-s-stop-cd277.firebaseapp.com). It works in any phone browser, Android or iPhone.

To publish changes after editing files in `www/`:

```
npm run deploy:web
```

This updates the website only (not the database or storage rules). The first time on a new
computer, run `npx firebase login` once. Settings: `firebase.json` (hosting section) and `.firebaserc` (project).
