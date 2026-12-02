// Runs before the page paints so a saved light/dark choice never flashes.
// Kept as a separate file because the Content-Security-Policy blocks inline scripts.
(function () {
  try {
    var t = localStorage.getItem('theme');
    if (t === 'light' || t === 'dark') {
      document.documentElement.setAttribute('data-theme', t);
      document.documentElement.style.colorScheme = t;
    }
  } catch (e) {}
})();
