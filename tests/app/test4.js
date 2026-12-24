const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tick = (ms=30) => new Promise(r => setTimeout(r, ms));

function mockFirebase(w, log){
  let user = null, authCb = null;
  const off = () => {};
  const auth = {
    get currentUser(){ return user; },
    setPersistence: async () => {},
    onAuthStateChanged(cb){ authCb = cb; setTimeout(() => cb(user), 0); return off; },
    signInWithPhoneNumber: async (phone, verifier) => { log.sentTo = phone; log.verifier = !!verifier;
      return { confirm: async (code) => { if (code !== '123456') throw { code:'auth/invalid-verification-code' };
        user = { uid:'U1', displayName:null, phoneNumber:phone, updateProfile: async p => { user.displayName = p.displayName; log.profile = p; } };
        authCb && authCb(user); return { user }; } }; },
    signOut: async () => { log.signedOut = true; user = null; authCb && authCb(null); },
  };
  const docs = []; const adds = []; const sets = [];
  const fsApi = {
    doc: p => ({ onSnapshot(cb){ docs.push(p); cb({ data: () => undefined }); return off; }, set: async (d, o) => { sets.push({p, d, o}); } }),
    collection: p => { const q = { orderBy(){ return q; }, limit(){ return q; }, onSnapshot(cb){ docs.push(p); cb({ docs: [] }); return off; }, add: async d => { adds.push({p, d}); } }; return q; },
  };
  log.adds = adds; log.sets = sets; log.watched = docs;
  const firebase = {
    initializeApp: c => { log.init = c; },
    auth: Object.assign(() => auth, { Auth:{ Persistence:{ LOCAL:'local' } }, RecaptchaVerifier: class { constructor(id, o){ log.recaptcha = id; } clear(){} },
      PhoneAuthProvider:{ credential:(a,b)=>({a,b}) } }),
    firestore: Object.assign(() => fsApi, { FieldValue:{ arrayUnion: x => ({ union:x }), serverTimestamp: () => 'TS' } }),
    storage: () => ({ ref: () => ({}) }),
  };
  w.firebase = firebase;
  // pretend the vendor <script>s loaded
  const orig = w.Node.prototype.appendChild;
  w.Node.prototype.appendChild = function(n){ if (n.tagName === 'SCRIPT' && /vendor\/firebase/.test(n.src)){ log.scripts = (log.scripts||0)+1; setTimeout(() => n.onload && n.onload(), 0); return n; } return orig.call(this, n); };
}

const errors = [], log = {};
// jsdom cannot do location.reload() (used by sign-out), so its "navigation to another Document" notice is ignored
const vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!/scrollTo|navigation to another Document/.test(e.message)) errors.push(e.message); }); vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
const html = read('index.html')
  .replace('<script src="vendor/capacitor.js"></script>', '<script>' + read('vendor/capacitor.js') + '</script>')
  .replace('<script src="js/config.js"></script>', `<script>window.RIDERS_STOP_CONFIG={googleMapsApiKey:'',phoneCountryCode:'+91',firebase:{apiKey:'k',projectId:'p',authDomain:'p.firebaseapp.com',appId:'a'}}</script>`)
  .replace('<script src="js/backend.js"></script>', '<script>' + read('js/backend.js') + '</script>')
  .replace('<script src="js/picks.js"></script>', '<script>' + read('js/picks.js') + '</script>').replace('<script src="js/guide.js"></script>', '<script>' + read('js/guide.js') + '</script>').replace('<script src="js/app.js"></script>', '<script>' + read('js/app.js') + '</script>')
  .replace('<script src="js/native.js"></script>', '<script>' + read('js/native.js') + '</script>')
  .replace('<script src="js/maps.js"></script>', '<script>' + read('js/maps.js') + '</script>');
const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole:vc, url:'http://localhost:8080/', beforeParse(w){ w.scrollTo=()=>{}; mockFirebase(w, log); } });
const w = dom.window, d = w.document;
const gate = () => d.getElementById('login-gate').style.display !== 'none';
const shown = id => d.getElementById(id).style.display === 'block';

