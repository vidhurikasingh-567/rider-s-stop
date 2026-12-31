// Safety wording (jsdom): the safety tools are simulated, so no text may claim that a message or
// alert is sent, that someone is told or matched, or that a location is shared. Every safety
// screen must say it is a demo, and the SOS and contacts texts must point to 112.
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

let pass = 0, fail = 0;
function check(name, ok, got){
  if (ok){ pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (got !== undefined ? '  → ' + JSON.stringify(got) : '')); }
}

// Claims a simulated tool must never make. "no alert is sent" and "nobody is messaged" are fine.
const CLAIMS = [
  [/(?<!\bno )\b(alert|message|text|SOS)s? (?:is |was |are |were |has been )?sent\b/i, 'says an alert/message was sent'],
  [/\bgets? a message\b/i, 'says contacts get a message'],
  [/\btold\b/i, 'says someone is told'],
  [/\b(?:goes|go|went) to\b/i, 'says the alert goes somewhere'],
  [/\b(?:control room|police|helpline)\b/i, 'names a real responder'],
  [/\bsends (?:a|an|your)\b/i, 'says it sends something'],
  [/(?<!\bno (?:live )?)\blocation (?:is |was )?shared\b/i, 'says the location is shared'],
  [/\b\d+ riders matched\b|\bbe matched with\b|\bverified riders\b/i, 'says real riders are matched'],
  [/\bwho should we alert\b/i, 'asks who to alert'],
];
function claimsIn(text){
  return CLAIMS.filter(([re]) => re.test(text)).map(([, why]) => why);
}
function noClaims(label, text){
  const found = claimsIn(text);
  check(label + ': makes no claim that anything is sent', found.length === 0, found.length ? { found, text } : undefined);
}

