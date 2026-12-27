// The web page a share link opens: https://…/route#<id>
// Shows the shared route on a map before anyone uses it. The id is after "#", so it is never
// sent to the website's server; the route comes from the Rider's Stop Worker.
(function(){
  const RS = window.RSRoutes;
  const cfg = window.RIDERS_STOP_CONFIG || {};
  const M = Object.assign({ styleLight: 'https://tiles.openfreemap.org/styles/liberty', styleDark: 'https://tiles.openfreemap.org/styles/dark' }, cfg.map || {});
  const API = String(M.searchProxyUrl || '').replace(/\/+$/, '');
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const card = $('rp-card');
  const id = (/^#([A-Za-z0-9_-]{22})$/.exec(location.hash) || [])[1];
  const fail = msg => { card.innerHTML = `<p class="rm-warn-box">${esc(msg)}</p><p><a href="./">Open Rider’s Stop</a></p>`; $('rp-map').hidden = true; };

  async function drawMap(path){
    try{
      const lib = window.maplibregl || await import(new URL('vendor/maplibre/maplibre-gl.mjs', document.baseURI).href);
      const dark = window.themeIsDark ? window.themeIsDark() : false;
      const ll = p => [p.lng, p.lat];
      const map = new lib.Map({ container: 'rp-map', style: dark ? M.styleDark : M.styleLight, center: ll(path[0]), zoom: 13,
        attributionControl: false, dragRotate: false, touchPitch: false });
      map.addControl(new lib.AttributionControl({ compact: true }), 'bottom-left');
      map.on('load', () => {
        map.addSource('r', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: path.map(ll) } } });
        map.addLayer({ id: 'r-casing', type: 'line', source: 'r', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#FFFFFF', 'line-width': 9 } });
        map.addLayer({ id: 'r-line', type: 'line', source: 'r', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#059669', 'line-width': 5 } });
        [[path[0], '#65A30D'], [path[path.length - 1], '#4338CA']].forEach(([p, color]) => new lib.Marker({ color }).setLngLat(ll(p)).addTo(map));
        const b = new lib.LngLatBounds(ll(path[0]), ll(path[0]));
        path.forEach(p => b.extend(ll(p)));
        map.fitBounds(b, { padding: 40, maxZoom: 16, duration: 0 });
      });
    }catch(e){
      $('rp-map').innerHTML = '<p class="rm-small" style="padding:16px">The map couldn’t load here, but the route details are below.</p>';
    }
  }

  async function report(){
    const reason = $('rp-reason').value, out = $('rp-report-out');
    if (!reason){ out.textContent = 'Choose what’s wrong first.'; return; }
    try{
      const res = await fetch(API + '/v1/routes/' + id + '/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) });
      out.textContent = res.ok ? 'Thanks. The person who shared it will see that a problem was reported.' : res.status === 410 ? 'This link has been removed or has expired.' : res.status === 429 ? 'Too many reports from this network today.' : 'Couldn’t send the report.';
    }catch(e){ out.textContent = 'Couldn’t reach the server. Try again later.'; }
  }

  async function main(){
    if (!RS) return fail('This page couldn’t start.');
    if (!id) return fail('This link is incomplete. Ask for the full link again.');
    if (!API) return fail('This copy of the website isn’t connected to the Rider’s Stop server, so shared routes can’t be opened here.');
    let res, body;
    try{ res = await fetch(API + '/v1/routes/' + id); body = await res.json().catch(() => ({})); }
    catch(e){ return fail('Couldn’t reach the Rider’s Stop server. Check your connection and try again.'); }
    if (res.status === 410) return fail(body.error === 'link_revoked' ? 'The person who shared this route has removed the link.' : 'This link has expired.');
    if (res.status === 429) return fail('Too many requests from this network. Try again in a minute.');
    if (!res.ok) return fail('This link doesn’t exist. Check that it was copied in full.');
    const rt = body.route, path = RS.decode(rt.poly);
    if (path.length < 2) return fail('This route couldn’t be read.');
    drawMap(path);
    const demo = RS.isDemoShare(rt);   // sample data shared from the app: always says so
    const st = demo ? RS.STATUS.demo : RS.STATUS[rt.status] || RS.STATUS.personal;
    const warn = (rt.warnings || []).map(w => RS.WARNINGS[w]).filter(Boolean);
    if (rt.senderCheck !== 'matched') warn.unshift('Not verified: the sender’s app didn’t confirm that this matches the road map.');
    if (body.reports && body.reports.total) warn.unshift(body.reports.total + (body.reports.total === 1 ? ' person' : ' people') + ' reported a problem with this route.');
    const isAndroid = /Android/i.test(navigator.userAgent);
    const plan = new URL('./#shared=' + id, location.href).href;
    const intent = 'intent://route/' + id + '#Intent;scheme=ridersstop;package=com.ridersstop.app;S.browser_fallback_url=' + encodeURIComponent(plan) + ';end';
    card.innerHTML = `${demo ? `<div class="rm-demo-label">${esc(RS.STATUS.demo.label)}</div><p class="rm-small">Sample data from Rider’s Stop, shared to show how route sharing works. Nobody recorded this trip.</p>` : ''}<h1>${esc(rt.name)}</h1>
      <p class="rm-small">${esc(rt.from || 'Start')} → ${esc(rt.to || 'End')}${rt.ownerName ? ' · shared by ' + esc(rt.ownerName) : ''}</p>
      <div class="rm-stats-row"><div class="rm-stat"><b>${RS.km(rt.distanceM)}</b><span>distance</span></div>
      ${rt.travelSec && !demo ? `<div class="rm-stat"><b>${RS.mins(rt.travelSec)}</b><span>recorded time</span></div>` : ''}
      ${rt.estSec ? `<div class="rm-stat"><b>${RS.mins(rt.estSec)}</b><span>estimated time</span></div>` : ''}</div>
      <div class="badge-row"><span class="rm-chip${demo ? ' st-demo' : ''}">${esc(st.label)}</span>${rt.senderCheck === 'matched' ? '<span class="rm-chip good">Matched the road map (sender’s check)</span>' : '<span class="rm-chip warn">Not verified</span>'}
      <span class="rm-chip">${esc((RS.VEHICLE_CLASSES[rt.vehicle] || RS.VEHICLE_CLASSES.car).label)}</span></div>
      ${warn.length ? `<ul class="rm-warn">${warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      ${rt.endsHidden ? '<p class="rm-small">The first and last stretch are hidden for the sender’s privacy.</p>' : ''}
      <p class="rm-small">${rt.recordedMonth && !demo ? 'Recorded ' + esc(rt.recordedMonth) + '. ' : ''}Link works until ${esc(new Date(body.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))}.</p>
      <p class="rm-warn-box">Anyone with this link can see this route. Check the road yourself before you rely on it: shorter isn’t always safer, and roads change.</p>
      <div class="rm-actions">
        ${isAndroid ? `<a class="rm-send-btn" href="${esc(intent)}">Open in the Rider’s Stop app</a>` : ''}
        <a class="rm-send-btn" href="${esc(plan)}">Use it in Rider’s Stop on the web</a>
      </div>
      <p class="rm-small">${isAndroid ? 'No app? The button opens the web planner instead.' : 'The Rider’s Stop app is for Android phones. On this device, use the web planner: it opens this route the same way.'}</p>
      <details class="rp-report"><summary class="rm-small">Report a problem with this route</summary>
        <div class="rm-actions"><select id="rp-reason" aria-label="What’s wrong"><option value="">What’s wrong?</option>${RS.REPORT_REASONS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
        <button type="button" id="rp-report-btn">Send</button></div><p class="rm-small" id="rp-report-out" role="status"></p></details>`;
    $('rp-report-btn').addEventListener('click', report);
  }
  main();
})();
