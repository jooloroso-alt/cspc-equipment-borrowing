// theme.js - light / dark / follow-system mode.
// Loaded in the <head> (before the page is drawn), so the saved choice is applied first
// and there is no white flash. The choice is remembered in this browser.
(function () {
  var KEY = 'cspc-theme';
  var MODES = ['system', 'light', 'dark'];
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return MODES.indexOf(v) >= 0 ? v : 'system';
    } catch (e) { return 'system'; }
  }
  function systemTheme() {
    return media && media.matches ? 'dark' : 'light';
  }
  function effective(mode) {
    return mode === 'system' ? systemTheme() : mode;
  }
  function paint() {
    var mode = root.getAttribute('data-theme-mode') || 'system';
    var next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(mode !== 'system'));
      b.setAttribute('aria-label', 'Theme: ' + mode + '. Switch to ' + next + ' mode');
      b.setAttribute('title', 'Theme: ' + mode + ' — click for ' + next);
    });
  }
  function apply(mode) {
    if (MODES.indexOf(mode) < 0) mode = 'system';
    root.setAttribute('data-theme-mode', mode);
    root.setAttribute('data-theme', effective(mode));
    paint();
  }

  apply(saved());

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var current = root.getAttribute('data-theme-mode') || 'system';
        var next = MODES[(MODES.indexOf(current) + 1) % MODES.length];
        try { localStorage.setItem(KEY, next); } catch (e) { /* private mode: still works for this page */ }
        apply(next);
      });
    });
    paint();
  });

  // Follow the computer's preference live while the mode is "system".
  if (media) {
    var onChange = function () {
      if ((root.getAttribute('data-theme-mode') || 'system') === 'system') {
        root.setAttribute('data-theme', systemTheme());
        paint();
      }
    };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }

  // Another tab of the same browser changed the theme: follow it.
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) apply(e.newValue || 'system');
  });
})();
