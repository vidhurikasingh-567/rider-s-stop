// Driver ratings, fair fares and complaints in the app and on the demo review page (jsdom).
//   node test15.js <path to www>
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : '(none)';

const results = []; let group = '';
function check(name, ok, detail){ results.push({ group, name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${!ok && detail !== undefined ? '  →  ' + JSON.stringify(detail) : ''}`); }

function loadApp(){
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/navigation to another Document/.test(e.message)) errors.push(e.message); });
  vc.on('error', e => errors.push(String(e)));
  let html = read('index.html');
  for (const s of ['js/theme.js', 'vendor/capacitor.js', 'js/config.js', 'js/backend.js', 'js/picks.js', 'js/fairness.js', 'js/fairness-demo.js', 'js/app.js', 'js/guide.js', 'js/native.js'])
    html = html.replace(`<script src="${s}"></script>`, '<script>' + (s === 'js/config.js' ? 'window.RIDERS_STOP_CONFIG = {};' : read(s)) + '</script>');
  html = html.replace('<script src="js/maps.js"></script>', '');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc, url: 'http://localhost:8080/', pretendToBeVisual: true,
    beforeParse(w){
      w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function(){};
      w.matchMedia = () => ({ matches: false, addEventListener(){}, addListener(){} });
      w.localStorage.setItem('ridersStopUser', JSON.stringify({ name: 'Asha' }));
      w.localStorage.setItem('ridersStopProfile', JSON.stringify({ gender: 'none', contacts: [], setupDone: true }));
      w.localStorage.setItem('ridersStopGuide', JSON.stringify({ plan: 1, vehicle: 1, compare: 1, drivers: 1, arriving: 1, pickup: 1, ride: 1, safety: 1, rate: 1 }));
    } });
  const w = dom.window, d = w.document;
  return { w, d, errors, $: id => d.getElementById(id), run: js => w.eval(js) };
}

(async () => {
  const t = loadApp(); const { w, d, $, run } = t;
  await sleep(200);
  const ADMIN = "{ role:'admin', id:'test-admin' }";
  const normal = run('fareFor(selectedVehicle, tripKm())');
  const expDisc = Math.min(30, Math.round(normal * 0.10));

  // ================================================================ driver cards
  group = 'driver cards';
  run('showStep(3)'); await sleep(50);
  const ramesh = txt(d.querySelector('#dc-0 .d-tag'));
  check('Ramesh: ★ 4.9 · 50 demo ratings · 203 rides', /★ 4\.9 · 50 demo ratings · 203 rides/.test(ramesh), ramesh);
  check('no discount shown for a well-rated driver', !d.querySelector('#dc-0 .fare-break'));
  const manojCard = $('nearby-manoj');
  check('Manoj: ★ 3.3 · 14 demo ratings', /★ 3\.3 · 14 demo ratings/.test(txt(manojCard.querySelector('.d-tag'))), txt(manojCard.querySelector('.d-tag')));
  check('Manoj stays under "not suggested" (fare complaints, not verified)', !!manojCard.closest('.not-suggested'));
  const fb = txt(manojCard.querySelector('.fare-break'));
  check(`fare shown before confirming: normal ₹${normal}, discount −₹${expDisc}, you pay ₹${normal - expDisc}`,
    fb.includes('Normal fare₹' + normal) && fb.includes('Riders Stop discount−₹' + expDisc) && fb.includes('You pay₹' + (normal - expDisc)), fb);
  check('the reason is explained, the driver keeps the full fare, labelled demo data',
    /recent ratings are low \(★ 3\.3 from 14 ratings\)/.test(fb) && fb.includes('still gets the full ₹' + normal) && /Demo data/.test(fb), fb);
  check('smart pick never picks Manoj', run('driverPick().id') !== 'manoj');

  // ================================================================ completed ride with a discount
  group = 'completed ride (discount)';
  run("restartDemo(); showStep(3); chooseNearbyDriver('manoj'); goNext()"); await sleep(50);
  check('arriving card shows what you pay', txt($('arrive-meta')).includes('You pay ₹' + (normal - expDisc)), txt($('arrive-meta')));
  run("finishArrival(); goNext(); startRide(); goToCheckpoint('step-d')");
  check('drop banner shows the amount payable', txt($('drop-banner-sub')).startsWith('₹' + (normal - expDisc)), txt($('drop-banner-sub')));
  await sleep(4300);
  const sum = txt($('ride-summary'));
  check('summary: normal fare, discount and amount paid shown separately',
    sum.includes('Normal fare₹' + normal) && sum.includes('Riders Stop discount−₹' + expDisc) && sum.includes('You pay₹' + (normal - expDisc)), sum);
  const ride = JSON.parse(run('JSON.stringify(fair().rides.find(r => r.id === currentRideId))'));
  check('ride recorded as completed for the rider', ride && ride.status === 'completed' && ride.driverId === 'manoj' && ride.passengerId === run('FD.riderId()'), ride);
  check('driver payout = normal fare; discount recorded as platform-funded',
    ride.fare.driverPayout === normal && ride.fare.platformFunded === expDisc && ride.fare.payable === normal - expDisc, ride.fare);

  // ================================================================ rating
  group = 'rating';
  d.querySelector('#star-input span[data-v="4"]').click();
  run('submitRating()');
  const r1 = JSON.parse(run('JSON.stringify(fair().ratings.filter(r => r.rideId === currentRideId))'));
  check('one rating saved for this ride', r1.length === 1 && r1[0].stars === 4 && r1[0].moderation === 'counted', r1);
  check('Manoj now has 15 valid ratings', run("FX.driverSummary(fair(), 'manoj', Date.now(), FD.cfg).validCount") === 15);
  check('"Change my rating" offered (once, within 24 hours)', !$('rate-change').hidden);
  run('changeRating()');
  d.querySelector('#star-input span[data-v="2"]').click();
  run('submitRating()');
  const r2 = JSON.parse(run('JSON.stringify(fair().ratings.filter(r => r.rideId === currentRideId))'));
  check('the change replaces the rating (still one per ride)', r2.length === 1 && r2[0].stars === 2 && r2[0].changes === 1, r2);
  check('a low rating on a first ride is held for checking, not counted', r2[0].moderation === 'flagged' && /checked before it counts/.test(txt($('rate-thanks'))), [r2[0].moderation, txt($('rate-thanks'))]);
  check('Manoj back to 14 valid ratings (flagged one not counted)', run("FX.driverSummary(fair(), 'manoj', Date.now(), FD.cfg).validCount") === 14);
  check('no second change offered', $('rate-change').hidden);
  check('a further change is refused', run("FX.rateRide(fair(), { rideId: currentRideId, passengerId: FD.riderId(), stars: 5 }, Date.now(), FD.cfg).error") === 'rating-locked');

  // ================================================================ complaint
  group = 'complaint';
  check('complaint form offered after the ride', !$('complaint-box').hidden && d.querySelectorAll('#complaint-cat option').length === 8);
  $('complaint-cat').value = 'extra-fare'; $('complaint-text').value = 'Asked for ₹20 more in cash at the drop.';
  run('submitComplaint()');
  check('complaint sent and pending review', /Sent ✓ · Waiting for review/.test(txt($('complaint-done'))), txt($('complaint-done')));
  $('complaint-cat').value = 'extra-fare'; run('submitComplaint()');
  check('same problem twice for one ride is refused', /already reported/.test(txt($('complaint-done'))), txt($('complaint-done')));
  $('complaint-cat').value = ''; run('submitComplaint()');
  check('a category is required', /Choose what happened/.test(txt($('complaint-done'))));
  const mine = JSON.parse(run('JSON.stringify(fair().complaints.filter(c => c.passengerId === FD.riderId()))'));
  check('stored with this ride and driver', mine.length === 1 && mine[0].driverId === 'manoj' && mine[0].rideId === ride.id && mine[0].status === 'pending', mine);

  group = 'my complaints';
  check('"My complaints" is in the account drawer', !$('complaints-group').hidden);
  run('openAccount(); openComplaints()');
  check('the sheet lists it with its status', !$('complaints-sheet').hidden && /Asked for extra fare or cash/.test(txt($('complaints-list'))) && /Waiting for review/.test(txt($('complaints-list'))), txt($('complaints-list')));
  check('no appeal before a decision', !d.querySelector('#complaints-list .appeal-form'));
  run(`FX.reviewComplaint(fair(), '${mine[0].id}', 'unsubstantiated', 'Fare records show the app fare was paid.', ${ADMIN}, Date.now()); fairSave(); renderComplaints()`);
  check('decision and its note shown', /Not upheld: not enough evidence/.test(txt($('complaints-list'))) && /Fare records show/.test(txt($('complaints-list'))));
  const form = d.querySelector('#complaints-list .appeal-form');
  check('appeal offered after the decision', !!form);
  form.querySelector('textarea').value = 'I have a photo of the cash request.';
  form.querySelector('button').click();
  check('appeal sent: waiting for review', /Your appeal: waiting for review/.test(txt($('complaints-list'))) && !d.querySelector('#complaints-list .appeal-form'), txt($('complaints-list')));
  check('Back closes the sheet (Android)', run('complaintsOpen()') === true && (run('closeComplaints()'), run('complaintsOpen()') === false));

  // ================================================================ early end: charges unchanged
  group = 'early end (no discount)';
  run("restartDemo(); showStep(3); chooseNearbyDriver('manoj'); goNext(); finishArrival(); goNext(); startRide(); goToCheckpoint('step-b')");
  run("openCancel('early')");
  const pick = id => { const r = d.querySelector(`#reason-list input[value="${id}"]`); r.checked = true; r.dispatchEvent(new w.Event('change', { bubbles: true })); };
  pick('e_plans'); run('confirmCancel()');
  const early = txt($('ride-summary'));
  check(`rider's own choice: full normal fare ₹${normal}, no discount`, early.includes('₹' + normal + ' · full fare') && !/discount/i.test(early), early);
  const er = JSON.parse(run('JSON.stringify(fair().rides.find(r => r.id === currentRideId))'));
  check('recorded as ended early with the existing charge', er.status === 'ended-early' && er.fare.charged === normal && er.fare.discount === 0, er);
  run("restartDemo(); showStep(3); chooseNearbyDriver('manoj'); goNext(); finishArrival(); goNext(); startRide(); goToCheckpoint('step-b')");
  run("openCancel('early')"); pick('e_breakdown'); run('confirmCancel()');
  const b = run('checkpointAmount(1)');
  check(`vehicle breakdown: up to the last checkpoint ₹${b}, unchanged`, txt($('ride-summary')).includes('₹' + b + ' · up to the last checkpoint'), txt($('ride-summary')));

  // ================================================================ well-rated driver: normal fare
  group = 'completed ride (normal)';
  run("restartDemo(); showStep(3); chooseDriver(0); goNext(); finishArrival(); goNext(); startRide(); goToCheckpoint('step-d')");
  await sleep(4300);
  check(`Ramesh: summary shows the fare ₹${normal}, no discount`, txt($('ride-summary')).includes('Fare₹' + normal) && !/discount/i.test(txt($('ride-summary'))), txt($('ride-summary')));

  // ================================================================ suspension after review
  group = 'suspension';
  check('Manoj can’t be suspended on the low rating alone', run(`FX.driverAction(fair(), 'manoj', 'suspension', 'Low rating', ${ADMIN}, Date.now(), FD.cfg).error`) === 'not-eligible-for-suspension');
  run(`fair().complaints.filter(c => c.driverId === 'manoj' && c.status === 'pending').forEach(c => FX.reviewComplaint(fair(), c.id, 'verified', 'Fare records confirm it', ${ADMIN}, Date.now()))`);
  check('after 3+ verified complaints an admin can suspend (temporary)', run(`FX.driverAction(fair(), 'manoj', 'suspension', 'Verified fare complaints', ${ADMIN}, Date.now(), FD.cfg).ok`) === true);
  run("fairSave(); applyDriverRatings(); restartDemo(); showStep(3)");
  check('suspended driver shown as unavailable and can’t be chosen', $('nearby-btn-manoj').disabled && /Unavailable/.test(txt($('nearby-btn-manoj'))) && /Temporarily unavailable after a review/.test(txt($('nearby-manoj'))));
  run("chooseNearbyDriver('manoj')");
  check('choosing a suspended driver does nothing', run('chosenDriver') === null);
  check('no discount shown for a suspended driver', !$('nearby-manoj').querySelector('.fare-break'));
  run(`FX.driverAction(fair(), 'manoj', 'reinstatement', 'Retraining done', ${ADMIN}, Date.now(), FD.cfg); fairSave(); applyDriverRatings(); restartDemo(); showStep(3)`);
  check('reinstated: available again', !$('nearby-btn-manoj').disabled);
  check('audit trail has the decisions', run("['complaint-unsubstantiated','driver-suspension','driver-reinstatement','appeal-complaint'].every(a => fair().audit.some(x => x.action === a))") === true);
  check('no script errors in the app', t.errors.length === 0, t.errors);

  // ================================================================ review page (demo, not deployed)
  group = 'review page';
  const errs = [];
  const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push(e.message)); vc.on('error', e => errs.push(String(e)));
  let rhtml = read('_review-demo.html').replace(/<link rel="stylesheet"[^>]*>/g, '');
  for (const s of ['js/fairness.js', 'js/fairness-demo.js', 'js/review-demo.js']) rhtml = rhtml.replace(`<script src="${s}"></script>`, '<script>' + read(s) + '</script>');
  const rdom = new JSDOM(rhtml, { runScripts: 'dangerously', virtualConsole: vc, url: 'http://localhost:8080/_review-demo.html', pretendToBeVisual: true,
    beforeParse(rw){ rw.confirm = () => true; } });
  const rw = rdom.window, rd = rw.document, R = id => rd.getElementById(id);
  await sleep(100);
  check('demo banner says there is no real sign-in or enforcement', /no real sign-in, no real enforcement/.test(txt(rd.querySelector('.rv-banner'))));
  const admin = txt(R('rv-admin'));
  check('admin: drivers, flagged ratings, complaints, appeals, passengers and audit trail', ['Drivers', 'Flagged ratings', 'Complaints', 'Appeals and disputes', 'Passengers with complaints', 'Audit trail'].every(h => admin.includes(h)));
  check('admin: flagged rating explained', /gave several low ratings to different drivers/.test(admin));
  check('admin: repeated-complaint signals shown for review', /Several complaints about different drivers/.test(admin) && /Pattern to check: admin review/.test(admin));
  R('dr-driver1').value = 'Testing'; rw.rv.driver('driver1', 'suspension');
  check('admin: suspending a 4.9 driver is refused with the reason', /Not allowed: suspension needs/.test(txt(R('rv-admin'))));
  rw.rv.driver('driver2', 'warning');
  check('admin: an action without a reason is refused', /Write a reason first/.test(txt(R('rv-admin'))));
  rw.showTab('driver'); rw.rv.pickDriver('manoj');
  const dv = txt(R('rv-driver'));
  check('driver view: rating, valid count and the platform-funded discount note', /★ 3\.3/.test(dv) && /14 valid ratings/.test(dv) && /you still get your full fare/.test(dv), dv.slice(0, 300));
  check('driver view: no passenger identities', !/demo-p\d|passenger demo/.test(R('rv-driver').innerHTML));
  const firstRating = rw.eval("RSFairnessDemo.load().ratings.find(r => r.driverId === 'manoj' && r.stars === 1).id");
  R('ds-' + firstRating).value = 'This rider was never in my vehicle';
  rw.rv.dispute(firstRating);
  check('driver view: a rating can be disputed', /Your dispute: pending/.test(txt(R('rv-driver'))));
  rw.showTab('admin');
  check('admin: the dispute appears for review', /by driver Manoj T\./.test(txt(R('rv-admin'))));
  check('no script errors on the review page', errs.length === 0, errs);

  const hosting = JSON.parse(read('../firebase.json')).hosting.ignore;
  check('review page and its script are excluded from the website', hosting.includes('_*.html') && hosting.includes('js/review-demo.js'));
  const gradle = read('../android/app/build.gradle');
  check('review page and its script are excluded from the Android APK', /ignoreAssetsPattern = '[^']*!_review-demo\.html[^']*!review-demo\.js/.test(gradle));

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed (demo data; mocked map)`);
  if (failed.length){ console.log('Failed:\n' + failed.map(f => ` - [${f.group}] ${f.name}`).join('\n')); process.exitCode = 1; }
  process.exit();
})();