(async () => {
  await tick(100);
  console.log('loaded vendor scripts:', log.scripts, '| init projectId:', log.init && log.init.projectId, '| gate visible:', gate(), '| otp maxLength:', d.getElementById('login-otp').maxLength);
  d.getElementById('login-phone').value = '9876543210'; await w.sendOtp();
  console.log('no name ->', shown('name-error') ? d.getElementById('name-error').textContent : 'no error', '| SMS sent:', !!log.sentTo);
  d.getElementById('login-name').value = 'Priya'; await w.sendOtp();
  console.log('no gender ->', d.getElementById('gender-error').style.display === 'block' ? d.getElementById('gender-error').textContent : 'no error');
  w.pickGender('woman'); await w.sendOtp(); await tick();
  console.log('send -> to', log.sentTo, '| recaptcha box:', log.recaptcha, '| OTP step:', d.getElementById('login-step-2').classList.contains('show'), '| hint:', d.getElementById('otp-hint').textContent);
  d.getElementById('login-otp').value = '1234'; await w.verifyLogin();
  console.log('4 digits ->', d.getElementById('otp-error').textContent);
  d.getElementById('login-otp').value = '111111'; await w.verifyLogin();
  console.log('wrong code ->', d.getElementById('otp-error').textContent, '| still gated:', gate());
  d.getElementById('login-otp').value = '123456'; await w.verifyLogin(); await tick();
  console.log('setup step shown:', !d.getElementById('login-step-3').hidden, '| still gated:', gate(), '| gender field hidden (already chosen):', d.getElementById('setup-gender-field').hidden);
  w.finishSetup(false); console.log('continue with no contacts ->', d.getElementById('setup-error').textContent);
  const row = d.querySelector('#setup-contacts .contact-row'); row.querySelector('.c-name').value='Amma'; row.querySelector('.c-phone').value='98765'; w.finishSetup(false);
  console.log('short phone ->', d.getElementById('setup-error').textContent);
  row.querySelector('.c-phone').value='9876500001'; w.finishSetup(false); await tick();
  console.log('right code -> gate hidden:', !gate(), '| greeting:', d.getElementById('rider-greeting-text').textContent, '| profile name:', log.profile && log.profile.displayName);
  const profile = log.sets.find(s => s.p === 'users/U1');
  console.log('profile saved:', profile && JSON.stringify(profile.d), 'merge:', profile && profile.o.merge);
  console.log('watching:', [...new Set(log.watched)].join(', '));
  console.log('live labels:', d.querySelectorAll('.rc-more summary').length, 'with live:', [...d.querySelectorAll('.rc-more summary')].filter(e => /live/.test(e.textContent)).length, '| seed reviews gone:', d.querySelectorAll('.review-item').length === 0, '| seed tags gone:', d.querySelectorAll('.tag.applied').length === 0);
  // post a route review from the rate screen, and a road tag during the ride
  w.eval("selectedRoute='marigold'; showStep(WIZARD_STEPS.indexOf('rate'))");
  const star = d.querySelector('.mini-stars[data-kind="route"][data-id="marigold"] span[data-v="4"]'); w.setMiniStar(star, 4);
  d.getElementById('review-text-route-marigold').value = 'Bright all the way'; w.submitReview('route','marigold'); await tick();
  console.log('review ->', JSON.stringify(log.adds.find(a => a.p === 'routes/marigold/reviews')));
  w.eval("addRoadTag('CCTV visible')"); await tick();
  console.log('tag ->', JSON.stringify(log.sets.find(s => s.p === 'routes/marigold')));
  w.eval('ratingValue = 5'); d.getElementById('rate-text').value = 'Great'; w.submitRating(); await tick();
  const ride = log.adds.find(a => a.p === 'rides');
  console.log('ride ->', ride && JSON.stringify(ride.d));
  await w.logout().catch(()=>{});
  console.log('logout -> signed out:', !!log.signedOut);
  console.log('errors:', errors.length ? errors : 'none');
  process.exit(0);
})();
