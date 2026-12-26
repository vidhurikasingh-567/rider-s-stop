// Android app behaviour. Does nothing in a normal browser.
// Uses the Capacitor core script (vendor/capacitor.js); native plugin code comes from the APK.
(function(){
  const Cap = window.Capacitor;
  if (!Cap || typeof Cap.isNativePlatform !== 'function' || !Cap.isNativePlatform()) return;

  document.documentElement.classList.add('native-app');

  const App = Cap.registerPlugin('App');

  // Hardware / gesture Back: close what's open, then step back through the wizard,
  // and only leave the app (to the background, state kept) from the first screen.
  // (An open keyboard takes the first Back press itself, so it isn't handled here.)
  App.addListener('backButton', () => {
    const openSuggest = document.querySelector('.loc-suggest.show');
    if (openSuggest){ openSuggest.classList.remove('show'); return; }

    if (typeof guideActive === 'function' && guideActive()){ guideClose(); return; }

    if (typeof accountOpen === 'function' && accountOpen()){ closeAccount(); return; }

    if (typeof safetyOpen === 'function' && safetyOpen()){ closeSafety(); return; }
    if (typeof complaintsOpen === 'function' && complaintsOpen()){ closeComplaints(); return; }
    if (window.routeMemory && window.routeMemory.sheetOpen()){ window.routeMemory.closeTop(); return; }
    if (typeof cancelOpen === 'function' && cancelOpen()){ closeCancel(); return; }

    const timePanel = document.getElementById('time-panel');
    if (timePanel && !timePanel.hidden){ toggleTimePanel(false); return; }

    const gate = document.getElementById('login-gate');
    if (gate && gate.style.display !== 'none'){
      const otpStep = document.getElementById('login-step-2');
      if (otpStep && otpStep.classList.contains('show')){ otpStep.classList.remove('show'); return; }
      App.minimizeApp();
      return;
    }

    // during pickup checks, the ride and rating, Back keeps you there (the app goes to the background)
    if (typeof canGoBack === 'function' && canGoBack()){ goBack(); return; }
    App.minimizeApp();
  });
})();
