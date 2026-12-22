// the engine version comes from this worker's own address (editor.js passes it on), so index.html holds the only copy
importScripts('film-engine.js' + self.location.search);
self.onmessage = (e) => {
  const { id, pixels, w, h, body, stock, opts } = e.data;
  try {
    const r = FilmEngine.develop(pixels, w, h, body, stock, opts);
    self.postMessage({ id, pixels: r.pixels, w, h, log: r.log }, [r.pixels.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
