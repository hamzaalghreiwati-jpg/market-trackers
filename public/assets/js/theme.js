// Runs before first paint so a saved light/dark choice never flashes the wrong theme.
(function () {
  try {
    var saved = localStorage.getItem('pt-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);
  } catch (e) { /* storage unavailable: follow the system setting */ }
})();
