// Smart picks, guide, time/return, drivers, arriving -> verify -> ride -> rate (jsdom)
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const pickDemoTrip = require('./demo-trip');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
vc.on('error', e => errors.push(String(e)));
let html = read('index.html');
for (const s of ['js/theme.js','vendor/capacitor.js','js/config.js','js/backend.js','js/picks.js','js/app.js','js/guide.js','js/native.js']){
  html = html.replace(`<script src="${s}"></script>`, '<script>' + read(s) + '</script>');
}
html = html.replace('<script src="js/maps.js"></script>', '');
const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole:vc, url:'http://localhost:8080/', pretendToBeVisual:true,
  beforeParse(w){
    w.scrollTo = () => {};
    w.Element.prototype.scrollIntoView = function(){};
    w.matchMedia = () => ({ matches:false, addEventListener(){}, addListener(){} });
    w.Element.prototype.getBoundingClientRect = function(){
      for (let n = this; n && n.nodeType === 1; n = n.parentElement){
        if (n.hidden || n.style.display === 'none') return { top:0,left:0,right:0,bottom:0,width:0,height:0 };
      }
      return { top:300, left:20, right:380, bottom:360, width:360, height:60 };
    };
  }});
const w = dom.window, d = w.document;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = el => el ? el.textContent.replace(/\s+/g,' ').trim() : '(none)';
const $ = id => d.getElementById(id);
const run = js => w.eval(js);
const step = () => run('WIZARD_STEPS[currentStep]');

