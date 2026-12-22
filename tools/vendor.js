// Copies browser builds from node_modules into www/vendor (no bundler needed).
// Runs as part of `npm run sync`, so the copies always match the installed versions.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const files = [
  ['node_modules/@capacitor/core/dist/capacitor.js', 'www/vendor/capacitor.js'],
  // MapLibre GL JS (BSD-3): the map. The worker must sit next to the main file.
  ['node_modules/maplibre-gl/dist/maplibre-gl.mjs', 'www/vendor/maplibre/maplibre-gl.mjs'],
  ['node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', 'www/vendor/maplibre/maplibre-gl-worker.mjs'],
  ['node_modules/maplibre-gl/dist/maplibre-gl.css', 'www/vendor/maplibre/maplibre-gl.css'],
  ['node_modules/maplibre-gl/LICENSE.txt', 'www/vendor/maplibre/LICENSE.txt'],
  // Firebase "compat" builds: plain scripts that define window.firebase
  ['node_modules/firebase/firebase-app-compat.js', 'www/vendor/firebase/firebase-app-compat.js'],
  ['node_modules/firebase/firebase-auth-compat.js', 'www/vendor/firebase/firebase-auth-compat.js'],
  ['node_modules/firebase/firebase-firestore-compat.js', 'www/vendor/firebase/firebase-firestore-compat.js'],
  ['node_modules/firebase/firebase-storage-compat.js', 'www/vendor/firebase/firebase-storage-compat.js'],
];

for (const [from, to] of files){
  const dest = path.join(root, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(root, from), dest);
}
console.log('vendor: copied ' + files.length + ' files');
