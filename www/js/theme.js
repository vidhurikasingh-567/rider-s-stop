// Light / dark / follow the phone. Loaded in <head> so the right colours apply before first paint.
// The choice is saved on the device. Other scripts listen for the 'themechange' event.
(function(){
  const KEY = 'ridersStopTheme';
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const BAR = { light: '#FFFFFF', dark: '#161728' };

  function saved(){
    try{ const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; }catch(e){ return 'system'; }
  }
  function effective(mode){ return mode === 'system' ? (media && media.matches ? 'dark' : 'light') : mode; }

  function apply(mode){
    const root = document.documentElement;
    if (mode === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', mode);
    const eff = effective(mode);
    root.style.colorScheme = eff;
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.setAttribute('content', BAR[eff]); m.removeAttribute('media'); });
    // Android status / navigation bar icons: light icons on dark, dark icons on light
    const Cap = window.Capacitor;
    if (Cap && Cap.isNativePlatform && Cap.isNativePlatform()){
      try{ Cap.registerPlugin('SystemBars').setStyle({ style: eff === 'dark' ? 'DARK' : 'LIGHT' }).catch(() => {}); }catch(e){}
    }
    document.querySelectorAll('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === mode)));
  }

  window.themeMode = saved;
  window.themeIsDark = () => effective(saved()) === 'dark';
  window.setTheme = mode => {
    try{ if (mode === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); }catch(e){}
    apply(mode);
    document.dispatchEvent(new CustomEvent('themechange', { detail: effective(mode) }));
  };

  apply(saved());
  if (media && media.addEventListener) media.addEventListener('change', () => {
    if (saved() !== 'system') return;
    apply('system');
    document.dispatchEvent(new CustomEvent('themechange', { detail: effective('system') }));
  });
  document.addEventListener('DOMContentLoaded', () => apply(saved()));
  // Capacitor's bridge loads after this file; set the Android bars once it's there
  window.addEventListener('load', () => apply(saved()));
})();
