// Ride ended early: charge by reason; auto-end at drop (jsdom)
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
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
    w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function(){};
    w.matchMedia = () => ({ matches:false, addEventListener(){}, addListener(){} });
    w.localStorage.setItem('ridersStopUser', JSON.stringify({ name:'Asha' }));
    w.localStorage.setItem('ridersStopProfile', JSON.stringify({ gender:'none', contacts:[], setupDone:true }));
    w.localStorage.setItem('ridersStopGuide', JSON.stringify({plan:1,vehicle:1,compare:1,drivers:1,arriving:1,pickup:1,ride:1,safety:1,rate:1}));
  }});
const w = dom.window, d = w.document;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = el => el ? el.textContent.replace(/\s+/g,' ').trim() : '(none)';
const $ = id => d.getElementById(id), run = js => w.eval(js);
const step = () => run('WIZARD_STEPS[currentStep]');
const pick = id => { const r = d.querySelector(`#reason-list input[value="${id}"]`); r.checked = true; r.dispatchEvent(new w.Event('change', { bubbles:true })); };
function toRide(){
  run('restartDemo(); showStep(3); countdownLeft = 1; tickCountdown(); goNext(); finishArrival(); goNext(); startRide()');
}

(async () => {
  await sleep(200);
  const total = run('fareFor(selectedVehicle, tripKm())');
  console.log('total fare', total, '| B', run('checkpointAmount(1)'), '| C', run('checkpointAmount(2)'));

  // 1. rider's choice after B -> full fare
  toRide(); run("goToCheckpoint('step-b')");
  $('end-early-btn').click();
  console.log('sheet:', txt($('cancel-title')), '|', txt($('cancel-sub')), '| keep:', txt($('keep-ride-btn')), '| confirm:', txt($('confirm-cancel')));
  console.log('reasons:', [...d.querySelectorAll('#reason-list .reason span')].map(txt).join(' / '));
  console.log('before choosing:', txt($('fee-note')));
  pick('e_plans'); console.log('my choice:', txt($('fee-note')));
  pick('e_breakdown'); console.log('breakdown:', txt($('fee-note')));
  pick('unsafe'); console.log('unsafe:', txt($('fee-note')), '| SOS button:', !!d.querySelector('#fee-note .fee-sos'));
  pick('e_plans'); run('confirmCancel()');
  console.log('-> step:', step(), '| summary:', txt($('ride-summary')), '| report box hidden:', $('rate-report-box').hidden);

  // 2. captain refused after C -> up to C, under review
  toRide(); run("goToCheckpoint('step-c')"); run("goToCheckpoint('step-b')");   // went back in the demo: furthest reached is still C
  run("openCancel('early')"); pick('e_refused'); console.log('refused (reached C):', txt($('fee-note')));
  run('confirmCancel()');
  console.log('-> summary:', txt($('ride-summary')));

  // 3. unsafe before any checkpoint -> ₹0, SOS opens toolkit, report on rate screen
  toRide();
  run("openCancel('early')"); pick('unsafe'); console.log('unsafe at start:', txt($('fee-note')));
  d.querySelector('#fee-note .fee-sos').click();
  console.log('SOS -> toolkit open:', !$('safety-sheet').hidden, '| cancel sheet closed:', $('cancel-sheet').hidden, '| still riding:', step());
  run('closeSafety()'); run("openCancel('early')"); pick('unsafe'); run('confirmCancel()');
  console.log('-> summary:', txt($('ride-summary')), '| report box shown:', !$('rate-report-box').hidden);
  $('rate-report-btn').click(); console.log('report:', txt($('rate-report-btn')));

  // 4. Other -> full fare, with review note; cancel before ride still uses old wording
  toRide(); run("openCancel('early')"); pick('other'); console.log('other:', txt($('fee-note')), '| textarea shown:', !$('cancel-other').hidden);
  run('closeCancel()');
  run('restartDemo(); showStep(3); countdownLeft = 1; tickCountdown(); goNext()');
  run('openCancel()'); console.log('pre-ride cancel sheet:', txt($('cancel-title')), '| confirm:', txt($('confirm-cancel')), '| reasons:', d.querySelectorAll('#reason-list input').length);
  run('closeCancel()');

  // 5. auto end at drop
  toRide(); run("goToCheckpoint('step-d')");
  console.log('auto-end: banner', txt($('drop-banner')), '| early link hidden:', $('ride-end-row').hidden);
  await sleep(4300);
  console.log('-> step:', step(), '|', txt($('ride-summary')), '| report hidden:', $('rate-report-box').hidden);
  run('restartDemo()'); console.log('restart clears summary:', $('ride-summary').hidden, '| banner hidden:', $('drop-banner').hidden);
  console.log('errors:', errors.length ? errors : 'none');
  process.exit(0);
})();
