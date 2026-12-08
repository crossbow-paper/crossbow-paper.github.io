(() => {
  'use strict';

  for (const figure of document.querySelectorAll('[data-architecture-motion]')) {
    const stage = figure.querySelector('.architecture-figure');
    const plates = figure.querySelector('[data-architecture-plates]');
    const input = plates.querySelector('[data-plate="input"]');
    const pointMap = plates.querySelector('[data-plate="pointmap"]');
    const videos = [input, pointMap];
    if (!videos.every(video => video.canPlayType('video/mp4'))) continue;

    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    let state = 'idle', generation = 0, frameRequest = 0, sources;

    async function prepareVideo(video) {
      const url = new URL(video.dataset.src, document.baseURI);
      let source = url.href;
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        // Complete local clips also support seeking on servers without byte ranges.
        const response = await fetch(url);
        if (!response.ok) throw new Error('The architecture clip could not load.');
        source = URL.createObjectURL(await response.blob());
      }
      video.muted = true;
      video.preload = 'auto';
      video.src = source;
    }

    function pausePair() {
      generation++;
      state = 'idle';
      cancelAnimationFrame(frameRequest);
      for (const video of videos) video.pause();
      pointMap.playbackRate = 1;
      if (pointMap.readyState >= 1 && input.readyState >= 1 && Math.abs(pointMap.currentTime - input.currentTime) > 0.0005) {
        pointMap.currentTime = input.currentTime;
      }
    }

    function showStill() {
      pausePair();
      state = 'failed';
      plates.hidden = true;
    }

    function synchronizeFrame() {
      if (state !== 'playing') return;
      let difference = input.currentTime - pointMap.currentTime;
      if (input.duration > 0) {
        // The first and last timestamps meet at the same loop boundary.
        difference -= input.duration * Math.round(difference / input.duration);
      }
      if (Math.abs(difference) > 1 / 30 && pointMap.readyState >= 1) {
        state = 'aligning';
        input.pause();
        pointMap.pause();
        pointMap.playbackRate = 1;
        pointMap.currentTime = input.currentTime;
        return;
      }
      if (!pointMap.seeking && videos.every(video => video.readyState >= 2)) {
        // Hysteresis avoids continually changing rates at the edge of tolerance.
        let rate = pointMap.playbackRate;
        if (difference > 0.008) rate = 1.025;
        else if (difference < -0.008) rate = 0.975;
        else if (Math.abs(difference) < 0.003) rate = 1;
        if (pointMap.playbackRate !== rate) pointMap.playbackRate = rate;
        plates.removeAttribute('data-pending');
      }
      frameRequest = requestAnimationFrame(synchronizeFrame);
    }

    function updatePlayback() {
      if (state === 'failed') return;
      if (preference.matches || !visible || document.hidden) {
        if (state !== 'idle') pausePair();
        return;
      }
      if (state === 'starting' || state === 'playing' || state === 'aligning') return;
      if (state === 'buffering' && videos.some(video => video.readyState < 3)) return;
      if (plates.hidden) {
        plates.setAttribute('data-pending', '');
        plates.hidden = false;
      }
      state = 'starting';
      const attempt = ++generation;
      if (!sources) sources = Promise.all(videos.map(prepareVideo));
      sources.then(() => {
        if (attempt !== generation) return;
        return Promise.all(videos.map(video => video.play()));
      }).then(() => {
        if (attempt !== generation) return;
        state = 'playing';
        synchronizeFrame();
      }).catch(() => {
        if (attempt === generation) showStill();
      });
    }

    pointMap.addEventListener('seeked', () => {
      if (state !== 'aligning' || pointMap.seeking) return;
      state = 'idle';
      updatePlayback();
    });
    for (const video of videos) {
      video.addEventListener('error', showStill);
      video.addEventListener('waiting', () => {
        if (state !== 'playing' || video.seeking || video.readyState >= 3) return;
        pausePair();
        state = 'buffering';
      });
      video.addEventListener('canplay', () => {
        if (state === 'buffering') updatePlayback();
      });
    }
    preference.addEventListener('change', () => {
      if (preference.matches) plates.hidden = true;
      updatePlayback();
    });
    document.addEventListener('visibilitychange', updatePlayback);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(entries => {
        const entry = entries[entries.length - 1];
        visible = entry.isIntersecting && entry.intersectionRatio >= 0.05;
        updatePlayback();
      }, {threshold: [0, 0.05]}).observe(stage);
    } else {
      function measure() {
        const bounds = stage.getBoundingClientRect();
        visible = bounds.bottom > 0 && bounds.top < innerHeight;
        updatePlayback();
      }
      window.addEventListener('scroll', measure, {passive: true});
      window.addEventListener('resize', measure);
      measure();
    }
  }
})();
