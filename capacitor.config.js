// Capacitor configuration (JS so it can react to your Firebase setup).
//
// The native Firebase sign-in plugin needs android/app/google-services.json.
// Until that file exists the plugin is left out of the Android build, because it
// would crash the app on start; the app then uses its demo sign-in.
const fs = require('fs');
const path = require('path');

const hasFirebaseAndroid = fs.existsSync(path.join(__dirname, 'android', 'app', 'google-services.json'));

const androidPlugins = [
  '@capacitor/app',
  '@capacitor/geolocation',
  '@capacitor/splash-screen',
  ...(hasFirebaseAndroid ? ['@capacitor-firebase/authentication'] : []),
];

/** @type {import('@capacitor/cli').CapacitorConfig} */
module.exports = {
  appId: 'com.ridersstop.app',
  appName: "Rider's Stop",
  webDir: 'www',
  android: {
    includePlugins: androidPlugins,
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      style: 'DEFAULT',
      initialViewportFitValueHint: 'cover',
    },
    SplashScreen: {
      launchShowDuration: 600,
      launchAutoHide: true,
    },
    FirebaseAuthentication: {
      // The native side only sends and checks the SMS; the Firebase JavaScript SDK holds the
      // session, so Firestore and Storage see the same signed-in user on Android and the web.
      skipNativeAuth: true,
      providers: ['phone'],
    },
  },
};
