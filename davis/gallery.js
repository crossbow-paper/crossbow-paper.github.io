(() => {
  'use strict';
  if (window.parent !== window) document.documentElement.classList.add('embedded');
  const q = selector => document.querySelector(selector);
  const comparison = q('#comparison');
  const photo = q('#rgb');
  const cloud = q('#cloud');
  const play = q('#play');
  const scrub = q('#scrub');
  const frameLabel = q('#frame');
  const status = q('#status');
  const scenes = [...document.querySelectorAll('button[data-scene]')];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const input = photo.getContext('2d', {alpha:false});
  const scriptRequests = new Map();
  // Each preset sets yaw and pitch in degrees, focal scale, and the optical center.
  // Each lens fits the fused background and the subjects' motion over the clip.
  const openingCameras = {
    'breakdance-flare': [-7, 4, 0.8870777, 0.5388035, 0.5055738],
    'bear': [5, 2, 0.8933734, 0.6314536, 0.4853489],
    'train': [-8, 5, 0.8136668, 0.459567, 0.5175794],
    'blackswan': [5, 2, 0.6674426, 0.3508332, 0.5850454],
    'dogs-scale': [-7, 4, 0.6985232, 0.544848, 0.3241851],
    'horsejump-high': [7, 3, 0.5269359, 0.2411774, 0.3171656],
    'flamingo': [5, 2, 0.7218961, 0.3557129, 0.5148607],
    'camel': [5, 2, 0.7408645, 0.297919, 0.4937655],
    'judo': [-7, 4, 0.9114231, 0.5332062, 0.4965304],
    'lindy-hop': [7, 4, 0.8138609, 0.5675103, 0.485567],
    'swing': [-7, 4, 0.6384953, 0.6409267, 0.5176854],
    'stroller': [6, 3, 0.5899479, 0.2862269, 0.4109457],
    'rollerblade': [-6, 3, 0.8985253, 0.4296024, 0.4146743],
    'dance-twirl': [6, 3, 0.6870384, 0.4547862, 0.4362292],
  };
  let desiredPlayback = !reducedMotion.matches, ready = false, frame = 0, id;
  let viewer, frameImages = [], timing = 0, revision = 0, motionFrames = 48, fps = 15;
  let visible = !('IntersectionObserver' in window);

  function updatePlaybackControls() {
    play.disabled = scrub.disabled = !ready;
    play.setAttribute('aria-label', desiredPlayback ? 'Pause synchronized playback' : 'Play synchronized playback');
  }

  function showFrame(n) {
    if (!frameImages[n]) return;
    frame = n;
    input.drawImage(frameImages[n], 0, 0, photo.width, photo.height);
    viewer.setFrame(n);
    comparison.dataset.frame = n;
    scrub.value = n;
    scrub.style.setProperty('--progress', 100 * n / (motionFrames - 1) + '%');
    scrub.setAttribute('aria-valuetext', 'Frame ' + (n + 1) + ' of ' + motionFrames);
    frameLabel.textContent = 'Frame ' + String(n + 1).padStart(2, '0') + ' / ' + motionFrames;
  }

  function loadAsset(folder, name) {
    const key = folder + '/' + name;
    const existing = scriptRequests.get(key);
    if (existing) return existing.promise;
    const script = document.createElement('script');
    let resolve, reject;
    const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
    const finish = (result, error) => {
      if (scriptRequests.get(key)?.finish !== finish) return;
      scriptRequests.delete(key);
      clearTimeout(timer);
      script.remove();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(null, new Error('The scene took too long to load.')), 90000);
    scriptRequests.set(key, {promise, finish});
    script.src = 'assets/' + key + '.js';
    script.onerror = () => finish(null, new Error('The scene file could not be loaded.'));
    script.onload = () => finish(null, new Error('The scene file is incomplete.'));
    document.head.append(script);
    return promise;
  }

  function registerAsset(folder, raw) {
    if (raw) scriptRequests.get(folder + '/' + raw.id)?.finish(raw);
  }
  window.registerDavisScene = raw => registerAsset('scenes', raw);
  window.registerDavisBackground = raw => registerAsset('background', raw);

  async function rgbImage(data) {
    const image = new Image();
    image.src = 'data:image/webp;base64,' + data;
    await image.decode();
    return image;
  }

  function selectThumb(name, fromNav) {
    const item = scenes.find(button => button.dataset.scene === name);
    for (const button of scenes) button.setAttribute('aria-pressed', String(button === item));
    if (fromNav) item.scrollIntoView({block:'nearest', inline:'nearest'});
    comparison.style.setProperty('--ratio', item.dataset.aspect);
    for (const poster of document.querySelectorAll('.poster')) poster.src = item.querySelector('img').src;
  }

  async function select(name, fromNav = false) {
    if (name === id && ready) return;
    const current = ++revision;
    id = name;
    ready = false;
    updatePlaybackControls();
    status.textContent = 'Loading example…';
    comparison.dataset.scene = name;
    comparison.setAttribute('aria-busy', 'true');
    delete comparison.dataset.frame;
    selectThumb(name, fromNav);
    if (viewer) viewer.dispose();
    viewer = null;
    frameImages = [];
    try {
      const [source, layers] = await Promise.all([
        loadAsset('scenes', name),
        loadAsset('background', name).catch(() => null)
      ]);
      if (current !== revision) return;
      const images = await Promise.all(source.rgb.map(rgbImage));
      if (current !== revision) return;
      photo.width = images[0].width;
      photo.height = images[0].height;
      const asset = source.reconstruction;
      const color = CloudCodec.colors(source.colorSource, source.frames);
      const payload = CloudCodec.decodeGeometry(asset, color, source.frames);
      const model = new Viewer(cloud, asset.D, {size:2.4, zoom:1.21, pointStyle:'splats'});
      viewer = model;
      model.autoWanted = false;
      model.setAuto(false);
      model.sourcePoses = asset.poses.map(value => ({matrix: new Float32Array(value.matrix), lens:value.lens}));
      model.sourceCamera = model.sourcePoses[0].lens;
      model.fixedView = model.sourcePoses[0];
      if (layers) {
        try {
          model.backgroundLayer = CloudCodec.background(layers, asset.D);
          const {frame, lens} = model.backgroundLayer.view;
          const matrix = model.sourcePoses[frame].matrix;
          const opening = openingCameras[name];
          model.fixedView = {matrix, lens};
          if (opening) {
            const [yaw, pitch, scale, centerX, centerY] = opening;
            model.yaw0 = yaw * Math.PI / 180;
            model.pitch0 = pitch * Math.PI / 180;
            model.fixedView.lens = {
              ...lens,
              focalX: lens.focalX * scale,
              focalY: lens.focalY * scale,
              centerX,
              centerY
            };
          }
        } catch (error) {
          console.warn('The background could not be loaded.', error);
        }
      }
      model.showTracks = true;
      model.trackLimit = asset.tracks.subjectCount;
      model.trail = 14;
      model.followSource = false;
      model.showBackground = true;
      const legTrackCount = asset.tracks.legTrackCount || 0;
      if (legTrackCount) {
        model.repairedLegRange = [asset.tracks.subjectCount - legTrackCount, asset.tracks.subjectCount];
      }
      model.setData(payload.bytes);
      model.setTracks(CloudCodec.tracks(asset.tracks, source.frames));
      model.occ = false;
      model.reset();
      frameImages = images;
      motionFrames = source.frames;
      fps = source.fps;
      ready = true;
      scrub.max = motionFrames - 1;
      showFrame(0);
      for (const stage of document.querySelectorAll('.stage')) stage.classList.add('loaded');
      comparison.setAttribute('aria-busy', 'false');
      status.textContent = '';
      timing = performance.now() + 1000 / fps;
      updatePlaybackControls();
    } catch (error) {
      if (current !== revision) return;
      if (viewer) viewer.dispose();
      viewer = null;
      status.textContent = error.message || 'The reconstruction could not be opened.';
      comparison.setAttribute('aria-busy', 'false');
      for (const stage of document.querySelectorAll('.stage')) stage.classList.remove('loaded');
      updatePlaybackControls();
      console.error(error);
    }
  }

  scenes.forEach(button => button.addEventListener('click', () => select(button.dataset.scene)));
  function changeScene(direction) {
    const previous = scenes.findIndex(button => button.dataset.scene === id);
    select(scenes[(previous + direction + scenes.length) % scenes.length].dataset.scene, true);
  }
  q('#previous').addEventListener('click', () => changeScene(-1));
  q('#next').addEventListener('click', () => changeScene(1));
  play.addEventListener('click', () => {
    desiredPlayback = !desiredPlayback;
    timing = performance.now();
    updatePlaybackControls();
  });
  scrub.addEventListener('input', () => {
    desiredPlayback = false;
    updatePlaybackControls();
    showFrame(Number(scrub.value));
  });
  cloud.addEventListener('keydown', event => {
    if (!viewer || !ready) return;
    switch (event.key) {
      case 'ArrowLeft': viewer.orbit(-16,0); break;
      case 'ArrowRight': viewer.orbit(16,0); break;
      case 'ArrowUp': viewer.orbit(0,-16); break;
      case 'ArrowDown': viewer.orbit(0,16); break;
      case '+': case '=': viewer.zoom(.9); break;
      case '-': viewer.zoom(1.1); break;
      case 'Home': viewer.reset(); break;
      default: return;
    }
    event.preventDefault();
  });
  cloud.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    ready = false;
    updatePlaybackControls();
    status.textContent = 'The graphics context was interrupted. Select a scene to retry.';
  });
  cloud.addEventListener('webglcontextrestored', () => select(id));

  document.addEventListener('visibilitychange', () => {timing = performance.now() + 1000/fps;});
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      timing = performance.now() + 1000/fps;
    }).observe(comparison);
  }
  function tick(now) {
    if (ready && desiredPlayback && visible && !document.hidden && now >= timing) {
      const period = 1000 / fps;
      const advanced = 1 + Math.floor((now - timing) / period);
      showFrame((frame + advanced) % motionFrames);
      timing += advanced * period;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  const initial = new URLSearchParams(location.search).get('scene');
  select(scenes.some(button => button.dataset.scene === initial) ? initial : scenes[0].dataset.scene);
})();
