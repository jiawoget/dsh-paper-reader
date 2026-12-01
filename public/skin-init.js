try {
  document.documentElement.dataset.skin = localStorage.getItem('reader.skin') || 'ink';
} catch {
  document.documentElement.dataset.skin = 'ink';
}
