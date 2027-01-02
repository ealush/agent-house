// The stored theme, painted before first render. A file, for the CSP; shipped as is, so kept short.
try {
  var m = localStorage.getItem('ah.theme') || 'system';
  var o = m === 'omarchy' || m === 'palette' ? JSON.parse(localStorage.getItem(m === 'omarchy' ? 'ah.omarchy.palette' : 'ah.palette') || 'null') : null;
  if (o?.dark && matchMedia('(prefers-color-scheme: dark)').matches) o = o.dark;
  var t = o ? o.mode : m === 'light' || m === 'dark' ? m : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (o && o.colors && o.colors.background) document.documentElement.style.background = o.colors.background;
  document.documentElement.dataset.theme = t;
  if (t === 'light') document.querySelector('meta[name="theme-color"]').setAttribute('content', '#eef0f4');
} catch (e) {}
