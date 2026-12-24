// LEGACY (kept for the record, not in "npm test"): written when the app was one script file, so it
// loads only js/app.js and stops at the first missing function. test2 and test4 cover the same flow now.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
const html = fs.readFileSync(path.join(root,'index.html'),'utf8')
  .replace('<script src="js/app.js"></script>', '<script>' + fs.readFileSync(path.join(root,'js/app.js'),'utf8') + '</script>');
const dom = new JSDOM(html, { runScripts:'dangerously', virtualConsole: vc, url:'https://localhost/' });
const w = dom.window, d = w.document;
w.scrollTo = () => {};
const vis = id => d.getElementById(id).style.display !== 'none';
console.log('errors on load:', errors.length ? errors : 'none');
console.log('route cards:', d.querySelectorAll('.route-card').length, '| vehicles:', d.querySelectorAll('.vehicle-card').length, '| driver cards:', d.querySelectorAll('.dc-card').length);
console.log('plan visible:', vis('plan'), '| vehicle visible:', vis('vehicle'));
d.getElementById('from').dispatchEvent(new w.Event('focus'));
console.log('from suggestions shown:', d.getElementById('from-suggest').classList.contains('show'));
d.getElementById('login-name').value='Test'; d.getElementById('login-phone').value='9876543210';
w.sendOtp(); d.getElementById('login-otp').value='1234'; w.verifyLogin();
console.log('login gate hidden:', d.getElementById('login-gate').style.display === 'none');
w.goNext(); w.goNext(); w.goNext();
console.log('step 4 (drivers) visible:', vis('drivers'));
w.chooseDriver(1); console.log('continue enabled after choosing:', !d.getElementById('next-drivers').disabled);
console.log('errors total:', errors.length ? errors : 'none');
process.exit(0);
