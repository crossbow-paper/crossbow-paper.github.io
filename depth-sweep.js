'use strict';
(() => {
  function attach({slider, button, stage, render}) {
    if (!slider || !button || !stage) return null;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const travel = 3300, hold = 650, halfCycle = travel + hold;
    let available = false, visible = !('IntersectionObserver' in window);
    let enabled = !motion.matches, userSet = false;
    let phase = travel / 2, request = 0, last = null, lastPaint = -Infinity;

    function tick(now) {
      if (last !== null) phase = (phase + Math.min(now - last, 140)) % (2 * halfCycle);
      last = now;
      if (now - lastPaint >= 1000 / 40) {
        // Each end briefly shows a complete prediction. Cosine easing slows
        // the divider as it approaches the hold and accelerates it on return.
        const t = Math.min(1, (phase % halfCycle) / travel);
        const progress = (1 - Math.cos(Math.PI * t)) / 2;
        const value = 100 * (phase < halfCycle ? 1 - progress : progress);
        const previous = slider.value;
        slider.value = String(value);
        if (slider.value !== previous) render();
        lastPaint = now;
      }
      request = requestAnimationFrame(tick);
    }
    function sync() {
      button.disabled = !available;
      button.setAttribute('aria-pressed', String(enabled && available));
      button.title = !available ? 'Available in the depth comparison' :
        (enabled ? 'Stop automatic depth sweep' : 'Start automatic depth sweep');
      const active = enabled && available && visible && !document.hidden;
      if (active && !request) {
        last = null;
        lastPaint = -Infinity;
        request = requestAnimationFrame(tick);
      } else if (!active && request) {
        cancelAnimationFrame(request);
        request = 0;
      }
    }
    function manual() {
      userSet = true;
      if (enabled) { enabled = false; sync(); }
    }
    button.addEventListener('click', () => {
      userSet = true;
      enabled = !enabled;
      if (enabled) {
        // Continue from the reader's current split without jumping to center.
        const fraction = Math.min(1, Math.max(0, slider.valueAsNumber / 100));
        const ascending = phase >= halfCycle;
        const t = Math.acos(ascending ? 1 - 2 * fraction : 2 * fraction - 1) / Math.PI;
        phase = (ascending ? halfCycle : 0) + t * travel;
      }
      sync();
    });
    slider.addEventListener('pointerdown', manual, {passive: true});
    slider.addEventListener('focus', manual);
    slider.addEventListener('input', manual);
    slider.addEventListener('keydown', event => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) manual();
    });
    function motionChanged() {
      if (motion.matches) enabled = false;
      else if (!userSet) enabled = true;
      sync();
    }
    if (motion.addEventListener) motion.addEventListener('change', motionChanged);
    else motion.addListener?.(motionChanged);
    document.addEventListener('visibilitychange', sync);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(entries => {
        visible = entries[entries.length - 1].isIntersecting;
        sync();
      }).observe(stage);
    }
    sync();
    return {
      setAvailable(on) {
        if (available === on) return;
        available = on;
        sync();
      }
    };
  }
  window.CrossbowDepthSweep = {attach};
})();
