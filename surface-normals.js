(() => {
  'use strict';
  const section = document.querySelector('#surface-normals');
  if (!section) return;
  const scenes = JSON.parse(section.querySelector('#normal-scene-data').textContent);
  const table = section.querySelector('.normal-comparison');
  const mount = section.querySelector('#normal-video-cell');
  const toggle = section.querySelector('#normal-toggle');
  const scrub = section.querySelector('#normal-scrub');
  const timeline = section.querySelector('.normal-timeline');
  const markerDescription = section.querySelector('#normal-marker-description');
  const output = section.querySelector('#normal-frame');
  const status = section.querySelector('.normal-status');
  const buttons = [...section.querySelectorAll('[data-normal-scene]')];
  const boxes = [...table.querySelectorAll('.normal-region')];
  const cells = [...table.querySelectorAll('canvas')].map(el => ({
    el, ctx: el.getContext('2d', {alpha: false}), column: Number(el.dataset.method), detail: el.hasAttribute('data-detail')
  }));
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const holdMilliseconds = 1700;
  let playingWanted = !motion.matches, onScreen = !('IntersectionObserver' in window), video, scene, slug;
  let markerSeen = false, lastPlayedFrame = -1, holding = false, holdTimer = null;

  function draw(source, n) {
    const f = Math.max(0, Math.min(47, n));
    for (const {el, ctx, column, detail} of cells) {
      const sx = column * scene.tile + (detail ? scene.detailX : 0);
      const sy = detail ? scene.fullHeight : 0;
      ctx.drawImage(source, sx, sy, el.width, el.height, 0, 0, el.width, el.height);
    }
    const [x, y] = scene.origins[f];
    for (const box of boxes) {
      box.style.left = 100 * x / scene.w + '%';
      box.style.top = 100 * y / scene.h + '%';
    }
    scrub.value = f;
    scrub.setAttribute('aria-valuetext', 'Frame ' + (f + 1) + ' of 48');
    output.textContent = 'Frame ' + String(f + 1).padStart(2, '0') + ' / 48';
    timeline.style.setProperty('--pct', 100 * f / 47 + '%');
    table.dataset.frame = f;
  }

  function displayPlay() {
    const playing = playingWanted && (holding || (!!video && !video.paused));
    toggle.dataset.playing = String(playing);
    toggle.setAttribute('aria-label', playing ? 'Pause comparison' : 'Play comparison');
    toggle.title = toggle.getAttribute('aria-label');
  }

  function clearHold() {
    clearTimeout(holdTimer);
    holdTimer = null;
    holding = false;
    timeline.removeAttribute('data-holding');
  }

  function holdAtMarker(current) {
    markerSeen = true;
    lastPlayedFrame = scene.ref;
    holding = true;
    current.pause();
    // Seek inside the reference sample, even when a busy browser skipped it.
    // The dwell begins when seeked confirms that all six panels can draw it.
    current.currentTime = (scene.ref + .15) / 10;
    displayPlay();
  }

  function applyMotion() {
    if (!video || video.error) return;
    const current = video;
    if (playingWanted && onScreen && !document.hidden && !holding) {
      if (!markerSeen && scene.ref === 0 && current.readyState >= 2 && current.currentTime < .1) {
        holdAtMarker(current);
        return;
      }
      current.play().catch(err => {
        if (current !== video || err.name === 'AbortError') return;
        playingWanted = false;
        displayPlay();
      });
    } else {
      current.pause();
    }
  }

  function select(name) {
    if (name === slug && video && !video.error) return;
    clearHold();
    markerSeen = false;
    lastPlayedFrame = -1;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
    slug = name;
    scene = scenes[name];
    const current = document.createElement('video');
    video = current;
    current.id = 'normal-master';
    current.disablePictureInPicture = true;
    current.muted = true;
    current.playsInline = true;
    current.loop = true;
    current.preload = 'auto';
    current.setAttribute('aria-hidden','true');
    current.tabIndex = -1;
    mount.prepend(current);
    toggle.disabled = scrub.disabled = true;
    table.setAttribute('aria-busy', 'true');
    table.setAttribute('aria-label', scene.label + ' surface-normal video comparison');
    table.dataset.scene = name;
    delete table.dataset.frame;
    timeline.style.setProperty('--mark', 100 * scene.ref / (scene.origins.length - 1) + '%');
    markerDescription.textContent = 'Playback pauses briefly at frame ' + (scene.ref + 1) + ', shown in the paper.';
    table.style.setProperty('--full-aspect', scene.w / scene.h);
    table.style.setProperty('--full-fit', 100 * Math.min(1, (scene.w / scene.h) / (16 / 9)) + '%');
    table.style.setProperty('--detail-aspect', scene.cw / scene.ch);
    table.style.setProperty('--atlas-height', ((scene.fullHeight + scene.ch + scene.ch % 2) / scene.fullHeight * 100) + '%');
    for (const cell of cells) {
      cell.el.width = cell.detail ? scene.cw : scene.tile;
      cell.el.height = cell.detail ? scene.ch : scene.fullHeight;
    }
    for (const box of boxes) {
      box.style.width = 100 * scene.cw / scene.w + '%';
      box.style.height = 100 * scene.ch / scene.h + '%';
    }
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.normalScene === name));
    status.textContent = '';
    const poster = new Image();
    poster.onload = () => {
      if (current === video && current.readyState < 2) draw(poster, 0);
    };
    const assetPath = 'assets/surface-normals/' + name + '/';
    poster.src = assetPath + 'poster.webp';
    current.poster = poster.src;
    function renderTime(t, playback = false) {
      if (current !== video || current.readyState < 2 || current.seeking || holding) return;
      const f = Math.min(scene.origins.length - 1, Math.floor(t * 10 + .0001));
      if (playback && playingWanted && !current.paused && onScreen && !document.hidden) {
        if (f < lastPlayedFrame - 1) markerSeen = false;
        lastPlayedFrame = f;
        if (!markerSeen && f >= scene.ref) {
          holdAtMarker(current);
          return;
        }
      }
      draw(current, f);
    }
    current.addEventListener('loadedmetadata', () => {
      if (current === video) toggle.disabled = scrub.disabled = false;
    });
    current.addEventListener('loadeddata', () => {
      if (current !== video) return;
      renderTime(current.currentTime);
      table.removeAttribute('aria-busy');
      applyMotion();
    });
    current.addEventListener('seeked', () => {
      if (current !== video || current.seeking) return;
      if (!holding) {
        renderTime(current.currentTime, true);
        return;
      }
      draw(current, scene.ref);
      timeline.setAttribute('data-holding', '');
      if (holdTimer !== null) return;
      holdTimer = setTimeout(() => {
        if (current !== video || !holding) return;
        clearHold();
        applyMotion();
        displayPlay();
      }, holdMilliseconds);
    });
    current.addEventListener('play', displayPlay);
    current.addEventListener('pause', displayPlay);
    current.addEventListener('error', () => {
      if (current !== video) return;
      clearHold();
      table.removeAttribute('aria-busy');
      toggle.disabled = scrub.disabled = true;
      displayPlay();
      status.textContent = 'The comparison video could not load. Select the scene again to retry.';
    });
    if ('requestVideoFrameCallback' in current) {
      function frame(now, info) {
        if (current !== video) return;
        renderTime(info.mediaTime, true);
        current.requestVideoFrameCallback(frame);
      }
      current.requestVideoFrameCallback(frame);
    } else {
      function tick() {
        if (current !== video) return;
        if (!current.paused && !current.seeking) renderTime(current.currentTime, true);
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }
    current.src = assetPath + 'comparison.mp4';
    displayPlay();
    applyMotion();
  }

  function seekFrame(f) {
    playingWanted = false;
    clearHold();
    markerSeen = f >= scene.ref;
    lastPlayedFrame = f;
    video.pause();
    video.currentTime = (f + .20) / 10;
    displayPlay();
  }
  for (const b of buttons) b.addEventListener('click', () => select(b.dataset.normalScene));
  toggle.addEventListener('click', () => {
    playingWanted = !holding && video.paused;
    clearHold();
    applyMotion();
    displayPlay();
  });
  scrub.addEventListener('input', () => seekFrame(Number(scrub.value)));
  const firstScene = buttons.find(button => button.getAttribute('aria-pressed') === 'true').dataset.normalScene;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      onScreen = entries[entries.length - 1].isIntersecting;
      if (onScreen && !video) select(firstScene);
      else applyMotion();
    }).observe(table);
  } else {
    select(firstScene);
  }
  document.addEventListener('visibilitychange', applyMotion);
})();
