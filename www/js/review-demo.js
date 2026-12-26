// Rider's Stop: DEMO review console (www/_review-demo.html). Not part of the deployed website.
// Uses the same rules (js/fairness.js) and demo data (js/fairness-demo.js) as the app.
// DEMO: anyone with this page is "demo admin"; a real console needs real admin sign-in and a server.
(function(){
  'use strict';
  const F = window.RSFairness, D = window.RSFairnessDemo;
  const ADMIN = { role: 'admin', id: 'demo-admin' };
  const cfg = D.cfg;
  let store = D.load(Date.now());
  let tab = 'admin', driverId = 'manoj';
  const msgs = {};

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const name = id => (D.DRIVERS.find(d => d.id === id) || { name: id }).name;
  const day = t => new Date(t).toLocaleDateString();
  const when = t => new Date(t).toLocaleString();
  const now = () => Date.now();
  const STATUS = { pending: 'Pending', 'under-review': 'Under review', verified: 'Verified', unsubstantiated: 'Unsubstantiated', rejected: 'Rejected', escalated: 'Escalated' };
  const ERRORS = {
    'reason-required': 'Write a reason first.', 'note-required': 'Write a review note first.',
    'not-eligible-for-suspension': 'Not allowed: suspension needs enough ratings with an average below 3.0, or verified complaints (3, or 1 serious).',
    'not-in-discount-band': 'Not allowed: the driver needs 10+ valid ratings averaging 3.0–3.49.',
    'no-confirmed-misuse': 'Not allowed: a restriction needs at least one of this passenger’s complaints decided as rejected after review.',
    'already-appealed': 'Already appealed.', 'already-decided': 'Already decided.', 'not-allowed': 'Not allowed.',
  };

  function persist(key, res){
    msgs[key] = res && res.ok ? { ok: true, text: 'Saved ✓' } : { ok: false, text: ERRORS[res && res.error] || ('Not saved: ' + (res && res.error)) };
    if (res && res.ok) D.save();
    render();
  }
  const msgHtml = key => msgs[key] ? `<span class="rv-msg" style="color:var(--${msgs[key].ok ? 'good' : 'warn'})">${esc(msgs[key].text)}</span>` : '';
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };

  // ------------------------------------------------------------------ admin
  function adminHtml(){
    const t = now();
    const drivers = D.DRIVERS.map(d => ({ d, s: F.driverSummary(store, d.id, t, cfg),
      rides: store.rides.filter(r => r.driverId === d.id && (r.status === 'completed' || r.status === 'ended-early')).length,
      complaints: store.complaints.filter(c => c.driverId === d.id) }));
    const flagged = store.ratings.filter(r => r.moderation === 'flagged' || r.moderation === 'escalated');
    const complaints = store.complaints.slice().sort((a, b) => b.createdAt - a.createdAt);
    const appeals = store.appeals.slice().sort((a, b) => b.createdAt - a.createdAt);
    const passengers = Array.from(new Set(store.complaints.map(c => c.passengerId)));

    return `
    <section class="rv-sec"><h2>Drivers</h2>
      <p class="rv-muted">Averages use the newest ${cfg.window.maxRatings} valid ratings from the last ${cfg.window.maxAgeDays} days. Nothing applies below ${cfg.minValidRatings} valid ratings, and nothing is automatic: every warning, discount and suspension below is an admin decision with a reason.</p>
      ${drivers.map(({ d, s, rides, complaints: cs }) => `
      <div class="rv-card">
        <div class="rv-row"><b>${esc(d.name)}</b>
          <span>★ ${s.display == null ? '–' : s.display} (${s.average == null ? '–' : s.average.toFixed(2)})</span>
          <span>${s.validCount} valid / ${s.totalCount} ratings</span><span>${rides} rides</span>
          ${s.flaggedCount ? `<span class="rv-flag">${s.flaggedCount} flagged</span>` : ''}
          <span>${esc(s.statusLabel)}</span>
          ${s.discountVerified ? '<span class="rv-ok">Discount verified (platform-funded)</span>' : ''}
          ${s.suspended ? '<span class="rv-flag">Temporarily suspended</span>' : ''}
          ${s.warning ? '<span class="rv-flag">Warning</span>' : ''}
          <span class="rv-muted">Complaints: ${cs.length} (${cs.filter(c => c.status === 'verified').length} verified)</span>
        </div>
        <div class="rv-act">
          <input id="dr-${d.id}" placeholder="Reason (required, shown to the driver)">
          <button class="rv-btn warn" onclick="rv.driver('${d.id}','warning')">Warn</button>
          <button class="rv-btn" onclick="rv.driver('${d.id}','warning-cleared')">Clear warning</button>
          <button class="rv-btn good" onclick="rv.driver('${d.id}','discount-verified')">Verify discount</button>
          <button class="rv-btn" onclick="rv.driver('${d.id}','discount-revoked')">Stop discount</button>
          <button class="rv-btn warn" onclick="rv.driver('${d.id}','suspension')">Suspend (temporary)</button>
          <button class="rv-btn good" onclick="rv.driver('${d.id}','reinstatement')">Reinstate</button>
          ${msgHtml('dr-' + d.id)}
        </div>
        <p class="rv-muted">Permanent removal isn’t offered here: it needs a full review outside this demo.</p>
      </div>`).join('')}
    </section>

    <section class="rv-sec"><h2>Flagged ratings (${flagged.length})</h2>
      <p class="rv-muted">Flagged ratings are kept but don’t count towards any consequence until reviewed. A rating is never rejected just for being low.</p>
      ${flagged.length ? flagged.map(r => `
      <div class="rv-card">
        <div class="rv-row"><b>★ ${r.stars}</b> for ${esc(name(r.driverId))}<span class="rv-muted">passenger ${esc(r.passengerId)} · ${day(r.createdAt)} · ${esc(r.moderation)}</span>${r.demo ? '<span class="rv-muted">demo data</span>' : ''}</div>
        ${r.comment ? `<div>“${esc(r.comment)}”</div>` : ''}
        <div>${(r.flags || []).map(f => `<span class="rv-flag">${esc(F.FLAG_LABELS[f] || f)}</span>`).join('')}</div>
        <div class="rv-act"><input id="rt-${r.id}" placeholder="Review note">
          <button class="rv-btn good" onclick="rv.rating('${r.id}','approve')">Approve (counts)</button>
          <button class="rv-btn warn" onclick="rv.rating('${r.id}','reject')">Reject (doesn’t count)</button>
          <button class="rv-btn" onclick="rv.rating('${r.id}','escalate')">Escalate</button>${msgHtml('rt-' + r.id)}</div>
      </div>`).join('') : '<p class="rv-muted">None.</p>'}
    </section>

    <section class="rv-sec"><h2>Complaints (${complaints.length})</h2>
      <p class="rv-muted">Signals only ask for a closer check. A complaint is never rejected because of how many the passenger has sent. Rejecting or marking unsubstantiated needs a note, and the passenger can appeal.</p>
      ${complaints.map(c => { const h = F.passengerHistory(store, c.passengerId, now(), cfg); return `
      <div class="rv-card">
        <div class="rv-row"><b>${esc(F.CATEGORY_LABELS[c.category] || c.category)}</b> about ${esc(name(c.driverId))}
          <span>${esc(STATUS[c.status] || c.status)}</span><span class="rv-muted">${day(c.createdAt)} · ride ${esc(c.rideId)} · passenger ${esc(c.passengerId)} (${esc(h.trustLabel)})</span>${c.demo ? '<span class="rv-muted">demo data</span>' : ''}</div>
        ${c.description ? `<div>“${esc(c.description)}”</div>` : ''}
        ${c.evidence ? `<div class="rv-muted">Evidence: ${esc(c.evidence.name)} (${Math.round(c.evidence.size / 1024)} KB, kept on the rider’s phone in this demo)</div>` : ''}
        <div>${(c.signals || []).map(s => `<span class="rv-flag">${esc(F.SIGNAL_LABELS[s] || s)}</span>`).join('')}</div>
        ${c.decisions.map(x => `<div class="rv-muted">${when(x.at)} · ${esc(STATUS[x.status] || x.status)}${x.note ? ': ' + esc(x.note) : ''}</div>`).join('')}
        <div class="rv-act"><input id="cp-${c.id}" placeholder="Review note">
          ${['under-review', 'verified', 'unsubstantiated', 'rejected', 'escalated'].map(st => `<button class="rv-btn" onclick="rv.complaint('${c.id}','${st}')">${esc(STATUS[st])}</button>`).join('')}
          ${msgHtml('cp-' + c.id)}</div>
      </div>`; }).join('')}
    </section>

    <section class="rv-sec"><h2>Appeals and disputes (${appeals.filter(a => a.status === 'pending').length} pending)</h2>
      ${appeals.length ? appeals.map(a => `
      <div class="rv-card">
        <div class="rv-row"><b>${esc(a.kind)}</b><span>by ${esc(a.by.role)} ${esc(a.by.role === 'driver' ? name(a.by.id) : a.by.id)}</span><span>${esc(a.status)}</span><span class="rv-muted">${day(a.createdAt)} · about ${esc(a.targetId)}</span></div>
        <div>“${esc(a.reason)}”</div>
        ${a.decision ? `<div class="rv-muted">Decision: ${esc(a.decision.note)}</div>` : `
        <div class="rv-act"><input id="ap-${a.id}" placeholder="Decision note (required)">
          <button class="rv-btn good" onclick="rv.appeal('${a.id}','accepted')">Accept</button>
          <button class="rv-btn warn" onclick="rv.appeal('${a.id}','declined')">Decline</button>${msgHtml('ap-' + a.id)}</div>`}
      </div>`).join('') : '<p class="rv-muted">None yet. Drivers dispute ratings in the Driver view; riders appeal in the app (Account → My complaints).</p>'}
    </section>

    <section class="rv-sec"><h2>Passengers with complaints</h2>
      <p class="rv-muted">Kept separate from driver ratings. Complaint counts never lower a passenger’s standing by themselves; restrictions need a confirmed review.</p>
      <table class="rv"><tr><th>Passenger</th><th>Total</th><th>Verified</th><th>Unsubst.</th><th>Rejected</th><th>Open</th><th>Last ${cfg.complaints.recentDays} days</th><th>Types</th><th>Review level</th></tr>
      ${passengers.map(p => { const h = F.passengerHistory(store, p, now(), cfg); return `
        <tr><td>${esc(p)}</td><td>${h.total}</td><td>${h.verified}</td><td>${h.unsubstantiated}</td><td>${h.rejected}</td><td>${h.open}</td><td>${h.recent}</td>
          <td>${esc(Object.keys(h.byCategory).map(k => (F.CATEGORY_LABELS[k] || k) + ' ×' + h.byCategory[k]).join(', '))}</td><td>${esc(h.trustLabel)}</td></tr>
        <tr><td colspan="9"><div class="rv-act"><input id="ps-${p}" placeholder="Reason (required)">
          <button class="rv-btn warn" onclick="rv.passenger('${p}','warning')">Warn</button>
          <button class="rv-btn" onclick="rv.passenger('${p}','warning-cleared')">Clear warning</button>
          <button class="rv-btn warn" onclick="rv.passenger('${p}','restriction')">Restrict</button>
          <button class="rv-btn good" onclick="rv.passenger('${p}','restriction-lifted')">Lift restriction</button>${msgHtml('ps-' + p)}</div></td></tr>`; }).join('')}
      </table>
    </section>

    <section class="rv-sec"><h2>Audit trail (newest first)</h2>
      <div class="rv-card rv-audit">${store.audit.slice().sort((a, b) => b.at - a.at).slice(0, 150).map(e =>
        `${esc(when(e.at))} · ${esc(e.actor.role)}:${esc(e.actor.id)} · ${esc(e.action)} · ${esc(e.subject)}${e.details && (e.details.reason || e.details.note) ? ' · ' + esc(e.details.reason || e.details.note) : ''}`).join('<br>')}</div>
    </section>`;
  }

  // ------------------------------------------------------------------ driver
  function driverHtml(){
    const v = F.driverView(store, driverId, now(), cfg), s = v.summary;
    const me = { role: 'driver', id: driverId };
    return `
    <section class="rv-sec">
      <div class="rv-row"><label>Driver: <select class="rv-sel" onchange="rv.pickDriver(this.value)">${D.DRIVERS.map(d => `<option value="${d.id}"${d.id === driverId ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label></div>
      <p class="rv-muted">This is what a driver would see. Feedback never shows who wrote it, complaints show only their type and status, and there is no way here to rate, contact or report a passenger.</p>
    </section>
    <section class="rv-sec"><h2>${esc(name(driverId))}: your rating</h2>
      <div class="rv-card">
        <div class="rv-row"><b style="font-size:20px">★ ${s.display == null ? '–' : s.display}</b><span>${s.validCount} valid ratings (newest ${cfg.window.maxRatings}, last ${cfg.window.maxAgeDays} days)</span></div>
        <p>${esc(s.statusLabel)}.${s.enoughRatings ? '' : ' Nothing happens until you have ' + cfg.minValidRatings + ' valid ratings.'}</p>
        ${s.discountVerified ? `<p>Riders currently get a discount on your rides because of your recent ratings. <b>Riders Stop pays it: you still get your full fare.</b></p>` : ''}
        ${v.actions.filter(a => !a.revoked).map(a => {
          const ap = v.appeals.find(x => x.kind === 'driver-action' && x.targetId === a.id);
          return `<div class="rv-card"><div class="rv-row"><b>${esc(a.type)}</b><span class="rv-muted">${day(a.at)}</span></div><div>Reason: ${esc(a.reason)}</div>
            ${['warning', 'suspension'].includes(a.type) ? (ap ? `<div class="rv-muted">Your appeal: ${esc(ap.status)}${ap.decision ? ' · ' + esc(ap.decision.note) : ''}</div>`
              : `<div class="rv-act"><input id="da-${a.id}" placeholder="Why is this decision wrong?"><button class="rv-btn" onclick="rv.appealAction('${a.id}')">Appeal</button>${msgHtml('da-' + a.id)}</div>`) : ''}</div>`;
        }).join('')}
      </div>
    </section>
    <section class="rv-sec"><h2>Recent feedback</h2>
      ${v.feedback.map(f => {
        const ap = store.appeals.find(x => x.kind === 'rating' && x.targetId === f.ratingId);
        return `<div class="rv-card"><div class="rv-row"><b>★ ${f.stars}</b><span class="rv-muted">${esc(f.date)} · ${esc(f.status === 'flagged' ? 'being checked, not counted yet' : f.status)}</span></div>
        ${f.comment ? `<div>“${esc(f.comment)}”</div>` : ''}
        ${ap ? `<div class="rv-muted">Your dispute: ${esc(ap.status)}${ap.decision ? ' · ' + esc(ap.decision.note) : ''}</div>`
          : `<div class="rv-act"><input id="ds-${f.ratingId}" placeholder="Why is this rating unfair?"><button class="rv-btn" onclick="rv.dispute('${f.ratingId}')">Dispute</button>${msgHtml('ds-' + f.ratingId)}</div>`}</div>`;
      }).join('') || '<p class="rv-muted">No feedback yet.</p>'}
    </section>
    <section class="rv-sec"><h2>Complaints about your rides</h2>
      ${v.complaints.length ? `<table class="rv"><tr><th>Date</th><th>Type</th><th>Status</th></tr>${v.complaints.map(c => `<tr><td>${esc(c.date)}</td><td>${esc(F.CATEGORY_LABELS[c.category] || c.category)}</td><td>${esc(STATUS[c.status] || c.status)}</td></tr>`).join('')}</table>` : '<p class="rv-muted">None.</p>'}
    </section>`;
  }

  // ------------------------------------------------------------------ actions
  window.rv = {
    driver: (id, type) => persist('dr-' + id, F.driverAction(store, id, type, val('dr-' + id), ADMIN, now(), cfg)),
    rating: (id, d) => persist('rt-' + id, F.reviewRating(store, id, d, val('rt-' + id), ADMIN, now())),
    complaint: (id, st) => persist('cp-' + id, F.reviewComplaint(store, id, st, val('cp-' + id), ADMIN, now())),
    appeal: (id, outcome) => persist('ap-' + id, F.reviewAppeal(store, id, outcome, val('ap-' + id), ADMIN, now())),
    passenger: (id, type) => persist('ps-' + id, F.passengerAction(store, id, type, val('ps-' + id), ADMIN, now())),
    dispute: id => persist('ds-' + id, F.appeal(store, { kind: 'rating', targetId: id, by: { role: 'driver', id: driverId }, reason: val('ds-' + id) }, now())),
    appealAction: id => persist('da-' + id, F.appeal(store, { kind: 'driver-action', targetId: id, by: { role: 'driver', id: driverId }, reason: val('da-' + id) }, now())),
    pickDriver: id => { driverId = id; render(); },
  };
  window.showTab = t => {
    tab = t;
    document.getElementById('tab-admin').setAttribute('aria-selected', String(t === 'admin'));
    document.getElementById('tab-driver').setAttribute('aria-selected', String(t === 'driver'));
    render();
  };
  window.reloadData = () => { store = D.reload(); render(); };
  window.resetData = () => { if (window.confirm('Replace all demo data with a fresh copy?')){ store = D.reset(Date.now()); render(); } };

  function render(){
    document.getElementById('rv-admin').hidden = tab !== 'admin';
    document.getElementById('rv-driver').hidden = tab !== 'driver';
    if (tab === 'admin') document.getElementById('rv-admin').innerHTML = adminHtml();
    else document.getElementById('rv-driver').innerHTML = driverHtml();
  }
  render();
})();
