// Firebase: phone sign-in, Firestore (reviews, tags, ride ratings, profile), Storage.
//
// Without a `firebase` block in www/js/config.js the app keeps its demo sign-in
// (OTP 1234) and keeps reviews on the phone only.
//
// Sign-in: on Android the native plugin sends and checks the SMS (no reCAPTCHA page);
// in a browser Firebase's invisible reCAPTCHA is used. Either way the Firebase
// JavaScript SDK holds the session, so Firestore / Storage rules see the same user.
(function(){
  const appCfg = window.RIDERS_STOP_CONFIG || {};
  const fbCfg = appCfg.firebase;
  const COUNTRY = appCfg.phoneCountryCode || '+91';

  const backend = window.backend = {
    configured: !!(fbCfg && fbCfg.apiKey && fbCfg.projectId),
    live: false,
  };
  if (!backend.configured) return;

  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const nativeAuthAvailable = isNative && typeof Cap.isPluginAvailable === 'function' && Cap.isPluginAvailable('FirebaseAuthentication');

  let auth, fs, storage, FA = null;
  let pendingName = '';
  let webConfirmation = null, recaptcha = null;          // browser flow
  let verificationId = null, codeWait = null;            // Android flow
  let onAutoSignIn = null;                               // app callback when Android reads the SMS itself

  // ------------------------------------------------------------ load the SDK
  function loadScript(src){
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  backend.ready = (async () => {
    for (const f of ['firebase-app-compat', 'firebase-auth-compat', 'firebase-firestore-compat']){
      await loadScript('vendor/firebase/' + f + '.js');
    }
    firebase.initializeApp(fbCfg);
    auth = firebase.auth();
    fs = firebase.firestore();
    // Storage is loaded only when something uploads: it needs the paid Blaze plan,
    // so on the free Spark plan the app never touches it.
    await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);

    if (nativeAuthAvailable){
      FA = Cap.registerPlugin('FirebaseAuthentication');
      FA.addListener('phoneCodeSent', e => {
        verificationId = e.verificationId;
        if (codeWait){ codeWait.res(); codeWait = null; }
      });
      FA.addListener('phoneVerificationFailed', e => {
        const err = Object.assign(new Error(e.message || 'Verification failed'), { code: e.code });
        if (codeWait){ codeWait.rej(err); codeWait = null; }
      });
      FA.addListener('phoneVerificationCompleted', e => {
        // Google Play services read the SMS for us: finish sign-in without typing the code.
        if (e.verificationCode && verificationId){
          confirmCode(e.verificationCode).then(() => onAutoSignIn && onAutoSignIn(e.verificationCode)).catch(() => {});
        } else if (codeWait){
          codeWait.rej(Object.assign(new Error('instant'), { code: 'app/instant-verification' }));
          codeWait = null;
        }
      });
    }
    backend.live = true;
    return true;
  })().catch(e => {
    console.warn('Firebase unavailable', e);
    backend.live = false;
    backend.loadError = e;
    return false;
  });

  // ------------------------------------------------------------ sign-in
  // Calls back with the signed-in rider's name, or null when signed out.
  backend.onAuthChange = cb => {
    backend.ready.then(ok => {
      if (!ok) return cb(null, backend.loadError);
      auth.onAuthStateChanged(user => cb(user ? (user.displayName || pendingName || 'Rider') : null));
    });
  };

  backend.onAutoSignIn = cb => { onAutoSignIn = cb; };

  // Firebase ID token of the signed-in rider, for the search Worker (null when signed out).
  // Only exists with real Firebase sign-in; the demo sign-in has no token.
  backend.idToken = async () => {
    if (!(await backend.ready) || !auth.currentUser) return null;
    return auth.currentUser.getIdToken();
  };

  backend.sendCode = async (name, phone10) => {
    await backend.ready;
    pendingName = name;
    const phone = COUNTRY + phone10;
    if (FA){
      verificationId = null;
      const wait = new Promise((res, rej) => {
        codeWait = { res, rej };
        setTimeout(() => { if (codeWait){ codeWait.rej(Object.assign(new Error('timeout'), { code: 'app/timeout' })); codeWait = null; } }, 90000);
      });
      await FA.signInWithPhoneNumber({ phoneNumber: phone });
      await wait;
    } else {
      if (!recaptcha) recaptcha = new firebase.auth.RecaptchaVerifier('recaptcha-box', { size: 'invisible' });
      try{
        webConfirmation = await auth.signInWithPhoneNumber(phone, recaptcha);
      }catch(e){
        try{ recaptcha.clear(); }catch(_){}
        recaptcha = null;
        throw e;
      }
    }
    return phone;
  };

  async function confirmCode(code){
    await backend.ready;
    if (FA){
      if (!verificationId) throw Object.assign(new Error('no code requested'), { code: 'app/no-verification' });
      await auth.signInWithCredential(firebase.auth.PhoneAuthProvider.credential(verificationId, code));
    } else {
      if (!webConfirmation) throw Object.assign(new Error('no code requested'), { code: 'app/no-verification' });
      await webConfirmation.confirm(code);
    }
    await saveProfile();
  }
  backend.confirmCode = confirmCode;

  async function saveProfile(){
    const user = auth.currentUser;
    if (!user) return;
    if (pendingName && user.displayName !== pendingName){
      try{ await user.updateProfile({ displayName: pendingName }); }catch(e){}
    }
    try{
      await fs.doc('users/' + user.uid).set({
        name: user.displayName || pendingName || '',
        phone: user.phoneNumber || '',
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }catch(e){ console.warn('Profile not saved', e); }
  }

  backend.signOut = async () => {
    await backend.ready;
    try{ if (FA) await FA.signOut(); }catch(e){}
    await auth.signOut();
  };

  // Rider-friendly text for Firebase / plugin errors.
  backend.errorText = e => {
    const c = String((e && e.code) || '');
    const m = String((e && e.message) || '');
    const map = {
      'auth/invalid-phone-number': 'That phone number doesn\'t look right. Check the 10 digits.',
      'auth/missing-phone-number': 'Enter your phone number.',
      'auth/too-many-requests': 'Too many attempts from this phone. Wait a while and try again.',
      'auth/quota-exceeded': 'SMS limit reached for today. Try again later.',
      'auth/invalid-verification-code': 'That code isn\'t right. Check the SMS and try again.',
      'auth/code-expired': 'That code has expired. Tap Send OTP again for a new one.',
      'auth/session-expired': 'That code has expired. Tap Send OTP again for a new one.',
      'auth/network-request-failed': 'No connection. Check your internet and try again.',
      'auth/captcha-check-failed': 'The security check failed. Reload and try again.',
      'auth/invalid-app-credential': 'This app isn\'t registered with Firebase yet (its SHA fingerprints are missing).',
      'auth/app-not-authorized': 'This app isn\'t registered with Firebase yet (its SHA fingerprints are missing).',
      'auth/missing-client-identifier': 'This app isn\'t registered with Firebase yet (its SHA fingerprints are missing).',
      'auth/operation-not-allowed': 'Phone sign-in is turned off in the Firebase console.',
      'auth/billing-not-enabled': 'Real SMS codes need Firebase\'s paid plan. On the free plan, sign in with one of the test numbers set up in the Firebase console.',
      'auth/unauthorized-domain': 'This address isn\'t an authorized domain in Firebase (add localhost).',
      'app/timeout': 'No code arrived. Check the number and tap Send OTP again.',
      'app/no-verification': 'Tap Send OTP first.',
      'app/instant-verification': 'Your number was verified without a code, but sign-in couldn\'t finish. Tap Send OTP again.',
    };
    if (map[c]) return map[c];
    if (/network|offline/i.test(m)) return map['auth/network-request-failed'];
    return 'Sign-in didn\'t work. Please try again.';
  };

  // ------------------------------------------------------------ data
  function uid(){ return auth && auth.currentUser ? auth.currentUser.uid : null; }

  // Live route tags + the 5 newest reviews. Returns a stop() function.
  backend.watchRoute = (routeId, onTags, onReviews) => {
    const offTags = fs.doc('routes/' + routeId).onSnapshot(s => {
      const d = s.data();
      onTags(d && Array.isArray(d.tags) ? d.tags : []);   // no document yet = no tags yet
    }, e => console.warn('route tags', e));
    const offRev = fs.collection('routes/' + routeId + '/reviews').orderBy('ts', 'desc').limit(5)
      .onSnapshot(s => onReviews(s.docs.map(x => x.data())), e => console.warn('route reviews', e));
    return () => { offTags(); offRev(); };
  };

  backend.watchDriver = (driverId, onReviews) =>
    fs.collection('drivers/' + driverId + '/reviews').orderBy('ts', 'desc').limit(5)
      .onSnapshot(s => onReviews(s.docs.map(x => x.data())), e => console.warn('driver reviews', e));

  backend.addReview = (kind, id, review) =>
    fs.collection((kind === 'route' ? 'routes/' : 'drivers/') + id + '/reviews').add({
      reviewer: review.reviewer || 'Anonymous rider',
      quote: review.quote, rating: review.rating, ts: review.ts || Date.now(), uid: uid(),
    });

  backend.addTag = (routeId, tag) =>
    fs.doc('routes/' + routeId).set({ tags: firebase.firestore.FieldValue.arrayUnion(tag) }, { merge: true });

  backend.addRide = ride =>
    fs.collection('rides').add(Object.assign({}, ride, { uid: uid(), ts: Date.now() }));

  // Storage: files go under users/<your id>/ (e.g. SOS video notes later). Returns a download URL.
  backend.upload = async (relativePath, blob, contentType) => {
    const u = uid();
    if (!u) throw new Error('Not signed in');
    if (!storage){
      await loadScript('vendor/firebase/firebase-storage-compat.js');
      storage = firebase.storage();
    }
    const ref = storage.ref('users/' + u + '/' + String(relativePath).replace(/^\/+/, ''));
    await ref.put(blob, contentType ? { contentType } : undefined);
    return ref.getDownloadURL();
  };
})();
