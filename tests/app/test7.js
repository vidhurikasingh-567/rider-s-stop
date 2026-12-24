// Cancel ride, women-only ride types, gender, contacts, checkpoint amounts, reporting (jsdom)
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

function load(storage){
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
      for (const k in storage) w.localStorage.setItem(k, storage[k]);
      w.localStorage.setItem('ridersStopGuide', JSON.stringify({plan:1,vehicle:1,compare:1,drivers:1,arriving:1,pickup:1,ride:1,safety:1,rate:1}));
    }});
  return { w: dom.window, d: dom.window.document, errors };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = el => el ? el.textContent.replace(/\s+/g,' ').trim() : '(none)';

(async () => {
  // ---------- returning rider (profile saved), woman, two contacts ----------
  let t = load({ ridersStopUser: JSON.stringify({ name:'Asha' }),
    ridersStopProfile: JSON.stringify({ gender:'woman', contacts:[{name:'Amma',phone:'9876500001'},{name:'Priya',phone:'9876500002'}], setupDone:true }) });
  let { w, d } = t; const $ = id => d.getElementById(id); const run = js => w.eval(js);
  await sleep(200);
  console.log('[woman] gate hidden (setup already done):', $('login-gate').style.display === 'none', '| women row shown:', !$('women-row').hidden);
  console.log('toolkit chips:', [...d.querySelectorAll('#checkin-chips .chip')].map(txt).join(', '), '| SOS sub:', txt($('sos-sub')));
  console.log('check-in row highlighted:', $('checkin-toggle').closest('.toolkit-row').classList.contains('highlight'));
  console.log('cp-explain alerts:', txt($('cp-explain-alerts')));

  // vehicles + women drivers
  run('goNext()');
  console.log('women hint (off):', !$('women-hint').hidden, txt($('women-hint')));
  run("selectVehicle('suv')");
  console.log('picked SUV:', run('selectedVehicle'));
  $('women-toggle').checked = true; run('setWomenOnly(true)');
  const unavailable = [...d.querySelectorAll('.vehicle-card.unavailable .v-name')].map(txt);
  console.log('women on -> unavailable:', unavailable.join(', '), '| note:', txt(d.querySelector('.vehicle-card.unavailable .v-note')));
  console.log('selection moved to:', run('selectedVehicle'), '| checked card:', txt(d.querySelector('.vehicle-card[aria-checked="true"] .v-name')), '| hint:', txt($('women-hint')));
  run("selectVehicle('premium')"); console.log('try premium -> still', run('selectedVehicle'));
  $('women-toggle').checked = false; run('setWomenOnly(false)');
  console.log('women off -> unavailable:', d.querySelectorAll('.vehicle-card.unavailable').length);

  // checkpoint amounts
  run("selectVehicle('auto')");
  const total = run('fareFor(selectedVehicle, tripKm())');
  const fares = () => [...d.querySelectorAll('#stepper .fare')].map(txt);
  console.log('total', total, '| stepper amounts before ride:', fares().join(' | '), '| expected B', Math.round(total*.38), 'C', Math.round(total*.70));

  // to arriving, cancel before arrival (free)
  run('goNext(); goNext()'); run('countdownLeft = 1; tickCountdown()'); run('goNext()'); await sleep(100);
  console.log('step:', run('WIZARD_STEPS[currentStep]'), '| cancel button:', !!$('cancel-ride-arriving'));
  $('cancel-ride-arriving').click();
  console.log('cancel sheet open:', !$('cancel-sheet').hidden, '| reasons:', d.querySelectorAll('#reason-list input').length, '| confirm disabled:', $('confirm-cancel').disabled, '| fee:', txt($('fee-note')));
  const pick = id => { const r = d.querySelector(`#reason-list input[value="${id}"]`); r.checked = true; r.dispatchEvent(new w.Event('change', { bubbles:true })); };
  pick('other'); console.log('Other -> textarea shown:', !$('cancel-other').hidden);
  pick('long'); console.log('too long, before arrival -> textarea hidden:', $('cancel-other').hidden, '| fee:', txt($('fee-note')));
  d.querySelector('.cancel-actions .secondary').click();
  console.log('Keep my ride -> sheet closed:', $('cancel-sheet').hidden, '| still arriving:', run('WIZARD_STEPS[currentStep]'));

  // after arrival: fee unless captain's fault
  $('skip-wait').click();
  run('openCancel()');
  pick('plans'); console.log('after arrival, changed plans:', txt($('fee-note')));
  pick('money'); console.log('after arrival, extra money:', txt($('fee-note')));
  pick('plans'); run('confirmCancel()');
  console.log('cancelled step:', run('WIZARD_STEPS[currentStep]'), '| summary:', txt($('cancel-summary')), '| report box hidden:', $('report-box').hidden, '| canGoBack:', run('canGoBack()'));
  console.log('captain marker removed? (progress -1 dispatched) arrival timer:', run('arrival.timer'));

  // Book another driver -> drivers, fresh offer
  d.querySelector('#cancelled .wnav-next').click();
  console.log('rebook -> step:', run('WIZARD_STEPS[currentStep]'), '| driver chosen:', run('driverChosen'), '| clock:', txt($('countdown-clock')), '| from kept:', $('from').value);

  // unsafe on the verify step -> report
  run('countdownLeft = 1; tickCountdown()');
  const firstPick = txt(d.querySelector('.chosen .dc-name'));
  run('goNext()'); $('skip-wait').click(); run('goNext()');
  console.log('verify step:', run('WIZARD_STEPS[currentStep]'), '| cancel on verify:', !!d.querySelector('#pickup .cancel-ride-btn'));
  d.querySelector('#pickup .cancel-ride-btn').click();
  pick('unsafe'); console.log('unsafe after arrival:', txt($('fee-note')));
  run('confirmCancel()');
  console.log('report box shown:', !$('report-box').hidden, '| summary:', txt($('cancel-summary')));
  $('report-btn').click();
  console.log('reported:', txt($('report-btn')), '| saved:', w.localStorage.getItem('ridersStopReported'));
  run('rebookDriver()');
  console.log('was', firstPick, '| card now:', txt(d.querySelector('#dc-0 .dc-name')), txt(d.querySelector('#dc-0 .d-note')), '| choose disabled:', $('dc-btn-0').disabled);
  run('countdownLeft = 1; tickCountdown()');
  console.log('auto-assign avoids reported:', txt(d.querySelector('.chosen .dc-name')));

  // Back closes the cancel sheet (native order lives in native.js; check helpers)
  run('goNext()'); run('openCancel()'); console.log('cancelOpen:', run('cancelOpen()')); run('closeCancel()');

  // drawer: contacts editor + gender change to man
  run('openAccount()');
  console.log('drawer contacts rows:', d.querySelectorAll('#drawer-contacts .contact-row').length, '| gender pressed:', txt(d.querySelector('#account-drawer [data-gender][aria-pressed="true"]')));
  d.querySelectorAll('#drawer-contacts .c-remove')[1].click();
  d.querySelector('#drawer-contacts .c-phone').value = '123'; run('saveDrawerContacts()');
  console.log('bad phone ->', txt($('drawer-contacts-error')));
  d.querySelector('#drawer-contacts .c-phone').value = '9876500009'; run('saveDrawerContacts()');
  console.log('saved:', !$('drawer-contacts-saved').hidden, '| chips:', [...d.querySelectorAll('#checkin-chips .chip')].map(txt).join(', '), '| SOS:', txt($('sos-sub')));
  run('showStep(1)'); $('women-toggle').checked = true; run('setWomenOnly(true)');
  run("pickGender('man', true)");
  console.log('[man] women row hidden:', $('women-row').hidden, '| womenOnly reset:', run('womenOnly'), '| hint hidden:', $('women-hint').hidden, '| highlight:', $('checkin-toggle').closest('.toolkit-row').classList.contains('highlight'));
  run("pickGender('none', true)");
  console.log('[prefer not to say] women row shown:', !$('women-row').hidden, '| hint hidden:', $('women-hint').hidden);
  run('closeAccount()');
  console.log('errors:', t.errors.length ? t.errors : 'none');

  // ---------- new rider: gender required, skip contacts ----------
  t = load({}); ({ w, d } = t);
  const $2 = id => d.getElementById(id); const run2 = js => w.eval(js);
  await sleep(200);
  $2('login-name').value = 'Ravi'; $2('login-phone').value = '9876543210'; run2('sendOtp()');
  console.log('[new] no gender ->', $2('gender-error').style.display, txt($2('gender-error')), '| OTP step:', $2('login-step-2').classList.contains('show'));
  d.querySelector('#login-step-1 [data-gender="man"]').click(); run2('sendOtp()');
  $2('login-otp').value = '1234'; run2('verifyLogin()'); await sleep(50);
  console.log('setup shown:', !$2('login-step-3').hidden, '| setup-mode:', d.querySelector('.login-card').classList.contains('setup-mode'));
  d.querySelector('#login-step-3 .link-plain').click(); await sleep(50);
  console.log('skip -> in app:', $2('login-gate').style.display === 'none', '| women row hidden (man):', $2('women-row').hidden, '| chips:', txt($2('checkin-chips')), '| SOS:', txt($2('sos-sub')));
  console.log('cp alerts:', txt($2('cp-explain-alerts')));
  run2('goNext(); goNext(); goNext(); countdownLeft = 1; tickCountdown(); goNext()'); await sleep(50);
  $2('skip-wait').click(); run2('goNext()'); run2('startRide()');
  run2("checkInLeg('step-b')");
  console.log('no contacts -> B sub:', txt(d.querySelector('#step-b .sub')), '| B fare:', txt(d.querySelector('#step-b .fare')), '| D fare:', txt(d.querySelector('#step-d .fare')));
  console.log('errors:', t.errors.length ? t.errors : 'none');
  process.exit(0);
})();