(async () => {
  await sleep(200);
  w.localStorage.setItem('ridersStopGuide', JSON.stringify({plan:1,vehicle:1,compare:1,drivers:1,arriving:1,pickup:1,ride:1,safety:1,rate:1}));
  $('login-name').value = 'Asha'; $('login-phone').value = '9876543210';
  run("pickGender('woman')"); run('sendOtp()'); await sleep(50);
  $('login-otp').value = '1234'; run('verifyLogin()'); await sleep(50);
  run("addContactRow('setup-contacts')"); const rows = d.querySelectorAll('#setup-contacts .contact-row');
  rows[0].querySelector('.c-name').value='Amma'; rows[0].querySelector('.c-phone').value='9876500001';
  rows[1].querySelector('.c-name').value='Priya'; rows[1].querySelector('.c-phone').value='9876500002';
  run('finishSetup(false)'); await sleep(300);
  console.log('profile saved:', w.localStorage.getItem('ridersStopProfile'));
  run('guideClose()');
  await pickDemoTrip({ d, w }, sleep);

  // ---- time ----
  console.log('time label at start:', txt($('time-label')), '| hour:', $('time').value, '| panel hidden:', $('time-panel').hidden);
  $('time-chip').click();
  console.log('panel open:', !$('time-panel').hidden, '| time row hidden on Now:', $('time-row').hidden);
  run("setRideDay('tomorrow')"); $('time-input').value = '22:15'; run('applyRideTime()');
  console.log('tomorrow 22:15 ->', txt($('time-label')), '| hour:', $('time').value, '| night note:', $('night-note').classList.contains('show'));
  run("setRideDay('today')"); $('time-input').value = '00:01'; run('applyRideTime()');
  console.log('today 00:01 (past) ->', txt($('time-label')), '| hint:', txt($('time-hint')));
  $('time-input').value = '21:40'; run("setRideDay('tomorrow')"); run('toggleTimePanel(false)');

  // ---- return trip ----
  $('return-toggle').checked = true; $('return-toggle').dispatchEvent(new w.Event('change'));
  console.log('return panel shown:', !$('return-panel').hidden, '|', txt($('return-why')));
  run('goNext()'); await sleep(50);
  console.log('night+return pick:', txt(d.querySelector('.vehicle-card:has(.smart) .v-name')), '|', txt(d.querySelector('.vehicle-card .why')));
  run('goBack()');
  $('time-input').value = '14:00'; run('applyRideTime()');
  console.log('day out, 10:30 PM back:', txt(d.querySelector('.vehicle-card:has(.smart) .v-name')), '|', txt(d.querySelector('.vehicle-card .why')));
  $('return-time').value = '16:00'; $('return-time').dispatchEvent(new w.Event('change'));
  console.log('return 4 PM:', txt($('return-why')));
  $('return-toggle').checked = false; $('return-toggle').dispatchEvent(new w.Event('change'));
  console.log('return off -> panel hidden:', $('return-panel').hidden);
  $('time-input').value = '21:40'; run('applyRideTime()');

  // ---- routes ----
  run('goNext(); goNext()'); await sleep(50);
  console.log('step:', step(), '| tags on marigold:', txt(d.querySelector('.route-card[data-id="marigold"] .card-tags')));
  console.log('bad tags styled:', d.querySelectorAll('.route-card[data-id="fastest"] .tag.bad').length, '| add-tag inputs on cards:', d.querySelectorAll('.route-card input').length, '| review forms on cards:', d.querySelectorAll('.route-card .review-form').length);
  console.log('reviews shown before See all:', d.querySelectorAll('.route-card[data-id="marigold"] .review-item').length, '| button:', txt(d.querySelector('.route-card[data-id="marigold"] .see-all')));
  run("toggleAllReviews('route-marigold')");
  console.log('after See all:', d.querySelectorAll('.route-card[data-id="marigold"] .review-item').length, '|', txt(d.querySelector('.route-card[data-id="marigold"] .see-all')));

  // live-style routes get demo reports
  run(`setLiveRoutes([{id:'l1',name:'Via A',eta:20,dist:'7.0',distKm:7,live:true,aiType:'fastest-live',light:null},
                      {id:'l2',name:'Via B',eta:24,dist:'6.5',distKm:6.5,live:true,aiType:'alt-live',light:null}])`);
  console.log('live chips:', [...d.querySelectorAll('.route-card .badge-row')].map(txt).join(' | '));
  console.log('live pick:', txt(d.querySelector('.route-card:has(.smart) .route-name')), '|', txt(d.querySelector('.route-card .why')));
  run("selectRoute('l2')");

  // ---- drivers ----
  run('goNext()'); await sleep(50);
  console.log('step:', step(), '| nearby shown:', [...d.querySelectorAll('#driver-list > .driver .dc-name')].map(txt).join(', '));
  console.log('not suggested:', txt(d.querySelector('.not-suggested summary')), '| open:', d.querySelector('.not-suggested').open, '| note:', txt(d.querySelector('.not-suggested .d-note')));
  console.log('red flag line anywhere:', d.querySelectorAll('.d-flag').length, '| driver1 reviews shown:', d.querySelectorAll('#dc-0 .review-item').length, txt(d.querySelector('#dc-0 .see-all')));
  run("Object.assign(nearbyDrivers.find(x=>x.id==='manoj'), {rating:5, rides:2000}); driverState.manoj.reviews=[{rating:5,quote:'x'}]; renderDriverChoice(); renderNearbyDrivers();");
  run('countdownLeft = 1; tickCountdown()');
  console.log('auto-assign (manoj boosted, still not suggested):', txt($('countdown-clock')), '|', txt(d.querySelector('.chosen .dc-name')));

  // ---- arriving ----
  run('goNext()'); await sleep(700);
  console.log('step:', step(), '| title:', txt($('arrive-title')), '| eta:', txt($('arrive-eta')), '| status:', txt($('arrive-status')), '| progress:', $('arrive-progress').style.width);
  console.log('card:', txt($('arrive-name')), '|', txt($('arrive-meta')), '|', txt($('arrive-plate')), '| otp:', txt(d.querySelector('#ride-otp strong')), '| next disabled:', $('next-arriving').disabled);
  console.log('safety button hidden before ride:', $('safety-fab').hidden);
  await sleep(4000);
  console.log('after 4s eta:', txt($('arrive-eta')), '|', txt($('arrive-status')));
  $('skip-wait').click();
  console.log('skip -> title:', txt($('arrive-title')), '| pill:', txt($('arrive-pill')), '| next enabled:', !$('next-arriving').disabled, '| skip hidden:', $('skip-wait').hidden);

  // ---- verify ----
  run('goNext()'); await sleep(50);
  console.log('step:', step(), '| plate to match:', txt($('plate-status')), '| canGoBack:', run('canGoBack()'), '| start disabled:', $('next-pickup').disabled);
  $('sim-btn').click(); await sleep(2500);
  console.log('checks ok:', d.querySelectorAll('.check-item.ok').length, '|', txt($('ride-status')), '| start enabled:', !$('next-pickup').disabled);

  // ---- ride ----
  $('next-pickup').click(); await sleep(50);
  console.log('step:', step(), '| info:', txt($('ride-info')), '| safety button shown:', !$('safety-fab').hidden);
  console.log('banner:', !$('ride-banner').hidden, txt($('ride-banner')), '| pointer:', !$('ride-pointer').hidden, $('ride-pointer').style.left, '| pos:', txt($('ride-pos')), '| here:', d.querySelector('.step-node.here').id);
  d.getElementById('step-b').click();
  console.log('tap B -> pointer', $('ride-pointer').style.left, '| here:', d.querySelector('.step-node.here').id, '| pos:', txt($('ride-pos')), '| B checked in?', run("checkpointDone['step-b']"));
  d.querySelector('#step-c .step-checkin-btn').click();
  console.log('Check in C -> pointer', $('ride-pointer').style.left, '| here:', d.querySelector('.step-node.here').id, '|', txt($('ride-pos')), '| C sub:', txt(d.querySelector('#step-c .sub')));
  d.getElementById('step-a').click();
  console.log('tap A -> pointer', $('ride-pointer').style.left, '|', txt($('ride-pos')));
  await sleep(3400); console.log('banner auto-hides:', $('ride-banner').hidden);
  console.log('checkpoint buttons:', d.querySelectorAll('#stepper .step-checkin-btn').length, '| toolkit inside ride panel:', !!d.querySelector('#ride #toolkit-wrap'), '| verify checks in ride panel:', !!d.querySelector('#ride .verify-checks'));
  $('safety-fab').click();
  console.log('safety sheet open:', !$('safety-sheet').hidden, '| has SOS/check-in/companion:', !!d.querySelector('#safety-sheet #sos-btn'), !!d.querySelector('#safety-sheet #checkin-toggle'), !!d.querySelector('#safety-sheet #companion-toggle'));
  $('sos-btn').click();
  console.log('SOS:', txt($('sos-label')));
  $('sos-btn').click();
  d.querySelector('#safety-sheet .back-btn').click();
  console.log('sheet closed:', $('safety-sheet').hidden);
  const before = run("(routeState.l2.tagCounts||{})['Well-lit']||0");
  d.querySelector('#road-tag-row .tag:not(.applied)').click();
  $('road-tag-input').value = 'Pothole near signal'; run('addRoadTagCustom()');
  console.log('road tags applied:', [...d.querySelectorAll('#road-tag-row .tag.applied')].map(txt).join(', '), '| route l2 tags now:', run("routeState.l2.tags.join(', ')"), '| Well-lit count', before, '->', run("routeState.l2.tagCounts['Well-lit']"));
  run("checkInLeg('step-b')");
  console.log('check-in B:', txt(d.querySelector('#step-b .sub')));

  // ---- rate ----
  console.log('end ride button gone:', !$('end-ride'), '| auto-end note:', txt($('auto-end-note')));
  run("goToCheckpoint('step-d')"); await sleep(100);
  console.log('at D -> banner:', txt($('drop-banner')), '| still ride:', step());
  run("goToCheckpoint('step-c')"); console.log('moved back to C -> banner hidden:', $('drop-banner').hidden); await sleep(4200); console.log('no auto-end after moving back:', step());
  run("goToCheckpoint('step-d')"); await sleep(4300);
  console.log('auto-ended -> summary:', txt($('ride-summary')));
  console.log('step:', step(), '| safety button hidden:', $('safety-fab').hidden, '| canGoBack:', run('canGoBack()'), '| back buttons in rate:', d.querySelectorAll('#rate .back-btn').length);
  console.log('route review for:', txt(d.querySelector('.rr-name')));
  w.setMiniStar(d.querySelector('#route-review .mini-stars span[data-v="5"]'), 5);
  $('review-text-route-l2').value = 'Felt safe all the way'; run("submitReview('route','l2')");
  console.log('thanks shown:', !$('rr-thanks').hidden, '| route l2 first review:', run("routeState.l2.reviews[0].quote + ' (' + routeState.l2.reviews[0].when + ')'"));
  run('ratingValue=5'); run('submitRating()');
  run('restartDemo()');
  console.log('restart -> step:', step(), '| arrival reset:', txt($('arrive-title')), '| sim:', txt($('sim-btn')), '| ride tags cleared:', run('rideTags.size'));

  // ---- guide on the new screens ----
  w.localStorage.removeItem('ridersStopGuide');
  run('guideRestart()'); await sleep(400);
  console.log('plan tips:', txt(d.querySelector('.guide-count')), txt(d.querySelector('.guide-bubble h4')));
  run('guideClose()');
  console.log('errors:', errors.length ? errors : 'none');
  process.exit(0);
})();
