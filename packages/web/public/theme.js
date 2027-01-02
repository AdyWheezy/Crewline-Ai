// Runs before the first paint, so a chosen theme never flashes the other one. A file, because the page allows no inline scripts.
try {
  var theme = JSON.parse(localStorage.getItem('crewline.prefs') || '{}').theme || 'dark';
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch { document.documentElement.dataset.theme = 'dark'; /* storage is off: dark, like a first visit */ }