(async () => {
  // the pattern list itself: catches the old wording, lets the new wording through
  for (const old of ['They get a message at each checkpoint, and when you press Silent SOS.',
                     'Goes to Amma and the control room → police / women\'s helpline. Location shared only on press.',
                     'Silent text alert sent', 'Amma, Priya told', '2 riders matched · 9:30–10:00 PM',
                     'Sends a silent text or video alert.', 'It sends your live location without making a sound',
                     'Turn it on to be matched with verified riders heading the same way'])
    check('old wording is caught: "' + old.slice(0, 40) + '…"', claimsIn(old).length > 0);
  for (const ok of ['Demo – no alert is sent. In an emergency call 112.', 'Demo – no alert was sent',
                    'Demo – nobody is messaged.', 'In this demo nothing is sent and no location is shared.'])
    check('new wording passes: "' + ok + '"', claimsIn(ok).length === 0, claimsIn(ok));

  // ---------- rider with two contacts (woman), full ride ----------
  let t = load({ ridersStopUser: JSON.stringify({ name:'Asha' }),
    ridersStopProfile: JSON.stringify({ gender:'woman', contacts:[{name:'Amma',phone:'9876500001'},{name:'Priya',phone:'9876500002'}], setupDone:true }) });
  let { w, d } = t; const $ = id => d.getElementById(id); const run = js => w.eval(js);
  await sleep(200);

  const sheet = () => txt($('safety-sheet'));
  noClaims('safety toolkit (contacts, alerts on)', sheet());
  check('safety toolkit: SOS says "Demo – no alert is sent" and 112', /Demo – no alert is sent/.test(txt($('sos-sub'))) && /\b112\b/.test(txt($('sos-sub'))), txt($('sos-sub')));
  check('safety toolkit: SOS names the contacts only to say nothing reaches them', /not to Amma, Priya or anyone else/.test(txt($('sos-sub'))), txt($('sos-sub')));
  for (const h of ['Silent SOS (demo)', 'Check-in alerts (demo)', 'Companion match (demo)'])
    check('safety toolkit heading "' + h + '"', [...d.querySelectorAll('#safety-sheet h4')].some(e => txt(e) === h));
  check('trip safety note says the tools are a demo and gives 112', /demo: no alert is sent\. In an emergency call 112/.test(txt($('safety-explain'))), txt($('safety-explain')));
  check('checkpoint note (alerts on) says no alert is sent', /demo: no alert is sent to Amma, Priya/.test(txt($('cp-explain-alerts'))), txt($('cp-explain-alerts')));
  noClaims('checkpoint note (alerts on)', txt($('cp-explain-alerts')));

  // SOS pressed and released, in both modes
  for (const mode of ['text', 'video']){
    run(`setSosMode('${mode}')`);
    check(`SOS (${mode}) before press says demo`, /\(demo\)/.test(txt($('sos-label'))), txt($('sos-label')));
    $('sos-btn').click();
    noClaims(`SOS (${mode}) after press`, txt($('sos-label')));
    check(`SOS (${mode}) after press says demo`, /^Demo – /.test(txt($('sos-label'))), txt($('sos-label')));
    $('sos-btn').click();
  }

  // companion match switched on
  $('companion-toggle').checked = true; $('companion-toggle').dispatchEvent(new w.Event('change'));
  check('companion match (on) says sample riders, not real people', /Demo – .*sample riders.*Not real people/.test(txt($('companion-text'))), txt($('companion-text')));
  noClaims('companion match (on)', txt($('companion-text')));
  $('companion-toggle').checked = false; $('companion-toggle').dispatchEvent(new w.Event('change'));
  noClaims('companion match (off)', txt($('companion-text')));

  // check-in alerts switched off
  $('checkin-toggle').checked = false; $('checkin-toggle').dispatchEvent(new w.Event('change'));
  noClaims('safety toolkit (alerts off)', sheet() + ' ' + txt($('cp-explain-alerts')));
  $('checkin-toggle').checked = true; $('checkin-toggle').dispatchEvent(new w.Event('change'));

  // women drivers option
  run('showStep(1)');
  check('women drivers chip says demo', /Women drivers \(demo\)/.test(txt($('women-row'))), txt($('women-row')));
  check('women drivers hint (off) says demo drivers', /demo drivers/i.test(txt($('women-hint'))), txt($('women-hint')));
  $('women-toggle').checked = true; run('setWomenOnly(true)');
  check('women drivers hint (on) says demo drivers', /Demo drivers/.test(txt($('women-hint'))), txt($('women-hint')));
  $('women-toggle').checked = false; run('setWomenOnly(false)');

  // a ride with a checkpoint checked in
  run('goNext(); goNext(); goNext(); countdownLeft = 1; tickCountdown(); goNext()'); await sleep(50);
  $('skip-wait').click(); run('goNext()'); run('startRide()');
  run("checkInLeg('step-b')");
  const stepB = txt(d.querySelector('#step-b'));
  check('checked-in checkpoint says no alert went to the contacts', /Demo – no alert to Amma, Priya/.test(stepB), stepB);
  noClaims('checkpoint list after a check-in', txt($('stepper')));

  // account drawer: emergency contacts
  run('openAccount()');
  const drawerGroup = $('drawer-contacts').closest('.drawer-group');
  check('drawer: emergency contacts labelled demo, nobody messaged, 112', /Emergency contacts \(demo\)/.test(txt(drawerGroup)) && /nobody is messaged/.test(txt(drawerGroup)) && /\b112\b/.test(txt(drawerGroup)), txt(drawerGroup).slice(0, 160));
  noClaims('drawer: emergency contacts', txt(drawerGroup));
  run('closeAccount()');
  check('no page errors (rider with contacts)', t.errors.length === 0, t.errors);

  // ---------- new rider: first-sign-in safety setup, no contacts ----------
  t = load({}); ({ w, d } = t);
  const $2 = id => d.getElementById(id); const run2 = js => w.eval(js);
  await sleep(200);
  $2('login-name').value = 'Ravi'; $2('login-phone').value = '9876543210';
  d.querySelector('#login-step-1 [data-gender="woman"]').click(); run2('sendOtp()');
  $2('login-otp').value = '1234'; run2('verifyLogin()'); await sleep(50);
  const setup = txt($2('login-step-3'));
  check('setup screen shown', !$2('login-step-3').hidden);
  check('setup screen says demo, no alert is sent, 112', /Demo – no alert is sent/.test(setup) && /nobody is messaged/.test(setup) && /\b112\b/.test(setup), setup.slice(0, 200));
  noClaims('setup screen', setup);
  d.querySelector('#login-step-3 .link-plain').click(); await sleep(50);
  noClaims('safety toolkit (no contacts)', txt($2('safety-sheet')));
  check('SOS (no contacts) says "Demo – no alert is sent" and 112', txt($2('sos-sub')) === 'Demo – no alert is sent. In an emergency call 112.', txt($2('sos-sub')));
  check('checkpoint note (no contacts) says demo', /demo: no alert is sent/.test(txt($2('cp-explain-alerts'))), txt($2('cp-explain-alerts')));
  noClaims('checkpoint note (no contacts)', txt($2('cp-explain-alerts')));
  check('no page errors (new rider)', t.errors.length === 0, t.errors);

  // ---------- first-time tips (guide.js) for the ride and safety screens ----------
  const guide = read('js/guide.js');
  const tipTexts = [...guide.matchAll(/text:'((?:[^'\\]|\\.)*)'/g)].map(m => m[1]);
  check('guide tips found', tipTexts.length > 10, tipTexts.length);
  for (const sel of ['#safety-fab', '#sos-btn', '#checkin-toggle', '#companion-toggle', '.stepper-wrap']){
    const m = guide.match(new RegExp("sel:'" + sel.replace(/[.#]/g, c => '\\' + c) + "'[^}]*text:'((?:[^'\\\\]|\\\\.)*)'"));
    const tip = m ? m[1] : '';
    check(`tip for ${sel} says demo`, /\bdemo\b/i.test(tip), tip);
    noClaims(`tip for ${sel}`, tip);
  }

  // ---------- the static markup as a whole ----------
  const html = read('index.html').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const page = new JSDOM(html).window.document;
  for (const id of ['login-step-3', 'safety-explain', 'safety-sheet', 'women-row'])
    noClaims('markup #' + id, txt(page.getElementById(id)));

  console.log(`\n${pass}/${pass + fail} passed (simulated safety tools; demo data)`);
  process.exit(fail ? 1 : 0);
})();
