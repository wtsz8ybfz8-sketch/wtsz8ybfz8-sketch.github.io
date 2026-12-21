importScripts('film-engine.js?v=20261221b');
self.onmessage = (e) => {
  const { id, pixels, w, h, body, stock, opts } = e.data;
  try {
    const r = FilmEngine.develop(pixels, w, h, body, stock, opts);
    self.postMessage({ id, pixels: r.pixels, w, h, log: r.log }, [r.pixels.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
