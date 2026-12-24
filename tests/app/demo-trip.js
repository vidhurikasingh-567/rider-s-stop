// Test helper: the app no longer starts with a pre-filled trip, so tests that need one choose the
// two Bengaluru demo places the way a user must: type the name, then TAP its suggestion
// ("Saved" with the live map, the demo list without it).
module.exports = async function pickDemoTrip(t, tick){
  const { d, w } = t;
  for (const [id, text] of [['from', 'Whitefield Metro Station'], ['to', 'HSR Layout, Sector 2']]){
    const el = d.getElementById(id);
    el.focus(); el.value = text; el.dispatchEvent(new w.Event('input'));
    await tick(80);
    const b = d.querySelector('#' + id + '-suggest button');
    if (!b) throw new Error('pickDemoTrip: no suggestion to tap for ' + text);
    b.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    b.click();
    await tick(80);
  }
  d.activeElement && d.activeElement.blur && d.activeElement.blur();
  await tick(400);   // live map: the route for the two picked places
};
