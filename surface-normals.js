(() => {
  const section = document.querySelector('#surface-normals');
  const scenes = [...section.querySelectorAll('[data-normal-scene]')];
  const comparison = section.querySelector('.normal-comparison');
  const views = [...comparison.querySelectorAll('[data-normal-method]')];
  const status = section.querySelector('.normal-status');
  const methods = {input: 'RGB input', d4rt: 'D4RT surface normals', crossbow: 'CROSSBOW surface normals'};
  let selected = scenes.find(button => button.getAttribute('aria-pressed') === 'true');
  let revision = 0;

  async function showScene(scene) {
    const request = ++revision;
    status.textContent = '';
    if (selected === scene) {
      comparison.removeAttribute('aria-busy');
      return;
    }
    const {normalScene, size, box, frame} = scene.dataset;
    const label = scene.getAttribute('aria-label');
    const [width, height] = size.split(',').map(Number);
    const [x0, y0, x1, y1] = box.split(',').map(Number);
    const paths = views.map(view => `assets/surface-normals/${normalScene}/${view.dataset.normalMethod}-${view.dataset.normalView}.webp`);
    comparison.setAttribute('aria-busy', 'true');
    let images;
    try {
      images = await Promise.all(paths.map(async path => {
        const image = new Image();
        image.decoding = 'async';
        image.src = path;
        await image.decode();
        return image;
      }));
    } catch {
      if (request === revision) {
        comparison.removeAttribute('aria-busy');
        status.textContent = `The ${label} images could not load. Select the scene to try again.`;
      }
      return;
    }
    if (request !== revision) return;
    views.forEach((view, index) => {
      const image = images[index];
      const full = view.dataset.normalView === 'full';
      view.style.setProperty('--image-aspect', full ? width / height : (x1 - x0) / (y1 - y0));
      if (full) {
        const region = view.querySelector('.normal-region');
        region.style.left = `${100 * x0 / width}%`;
        region.style.top = `${100 * y0 / height}%`;
        region.style.width = `${100 * (x1 - x0) / width}%`;
        region.style.height = `${100 * (y1 - y0) / height}%`;
      }
      const description = `${label}, frame ${frame}, ${methods[view.dataset.normalMethod]}, ${full ? 'full frame' : 'matched crop'}`;
      view.href = paths[index];
      view.setAttribute('aria-label', `Open ${description}`);
      image.width = full ? width : x1 - x0;
      image.height = full ? height : y1 - y0;
      image.alt = description;
      view.querySelector('img').replaceWith(image);
    });
    comparison.setAttribute('aria-label', `${label}, frame ${frame}, surface normal comparison`);
    scenes.forEach(button => button.setAttribute('aria-pressed', String(button === scene)));
    selected = scene;
    comparison.removeAttribute('aria-busy');
  }

  scenes.forEach(scene => scene.addEventListener('click', () => showScene(scene)));
})();
