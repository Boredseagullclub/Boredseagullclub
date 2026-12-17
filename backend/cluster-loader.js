// backend/cluster-loader.js
import('./app.js').catch((err) => {
  console.error('Failed to load app via ESM import:', err);
  process.exit(1);
});
