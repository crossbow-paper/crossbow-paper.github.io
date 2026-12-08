'use strict';
(() => {
  const assetRoot = new URL('assets/orbit/', document.currentScript.src);
  const assetRevision = new URL(document.currentScript.src).search;
  const scenes = new Set([
    '003542149237_seagull', '001056622466_fight_of_two_wallabies',
    '001080343691_parkour_with_suits', '003610617729_driving_car_kid',
    '000032226484_acrobatics_cityscape'
  ]);
  const active = new Map();
  const cached = new Map();
  const frameTick = () => new Promise(resolve => setTimeout(resolve, 0));

  function readScene(id) {
    if (cached.has(id)) return Promise.resolve(cached.get(id));
    if (active.has(id)) return active.get(id).promise;
    const script = document.createElement('script');
    let timer;
    let resolveScene, rejectScene;
    const promise = new Promise((resolve, reject) => { resolveScene = resolve; rejectScene = reject; });
    function finish(error, data) {
      if (active.get(id)?.script !== script) return;
      active.delete(id);
      clearTimeout(timer);
      script.remove();
      if (error) { rejectScene(error); return; }
      if (cached.size >= 2) cached.delete(cached.keys().next().value);
      cached.set(id, data);
      resolveScene(data);
    }
    active.set(id, {script, promise, finish});
    timer = setTimeout(() => finish(new Error('The 3D scene took too long to load.')), 90000);
    script.async = true;
    script.src = new URL(id + '.js' + assetRevision, assetRoot).href;
    script.onerror = () => finish(new Error('The 3D scene could not be loaded.'));
    document.head.append(script);
    return promise;
  }

  function register(data) {
    if (data && scenes.has(data.id)) active.get(data.id)?.finish(null, data);
  }

  function mount({d4rt, crossbow, onLoading, onReady, onFallback}) {
    if (!(d4rt instanceof HTMLCanvasElement) || !(crossbow instanceof HTMLCanvasElement) || d4rt === crossbow) {
      throw new TypeError('The paired viewer needs one canvas per method.');
    }
    const targets = new Map([['d4rt', d4rt], ['arrow_l', crossbow]]);
    const views = new Map();
    const lifetime = new AbortController();
    const options = {signal: lifetime.signal};
    let scene = '', data = null, token = 0, frame = 0, tracks = true, linked = true, ready = false, destroyed = false;
    let style = 'splats';
    let activeLoad = null;

    function syncCamera(origin) {
      if (!linked) return;
      for (const other of views.values()) {
        if (other === origin) continue;
        other.copyCameraFrom(origin);
      }
    }

    function release() {
      ready = false;
      data = null;
      for (const canvas of targets.values()) canvas.dataset.ready = 'false';
      for (const view of views.values()) view.dispose();
      views.clear();
    }
    function setFrame(index) {
      if (!Number.isFinite(index)) return;
      frame = Math.max(0, Math.round(index));
      if (!data) return;
      frame = Math.min(frame, data.frames.length - 1);
      for (const view of views.values()) view.setFrame(frame);
    }
    function setTracks(show) {
      tracks = Boolean(show);
      for (const view of views.values()) { view.showTracks = tracks; view.request(); }
    }
    function setLinked(on) {
      linked = Boolean(on);
      const origin = views.get('d4rt');
      if (origin) syncCamera(origin);
    }
    function setPointStyle(mode) {
      if (mode !== 'points' && mode !== 'splats') return;
      style = mode;
      for (const view of views.values()) { view.pointStyle = style; view.request(); }
    }
    function reset() {
      for (const view of views.values()) view.reset();
    }
    function fallback(reason) {
      release();
      onFallback?.({scene, message: reason});
    }

    for (const [method, canvas] of targets) {
      canvas.style.touchAction = 'none';
      if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = 0;
      canvas.addEventListener('keydown', event => {
        const view = views.get(method);
        if (!view) return;
        switch (event.key) {
          case 'ArrowLeft': view.orbit(-16, 0); break;
          case 'ArrowRight': view.orbit(16, 0); break;
          case 'ArrowUp': view.orbit(0, -16); break;
          case 'ArrowDown': view.orbit(0, 16); break;
          case '+': case '=': view.zoom(.9); break;
          case '-': view.zoom(1.1); break;
          case 'Home': view.reset(); break;
          default: return;
        }
        event.preventDefault();
      }, options);
      canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        const interrupted = ready || views.size > 0 || activeLoad !== null;
        ++token;
        activeLoad = null;
        if (interrupted) fallback('The graphics context was lost.');
      }, options);
      canvas.addEventListener('webglcontextrestored', () => {
        if (scene && !destroyed && [...targets.values()].every(c => !c.getContext('webgl2')?.isContextLost())) load(scene);
      }, options);
    }

    async function install(id, current) {
      try {
        const available = [...targets.values()].every(c => {
          const gl = c.getContext('webgl2', {antialias: true, alpha: true, premultipliedAlpha: true});
          return gl && !gl.isContextLost();
        });
        if (!available) throw new Error('Interactive 3D requires WebGL 2.');
        const incoming = await readScene(id);
        if (current !== token) return false;
        const colors = CloudCodec.colors(incoming.colorSource, incoming.frames.length);
        const framing = [];
        for (const [method, canvas] of targets) {
          await frameTick();
          if (current !== token) return false;
          const asset = incoming.models[method];
          const view = new Viewer(canvas, asset.D, {size: 2.4, zoom: 1.15, pointStyle: style});
          views.set(method, view);
          canvas.style.aspectRatio = asset.D.grid.join('/');
          view.setAuto(false);
          view.autoWanted = false;
          const geometry = CloudCodec.decodeGeometry(asset, colors, incoming.frames.length, incoming.colorSource.grid);
          view.setData(geometry.bytes);
          framing.push({id: method, viewer: view, cameraSamples: geometry.cameraSamples});
          view.setTracks(CloudCodec.tracks(asset.tracks, incoming.frames.length));
          view.hide = true;
          view.occ = true;
          view.showTracks = tracks;
          for (const op of ['orbit', 'pan', 'zoom', 'reset']) {
            const original = view[op].bind(view);
            view[op] = (...args) => { original(...args); syncCamera(view); };
          }
        }
        SourceFraming.apply(framing);
        data = incoming;
        setFrame(frame);
        setLinked(linked);
        ready = true;
        for (const canvas of targets.values()) canvas.dataset.ready = 'true';
        onReady?.({scene: id, frames: incoming.frames.length, sourceFrames: [...incoming.frames], fps: incoming.fps});
        return true;
      } catch (error) {
        if (current === token && !destroyed) fallback(error.message || '3D rendering is unavailable.');
        return false;
      }
    }
    function load(id) {
      if (destroyed) return Promise.resolve(false);
      if (scene === id && ready) return Promise.resolve(true);
      if (scene === id && activeLoad) return activeLoad;
      const current = ++token;
      release();
      scene = id;
      onLoading?.({scene:id});
      if (!scenes.has(id)) { activeLoad = null; fallback('This scene is unavailable.'); return Promise.resolve(false); }
      const flight = install(id, current);
      activeLoad = flight;
      flight.then(() => { if (activeLoad === flight) activeLoad = null; });
      return flight;
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      ++token;
      lifetime.abort();
      release();
    }
    return {load, setFrame, setTracks, setLinked, setPointStyle, reset, destroy,
      get ready() { return ready; }, get frame() { return frame; }, get scene() { return scene; }};
  }
  window.CrossbowPairedViewer = {mount, register};
})();
