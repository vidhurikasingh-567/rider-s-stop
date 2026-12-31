// Runs the app tests in tests/app against www/ (jsdom; maps, search and routing are mocked).
//   node tests/run-app-tests.js          all offline app tests (used by "npm test")
//   node tests/run-app-tests.js --live   only the optional live tests (test13, test17); see tests/README.md
//
// test.js and test3.js are legacy (see tests/README.md) and are not run here.
// A test counts as failed if it exits with an error, prints a "FAIL" line, or reports page errors
// (an "errors: ..." line that is not "none").
const { spawnSync } = require('child_process');
const os = require('os'), path = require('path');

const appDir = path.join(__dirname, 'app');
const www = path.join(__dirname, '..', 'www');
const live = process.argv.includes('--live');

const offline = [
  ['test2.js',  'browser vs native app shell, Android Back'],
  ['test4.js',  'login checks, safety setup, profile, live labels'],
  ['test5.js',  'live map: search, markers and routes'],
  ['test6.js',  'smart picks, guide, time/return, drivers, ride, rating'],
  ['test7.js',  'cancel, women-only rides, contacts, checkpoints, reports'],
  ['test8.js',  'ride ended early, auto-end at drop'],
  ['test9.js',  'live map: GPS, map taps and state picker'],
  ['test10.js', 'live map: typed-but-not-picked places, auto state'],
  ['test11.js', 'place search with a simulated Worker, Photon and network'],
  ['test12.js', 'search result labels (current maps.js)', [path.join(www, 'js', 'maps.js')]],
  ['test14.js', 'no-map fallback and the demo-login label'],
  ['test15.js', 'driver ratings, fair fares, complaints, review page (demo)'],
  ['test16.js', 'route recording, saved routes, another way, share links (local Worker)'],
  ['test18.js', 'demo saved routes, Saved Routes list, compact route cards, map/panel balance (local Worker)'],
  ['test19.js', 'safety wording: every safety tool says demo, nothing claims a message is sent'],
];
const liveTests = [
  ['test13.js', 'LIVE: real Worker cache, Valhalla and Photon (optional)',
    [process.env.RIDERS_STOP_WORKER_SECRETS || path.join(os.homedir(), '.riders-stop', 'worker-secrets.txt')]],
  ['test17.js', 'LIVE: road check and gap filling with the real Valhalla'],
];

const tests = live ? liveTests : offline;
const env = Object.assign({}, process.env, live ? { RIDERS_STOP_LIVE: '1' } : {});
let failed = 0;

for (const [file, about, extra = []] of tests){
  const args = [path.join(appDir, file), www, ...extra];
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: appDir, env, encoding: 'utf8', timeout: 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const lines = out.split(/\r?\n/);
  const problems = [];
  if (r.error) problems.push(r.error.message);
  if (r.status !== 0) problems.push('exit code ' + r.status);
  lines.filter(l => /^FAIL\b/.test(l)).forEach(l => problems.push(l.trim()));
  lines.filter(l => !/^(PASS|FAIL)\b/.test(l) && /\berrors\b[^:]*:\s*(?!none\b)\S/i.test(l))
    .forEach(l => problems.push(l.trim()));
  const summary = (lines.find(l => /^\d+\/\d+ passed/.test(l.trim())) || '').trim();
  const skipped = (lines.find(l => /^SKIPPED/.test(l)) || '').trim();
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (problems.length){
    failed++;
    console.log(`FAIL  ${file.padEnd(10)} ${about}  (${secs}s)`);
    problems.slice(0, 10).forEach(p => console.log('        ' + p.slice(0, 300)));
  } else {
    console.log(`ok    ${file.padEnd(10)} ${about}  (${secs}s)${summary ? '  ' + summary : ''}${skipped ? '  ' + skipped : ''}`);
  }
}

console.log(`\napp tests: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
