# Physical Android phone test: place search and ride flow

Run this on a real phone with a **debug** build that points at the deployed search Worker.
Tick each item and note the phone model and Android version.

**First run:** Samsung Galaxy A17 5G (SM-A176B) · Android 16 · Android System WebView 159 ·
24 December 2026 · debug APK built 24 Dec 15:40, installed over USB. The Worker address is kept
out of this file on purpose (it is in `www/js/config.js`, which is not in git).

Legend: `[x]` passed on the phone · `[ ]` **not yet tested** · `[~]` partly tested (see note)

> **Rebuild before the next run** (sections 9 to 11). The changes made after this run (empty Pickup/Destination at
> start, "Choose ride" unavailable until both are chosen, the "Demo Login" label) are tested in
> simulation only. They need a new debug build and section 9 below.

## 0. Setup
- [x] Developer options → USB debugging on; phone connected to the PC with USB.
- [x] Debug APK installed (`android/app/build/outputs/apk/debug/app-debug.apk`).
- [x] WebView debugging reachable from the PC (used instead of `chrome://inspect` to read the app's state).

## 1. App origin (does the Worker accept the app?)
- [x] `location.origin` is **`"https://localhost"`** (the origin the Worker allows).
- [x] Searches reached the Worker and returned results (Worker counters went up; no 403).
- [x] No `apiKey` anywhere in the app, the APK's web files or the Worker answers (secret scan).

## 2. Search
- [x] Suggestions appear while typing (state **Delhi**). Tested with Dwarka, Amberhai, Connaught Place
      and Lajpat Nagar instead of the example places below. Each search cost 1 credit; the 400 ms
      typing delay meant half-typed words weren't sent.
- [ ] Example places "Karol Bagh, New Delhi", "Karol Bagh Metro Station", "Patel Nagar",
      "Anand Vihar", "IGDTUW, Delhi", and misspellings "karol bag", "anand vi", "patel nag".
- [x] One letter sends no search.
- [ ] A nonsense word shows "No places found…".
- [x] "Powered by Geoapify · © OpenStreetMap contributors" shows under the place boxes.
- [ ] The two credit links open in the browser.
- [x] Searching the same thing again uses the phone's cache (no new Worker request).

## 3. Choosing places (confirmation rule)
- [x] Typed text that wasn't picked from the list is never routed: "Choose your drop from the
      suggestions to confirm it, or tap the map." was shown.
- [x] Picking both from the list (touch): markers land on the right spots, the route appears, and
      "Choose ride" works.
- [x] Route cards and ride choice with fares work.
- [x] The × in a box clears it.
- [~] "Use my location": the blue "you are here" dot moved to the right place, but Pickup didn't
      change (it still showed the old demo text). Not reproduced yet: either the map's ⊙ button
      (shows your position only, by design) was tapped, or the first GPS fix took over 20 seconds.
      GPS code left unchanged by decision. **Repeat once**, noting which control was tapped.
- [ ] Tapping or dragging a pin on the map sets the place.

## 4. Weak or no network
- [x] Slow network (simulated about 1.5 s extra delay per request): search answered in about 2 s,
      route in about 2.2 s; nothing looked stuck.
- [x] Airplane mode: typing shows the offline message, and recent places can still be picked.
- [x] Airplane mode, "Choose ride": the red "Couldn't get routes right now…" message is readable
      above the "Choose a ride" panel (fixed during this run), and the back button still works.
- [ ] Back online without restarting: search works again (tap **Retry search** if shown).

## 5. Backup search (Photon)
- [x] With the Worker blocked (temporarily, through the debugging connection; no test build needed):
      suggestions marked **"Backup search"**, picking one works (Connaught Place), and a route
      using it works.

## 6. Location permission and privacy
- [x] Permission off: "Use my location" shows "Location permission is off…" and nothing breaks.
- [x] Permission "While using the app" + precise: the position dot is correct (see 3 for Pickup).
- [ ] **Approximate location** (Settings › Apps › Rider's Stop › Permissions › Location, "Use
      precise location" off): Pickup set roughly, with the "approximate location" note.
- [ ] **Location switched off on the phone** (permission still allowed): a clear message, no endless
      "Finding your position…".
- [ ] Before allowing location, the search request has **no** `lat`/`lon`; after allowing, `lat`/`lon`
      are rounded to 2 decimals.
- [ ] Menu → "Clear recent searches": recent places are gone from the list.

## 7. Screens
- [x] Normal size (1080 × 2340, 450 dpi): plan, route and ride screens readable; buttons reachable.
- [ ] **Android Back** (system gesture or button) on each screen.
- [ ] **Small screen / large text** (Settings › Display › Screen zoom and Font size at the largest):
      suggestions readable and not hidden by the keyboard; tap targets easy to hit.
- [ ] **Dark theme**: the list, tags, messages and credit lines are readable.
- [ ] Landscape, and a large phone or tablet.

## 8. Server side
- [x] Admin status: credits rose only for new searches, not cached ones (11 of 2,000 used on 24 Dec).
- [ ] Cloudflare dashboard → Worker → Logs: only event names, counts and status codes.
- [ ] Geoapify dashboard: usage roughly matches the admin status count.

## 9. Start-up and "Choose ride" (changed after the first run: needs a new debug build)
- [ ] The sign-in card shows **"Demo Login – Not real authentication"**.
- [ ] On opening the app, Pickup is empty with "Enter pickup location" and Destination is empty
      with "Enter destination". No route, no pins.
- [ ] Same after force-closing the app (Settings › Apps › Rider's Stop › Force stop) and opening it again.
- [ ] "Choose ride" looks dimmed. Tapping it says what's missing and moves the cursor to that box.
- [ ] Typing a place's full name without tapping a suggestion doesn't select it ("Choose ride" stays dimmed).
- [ ] Recent and saved places still appear as suggestions; tapping one selects it.
- [ ] With both places tapped, "Choose ride" is no longer dimmed and moves on.
- [ ] Editing a chosen place dims "Choose ride" again.
- [ ] After a ride, "Plan another trip" keeps that trip's places (same session).

## 10. Driver ratings, fair fares and complaints (demo; added 26 Dec: needs a new debug build)
- [ ] Driver cards show the demo rating count (for example "★ 4.9 · 50 demo ratings").
- [ ] With Manoj: the card shows Normal fare, Riders Stop discount and You pay, with "Demo data".
- [ ] After a completed ride with Manoj, the summary shows the same three lines; with Ramesh, only "Fare".
- [ ] Ending a ride early shows the usual early-end charge, with no discount.
- [ ] Rating a ride, then "Change rating" once; a second change is refused.
- [ ] "Report a problem with this ride": choose a category, write a description, attach a photo
      (only its name is kept), submit.
- [ ] Menu → "My complaints" lists it; Android Back closes the sheet.
- [ ] Text and buttons readable in dark theme and at the largest font size.

## 11. Route recording, saved routes and share links (added 26 Dec: needs a new debug build)
The build runs `cap sync`, which adds the share plugin. Share links also need the Worker and the
website deployed first.
- [ ] Menu → Record a route: location permission is asked; the bar shows Recording, time and km.
- [ ] Drive or walk a short route with the app open: the green line follows the road.
- [ ] Pause, move a little, Resume: the paused part is dashed, and paused time isn't counted.
- [ ] Tunnel / underpass or airplane mode for a minute: "GPS signal lost" shows; the gap is filled
      along the road (dashed) after Stop.
- [ ] Switch to another app during recording and back: the note says recording works only while
      the app is open.
- [ ] Stop → preview: distance and time look right; Save; it shows in My saved routes and gets
      "Matches the road map" (or a clear warning).
- [ ] Plan the same trip again: "My saved route" appears after the map's routes, with the
      comparison and notes, and is never the Smart pick.
- [ ] During a ride, Suggest another way → Keep my route (nothing changes) → Suggest again →
      Take this way (the car follows the new way).
- [ ] Share → Share…: Android's share sheet opens; send to WhatsApp, Telegram and SMS.
- [ ] Open the link on another phone: the web page shows the route; "Open in the Rider's Stop
      app" opens the app (if installed) with the route preview.
- [ ] Remove link: the link then says it was removed.
- [ ] On the second phone, save the shared route before the link is removed; after removal, open
      My saved routes: the copy is kept, marked "Revoked / Unavailable", isn't offered for
      trips, and can be deleted by hand.
- [ ] Travel times are labelled by where they come from: your own recording says "You took …";
      a copy saved from someone's link says "Recorded travel time (by the sender): …" (never
      "You took"); an estimate says "Estimated travel time: …" ("(test route)" for test data).
- [ ] A route you recorded shows "Personally recorded" and "recorded <date>". Only test data shows
      "Test route (not recorded)" and "Added <date>", and has no Share button.
- [ ] Report a problem from the web page and from the app's preview ("Blocked or can't get
      through"); the sender's Views shows the reason.
- [ ] Website on a phone browser (Chrome): open a link, use "Use it in Rider's Stop on the web",
      record a short walk with the tab open, Copy and Share….
- [ ] Website on a computer: the share page shows the map beside the details; no app button.
- [ ] Battery use during a 15-minute recording looks reasonable.

## 12. Map and panel balance, compact route cards, demo saved routes (added 27 Dec: needs a new debug build)
Checked in desktop Chrome at phone sizes only; not yet on a phone.
- [ ] Choose ride, Pick a route, Pick a driver, captain arriving and the ride: the map takes about
      60% of the screen and the panel about 40%; the route line and both pins are visible above
      the panel; the panel scrolls inside; the bottom button stays on screen.
- [ ] "Show more" at the top of the panel grows it; "Show the map" shrinks it back; each new step
      starts at the balanced size. Also try a small phone, a tall phone and landscape.
- [ ] Pick a route: the selected route shows its full safety details; the others are compact with
      a Details button that opens them without selecting; tapping a card selects it.
- [ ] My saved routes on first open: three routes marked "DEMO ROUTE – NOT PERSONALLY RECORDED",
      after your own routes, with "Estimated travel time: … (demo route)" and no recorded time.
- [ ] Each route shows four actions: Use for a trip, Show on map, Share, Details. Show on map keeps
      the list open and draws the route above it.
- [ ] Use for a trip with a demo route: it shows as "Demo saved route" next to the map's routes,
      is never selected for you, and is never the Smart pick.
- [ ] Share a demo route: the sheet says it's a demo route, the link lasts 1 day by default, and
      the message and the page the link opens say "DEMO ROUTE – NOT PERSONALLY RECORDED". (With
      the Worker not yet updated, the link still works and still says it's a demo.)
- [ ] Remove a demo route, close and reopen the app: it stays removed and no duplicates appear.
      Hide demo routes, reopen: still hidden. Show demo routes: three again. Your own routes never
      change.
