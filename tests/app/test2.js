const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
function load(native){
  const errors = [];
  const vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!/scrollTo/.test(e.message)) errors.push(e.message); });
  const handlers = {}; const calls = [];
  let html = read('index.html');
  // the real vendor script would replace a fake bridge, so in "native" mode inject a fake instead
  html = html.replace('<script src="vendor/capacitor.js"></script>', native ? '<script>window.__fake=1</script>' : '<script>' + read('vendor/capacitor.js') + '</script>')
             .replace('<script src="js/picks.js"></script>', '<script>' + read('js/picks.js') + '</script>').replace('<script src="js/guide.js"></script>', '<script>' + read('js/guide.js') + '</script>').replace('<script src="js/app.js"></script>', '<script>' + read('js/app.js') + '</script>')
             .replace('<script src="js/native.js"></script>', '<script>' + read('js/native.js') + '</script>');
  const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole:vc, url:'https://localhost/',
    beforeParse(w){
      w.scrollTo = () => {};
      if (native) w.Capacitor = { isNativePlatform:()=>true, registerPlugin:(n)=>({ addListener:(e,cb)=>{ handlers[n+':'+e]=cb; }, minimizeApp:()=>calls.push('minimize') }) };
    }});
  return { w:dom.window, d:dom.window.document, errors, handlers, calls };
}
// browser mode
let t = load(false);
console.log('[browser] errors:', t.errors.length ? t.errors : 'none', '| native class:', t.d.documentElement.classList.contains('native-app'), '| platform:', t.w.Capacitor.getPlatform());
console.log('[browser] css links:', [...t.d.querySelectorAll('link[rel=stylesheet]')].map(l=>l.getAttribute('href')).join(', '));
// native mode
t = load(true);
const back = t.handlers['App:backButton'];
const step = () => t.w.eval('currentStep');
const gateShown = () => t.d.getElementById('login-gate').style.display !== 'none';
console.log('[native] errors:', t.errors.length ? t.errors : 'none', '| native class:', t.d.documentElement.classList.contains('native-app'), '| back listener:', typeof back);
t.d.getElementById('login-name').value='A'; t.d.getElementById('login-phone').value='9876543210'; t.w.pickGender('none'); t.w.sendOtp();
back(); console.log('back on OTP step -> OTP hidden:', !t.d.getElementById('login-step-2').classList.contains('show'), '| still on login:', gateShown());
back(); console.log('back on login -> minimize calls:', t.calls.length);
t.w.sendOtp(); t.d.getElementById('login-otp').value='1234'; t.w.verifyLogin(); t.w.finishSetup(true);
t.w.goNext(); t.w.goNext(); console.log('at step', step());
back(); console.log('back -> step', step());
t.d.getElementById('from-suggest').classList.add('show'); back();
console.log('back with suggestions open -> closed:', !t.d.getElementById('from-suggest').classList.contains('show'), '| step still', step());
back(); console.log('back -> step', step()); back(); console.log('back at step 0 -> minimize calls:', t.calls.length);
let nav = null; t.w.eval('location.href'); 
console.log('[native] errors at end:', t.errors.length ? t.errors : 'none');
process.exit(0);
