// First-time guide: short tips that point at each part of a screen the first time it opens.
// Seen screens are remembered on the phone (localStorage), so tips never repeat unless the
// rider taps "Show tips again" in the account drawer. Back closes the tips.

(function(){
  const KEY = 'ridersStopGuide';

  // One list per screen. sel = what to point at (the first visible match is used).
  const TIPS = {
    plan: [
      { sel:'.state-picker', title:'Your state', text:'Choose your state first. Search then only looks there, so a place name that exists in many cities finds the right one.' },
      { sel:'.trip-box', title:'Set your trip', text:'Type pickup and drop, or tap the map to place them.' },
      { sel:'#time-chip', title:'When are you riding?', text:'Ride now, or schedule today or tomorrow at any time. After 8 PM, safer roads rank first.' },
      { sel:'#return-switch', title:'Return trip', text:'Coming back later? Add the time, and Smart pick plans for the ride back too, judged on when you return.' },
      { sel:'#account-btn', title:'Your account', text:'Your emergency contacts, gender, theme, these tips and log out are here.' },
      { sel:'#plan .wnav-next', title:'Next: choose a ride', text:'You can always go back and change things.' },
    ],
    vehicle: [
      { sel:'.vehicle-card:has(.smart)', title:'Smart pick', text:'Suggested from the time, trip length and fare. The ✦ line says why. Pick any ride you like.' },
      { sel:'.women-chip', title:'Women drivers', text:'Show only women drivers. They drive Bike, E-rickshaw, Auto and Cab Mini; other rides are greyed out. The wait can be a few minutes longer.' },
    ],
    compare: [
      { sel:'.route-card:has(.smart)', title:'Routes ranked by riders', text:'Lighting, crowds, rider tags and reviews are weighed against time. With few reports, it says so.' },
      { sel:'.route-card .card-tags', title:'What riders reported', text:'Tags riders added, with how many said so. Red ones are warnings.' },
      { sel:'.route-card .rc-more', title:'Rider reviews', text:'Read what riders said about this road. You can add your own tags during the ride.' },
      { sel:'.route-card .rc-fare', title:'Locked fare', text:'The fare is fixed to the route you choose.' },
    ],
    drivers: [
      { sel:'.timer-pill', title:'45-second offer', text:'Choose before the timer ends, or the smart pick is assigned for you.' },
      { sel:'.dc-card:has(.smart), .driver:has(.smart), .dc-card', title:'Smart pick driver', text:'Ranked on rating, rides, verification and recent reviews. Open Reviews to read them.' },
      { sel:'.not-suggested', title:'Not suggested', text:'Drivers with recent complaints or no verification are kept aside here.' },
    ],
    arriving: [
      { sel:'#arrive-status', title:'Your captain is on the way', text:'Watch the countdown here and the car on the map.' },
      { sel:'#arrive-plate', title:'Check the plate', text:'Match this number plate before you get in.' },
      { sel:'#ride-otp', title:'Your ride OTP', text:'Share it only after the plate matches.' },
      { sel:'#cancel-ride-arriving', title:'Cancel if you need to', text:'Free until the captain reaches you. After that ₹20, unless the captain caused the problem.' },
    ],
    pickup: [
      { sel:'.verify-checks', title:'Check before you get in', text:'Face, OTP and number plate must all match.' },
      { sel:'#sim-btn', title:'Try it', text:'In this demo, tap here to run the checks.' },
    ],
    ride: [
      { sel:'#safety-fab', title:'Safety toolkit', text:'Always one tap away during the ride: silent SOS, check-in alerts and companion match. A demo: no alert is sent. In an emergency call 112.' },
      { sel:'.stepper-wrap', title:'Checkpoints', text:'Tap a checkpoint to see it on the map; the car moves there. Check-in alerts are a demo: no alert is sent to your contacts.' },
      { sel:'#cp-explain', title:'What the amounts mean', text:'Each amount is what you pay if the ride ends there. If the captain stops or the vehicle breaks down, you pay only up to the last checkpoint reached.' },
      { sel:'#road-tags', title:'How’s this road?', text:'Tag what you see as you ride. It helps the next rider pick a route.' },
      { sel:'#end-early-btn', title:'The ride ends by itself', text:'When you reach your drop, the ride completes on its own. Ride ended early? Tap here: if it was your choice you pay the full fare; if the captain stopped or the vehicle broke down, only up to the last checkpoint.' },
    ],
    safety: [
      { sel:'#sos-btn', title:'Silent SOS', text:'Demo – no alert is sent and no location is shared. In an emergency call 112.' },
      { sel:'#checkin-toggle', title:'Check-in alerts', text:'Demo – no alert is sent to your contacts at checkpoints. Change them from your account.' },
      { sel:'#companion-toggle', title:'Companion match', text:'Demo – shows sample riders going your way. Nobody real is matched.' },
    ],
    rate: [
      { sel:'#star-input', title:'Rate the ride', text:'Your rating helps rank drivers for the next rider.' },
      { sel:'#route-review', title:'Review the route', text:'Tell riders how the road felt. It shows on the route card.' },
    ],
  };

  let seen = {};
  try{ seen = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; }catch(e){ seen = {}; }
  function save(){ try{ localStorage.setItem(KEY, JSON.stringify(seen)); }catch(e){} }

  let active = null;   // { step, list, i, els:{catcher, ring, bubble} }

  function find(sel){
    let nodes = [];
    try{ nodes = Array.from(document.querySelectorAll(sel)); }catch(e){ return null; }   // :has() on old WebViews
    return nodes.find(n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) || null;
  }

  function blocked(){
    const gate = document.getElementById('login-gate');
    if (gate && getComputedStyle(gate).display !== 'none') return true;
    if (typeof accountOpen === 'function' && accountOpen()) return true;
    return false;
  }

  function currentStepName(){
    return (typeof WIZARD_STEPS !== 'undefined' && typeof currentStep !== 'undefined') ? WIZARD_STEPS[currentStep] : 'plan';
  }

  function start(step){
    if (active || seen[step] || !TIPS[step] || blocked()) return;
    const list = TIPS[step].filter(t => find(t.sel));
    if (!list.length) return;
    active = { step, list, i:0, els:build() };
    show();
  }

  function build(){
    const catcher = document.createElement('div');
    catcher.className = 'guide-catch';
    catcher.addEventListener('click', next);
    const ring = document.createElement('div');
    ring.className = 'guide-ring';
    const bubble = document.createElement('div');
    bubble.className = 'guide-bubble';
    bubble.setAttribute('role', 'dialog');
    bubble.setAttribute('aria-live', 'polite');
    document.body.append(catcher, ring, bubble);
    return { catcher, ring, bubble };
  }

  function show(){
    const tip = active.list[active.i];
    const el = find(tip.sel);
    if (!el){ next(); return; }
    el.scrollIntoView({ block:'nearest', behavior:'smooth' });
    const last = active.i === active.list.length - 1;
    const b = active.els.bubble;
    b.innerHTML = `
      <h4><svg class="icon" viewBox="0 0 24 24"><use href="#i-spark"/></svg>${tip.title}</h4>
      <p>${tip.text}</p>
      <div class="guide-foot">
        <span class="guide-count">${active.i + 1} / ${active.list.length}</span>
        ${last ? '' : '<button type="button" class="guide-skip">Skip tips</button>'}
        <button type="button" class="guide-next">${last ? 'Got it' : 'Next'}</button>
      </div>`;
    const skip = b.querySelector('.guide-skip');
    if (skip) skip.onclick = skipAll;
    b.querySelector('.guide-next').onclick = next;
    setTimeout(place, 320);   // after the smooth scroll
    place();
  }

  function place(){
    if (!active) return;
    const el = find(active.list[active.i].sel);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 6;
    const ring = active.els.ring, b = active.els.bubble;
    ring.style.top = (r.top - pad) + 'px';
    ring.style.left = (r.left - pad) + 'px';
    ring.style.width = (r.width + pad * 2) + 'px';
    ring.style.height = (r.height + pad * 2) + 'px';

    const vh = window.innerHeight;
    const bh = b.offsetHeight || 130;
    b.style.top = b.style.bottom = '';
    if (r.top - bh - 18 > 8 && (r.top + r.height / 2 > vh * 0.45 || r.bottom + bh + 18 > vh)){
      b.style.top = Math.max(8, r.top - pad - bh - 12) + 'px';          // above the target
    } else {
      b.style.top = Math.min(vh - bh - 8, r.bottom + pad + 12) + 'px';  // below it
    }
  }

  function finish(){
    if (!active) return;
    seen[active.step] = true;
    save();
    const els = active.els;
    active = null;
    els.catcher.remove(); els.ring.remove(); els.bubble.remove();
  }

  function next(){
    if (!active) return;
    if (active.i < active.list.length - 1){ active.i++; show(); }
    else finish();
  }

  function skipAll(){
    Object.keys(TIPS).forEach(k => { seen[k] = true; });
    finish();
  }

  // ---- hooks ----
  document.addEventListener('stepchange', e => {
    finish();                      // a step change ends tips for the old screen
    setTimeout(() => start(e.detail), 450);
  });
  window.addEventListener('resize', place);

  // the safety toolkit's own tips, the first time it's opened
  document.addEventListener('safetyopen', () => { finish(); setTimeout(() => start('safety'), 350); });

  // globals used by app.js, native.js and the drawer button
  window.guideMaybeStart = () => start(currentStepName());
  window.guideActive = () => !!active;
  window.guideClose = finish;
  window.guideRestart = () => {
    finish();
    seen = {}; save();
    setTimeout(() => start(currentStepName()), 300);
  };
})();
