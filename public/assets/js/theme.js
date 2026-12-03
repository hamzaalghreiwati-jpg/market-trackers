// Runs before first paint so a saved light/dark choice never flashes the wrong theme.
(function () {
  try {
    // An app that shows this site in a frame can name the theme it uses itself: ?theme=dark
    var asked = new URLSearchParams(location.search).get('theme');
    var saved = asked === 'light' || asked === 'dark' ? asked : localStorage.getItem('pt-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);
  } catch (e) { /* storage unavailable: follow the system setting */ }
})();
