// Copy this file to config.js and fill in your values. config.js is kept out of git.
window.RIDERS_STOP_CONFIG = {

  // ---- Map: OpenStreetMap services, free, no API key, no card --------------------------
  // Set enabled:false to show the built-in demo map instead.
  // These public services are run by volunteers / non-profits with fair-use limits,
  // fine for development and a small app. For heavy traffic, point these at your own
  // servers or a paid provider; the app code doesn't change.
  map: {
    enabled: true,
    // Map look (MapLibre style JSON). OpenFreeMap: liberty, bright, positron, dark, fiord.
    styleLight: 'https://tiles.openfreemap.org/styles/liberty',
    styleDark:  'https://tiles.openfreemap.org/styles/dark',
    // Place search + "address of this point" (Photon, OpenStreetMap data). With
    // searchProxyUrl set, Photon is only the backup for search as you type.
    searchUrl:  'https://photon.komoot.io',
    // Main place search: Geoapify autocomplete through your own Cloudflare Worker (worker/).
    // This is the Worker's public address, NOT a key: the Geoapify key lives only in the
    // Worker's encrypted secrets. Leave '' to keep Photon as the main search.
    searchProxyUrl: '',   // e.g. 'https://riders-stop-search.<your-subdomain>.workers.dev'
    // Routes, alternatives, distance and time (Valhalla, OpenStreetMap data)
    routingUrl: 'https://valhalla1.openstreetmap.de',
  },

  // Place search and routes stay in this country and start around this point.
  region: 'IN',
  defaultCenter: { lat: 12.9716, lng: 77.5946 },   // Bengaluru

  // Phone sign-in: numbers are typed as 10 digits and sent with this country code.
  phoneCountryCode: '+91',

  // Firebase console > Project settings > Your apps > Web app > "SDK setup and configuration" (Config).
  // Leave null to keep the demo sign-in (OTP 1234) and on-phone-only reviews.
  // For Android you also need android/app/google-services.json (see firebase/SETUP.md).
  firebase: null,
  // firebase: {
  //   apiKey: '…',
  //   authDomain: 'your-project.firebaseapp.com',
  //   projectId: 'your-project',
  //   storageBucket: 'your-project.firebasestorage.app',
  //   messagingSenderId: '…',
  //   appId: '…',
  // },
};
