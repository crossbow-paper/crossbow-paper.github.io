(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const formatFrame = (n, count) => String(n + 1).padStart(2, '0') + ' / ' + count;
  const setPressed = (buttons, attribute, value) => {
    buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset[attribute] === value)));
  };
  function showPlayState(button, active, label) {
    $('use', button).setAttribute('href', active ? '#i-pause' : '#i-play');
    button.setAttribute('aria-label', (active ? 'Pause ' : 'Play ') + label);
  }
  function inView(element, changed, margin = '0px') {
    if (!('IntersectionObserver' in window)) { changed(true); return; }
    new IntersectionObserver(entries => changed(entries[entries.length - 1].isIntersecting), {rootMargin: margin}).observe(element);
  }
  const hero = $('#hero-video'), heroButton = $('#hero-toggle');
  let heroWanted = !reducedMotion.matches, heroVisible = false;
  function syncHero() {
    if (!document.hidden && heroVisible && heroWanted) hero.play().catch(() => {});
    else hero.pause();
  }
  heroButton.addEventListener('click', () => { heroWanted = hero.paused; syncHero(); });
  ['play', 'pause'].forEach(event => hero.addEventListener(event, () => showPlayState(heroButton, !hero.paused, 'running dog sequence')));
  inView(hero, visible => { heroVisible = visible; syncHero(); });

  const lab = $('#lab'), canvas = $('#depth-display'), ctx = canvas.getContext('2d');
  const screen = $('#depth-screen'), wipe = $('#wipe'), divider = $('#divide-line'), play = $('#results-play');
  const time = $('#results-time'), output = $('#results-frame'), tracks = $('#tracks');
  const geometry = $('#geometry'), sceneLoading = $('#scene-loading');
  const sceneButtons = $$('[data-scene-id]'), modes = $$('[data-mode]');
  const frameRevision = '?v=' + document.currentScript.dataset.frameRevision;
  const count = 48, fps = 15, perSheet = 4, initialFrame = 16;
  let activeScene, sceneKey, aspect, available3D = false, geometrySettled = false;
  let mode = 'depth', wanted = !reducedMotion.matches, visible = false, tracksOn = true;
  let timer = 0, nextFrameAt = 0, ticket = 0, requested = initialFrame, drawn = -1, sheet = null;
  let depthError = '', geometryMessage = '', cache = new Map(), sequence = null;
  const pair = window.CrossbowPairedViewer.mount({
    d4rt: $('#cloud-d4rt'), crossbow: $('#cloud-crossbow'),
    onLoading({scene}) {
      if (scene !== activeScene) return;
      geometrySettled = false; available3D = false; geometryMessage = '';
      updateReadiness();
    },
    onReady(info) {
      if (info.scene !== activeScene) return;
      const sameFrames = info.frames === count && info.fps === fps &&
        info.sourceFrames.every((source,i) => source === i);
      if (!sameFrames) throw new Error('The paired 3D data uses a different sequence.');
      geometrySettled = true; available3D = true; geometryMessage = '';
      pair.setFrame(drawn < 0 ? requested : drawn); pair.setTracks(tracksOn);
      $$('.cloud-poster').forEach(p => {p.hidden = true;});
      updateReadiness();
    },
    onFallback({scene,message}) { if (scene === activeScene) fallback3D(message); }
  });
  function fallback3D(message) {
    available3D = false; geometrySettled = true;
    geometryMessage = (message || 'Interactive 3D is unavailable.') + ' Both reconstructions show source frame 17.';
    $$('.cloud-poster').forEach(p => {p.hidden = false;});
    updateReadiness();
  }
  function updateStatus() {
    const playbackNote = geometryMessage && drawn >= 0 && !depthError ? 'Video playback is available.' : '';
    $('#lab-status').textContent = [geometryMessage, playbackNote, depthError].filter(Boolean).join(' ');
  }
  function updateReadiness() {
    const busy = !geometrySettled || !sequence || sequence.loading;
    geometry.inert = busy;
    geometry.setAttribute('aria-busy', String(busy));
    sceneLoading.hidden = !busy;
    tracks.disabled = busy || !available3D;
    $('#reset-camera').disabled = tracks.disabled;
    sweep?.setAvailable(!busy && mode === 'depth' && Boolean(ctx && sheet));
    updateStatus();
    schedule();
  }
  function readImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Frame unavailable.'));
      image.src = url;
    });
  }
  async function prepareSequence(index) {
    if (sequence) {
      sequence.controller.abort();
      for (const url of sequence.urls) if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    }
    const chunks = Math.ceil(count/perSheet), first = Math.floor(index/perSheet);
    const current = {controller: new AbortController(), urls: new Array(chunks), loading: true};
    const prefix = 'assets/matched/' + sceneKey + '/' + mode + '-';
    sequence = current;
    cache = new Map();
    sheet = null;
    drawn = -1;
    requested = index;
    ++ticket;
    depthError = '';
    ctx?.clearRect(0,0,canvas.width,canvas.height);
    updateReadiness();
    // Buffer the selected sequence in compressed form. Decode only the sheets used for playback.
    let offset = 0;
    async function bufferSheets() {
      const signal = current.controller.signal;
      while (!signal.aborted && offset < chunks) {
        const chunk = (first + offset++) % chunks;
        const url = prefix + chunk + '.webp' + frameRevision;
        if (location.protocol === 'file:') {
          // Browsers allow local images even when they restrict fetch() on file URLs.
          await readImage(url);
          current.urls[chunk] = url;
        } else {
          const response = await fetch(url, {signal});
          if (!response.ok) throw new Error('Frame unavailable.');
          const blob = await response.blob();
          if (!signal.aborted) current.urls[chunk] = URL.createObjectURL(blob);
        }
      }
    }
    try {
      await Promise.all(Array.from({length: 3}, bufferSheets));
      if (sequence === current) await present(index);
    } catch {
      if (sequence !== current) return;
      current.controller.abort();
      depthError = 'The frame sequence could not load. Select the scene to retry.';
      wanted = false;
    } finally {
      if (sequence === current) {
        current.loading = false;
        updateReadiness();
      }
    }
  }
  function loadSheet(chunk) {
    const group = cache;
    if (group.has(chunk)) return group.get(chunk);
    const promise = readImage(sequence.urls[chunk]).catch(error => {
      if (group.get(chunk) === promise) group.delete(chunk);
      throw error;
    });
    if (group.size >= 4) group.delete(group.keys().next().value);
    group.set(chunk,promise);
    return promise;
  }
  function paint() {
    if (!sheet || !ctx || drawn < 0) return;
    const box = screen.getBoundingClientRect(), density = Math.min(2,window.devicePixelRatio || 1);
    const w = Math.max(1,Math.round(box.width*density)), h = Math.max(1,Math.round(box.height*density));
    if (canvas.width !== w || canvas.height !== h) {canvas.width=w; canvas.height=h;}
    const sw = sheet.naturalWidth/(mode === 'depth' ? 2 : 1), sh = sheet.naturalHeight/perSheet;
    const sy = (drawn%perSheet)*sh, dw = Math.min(w,h*aspect), dh = dw/aspect, x=(w-dw)/2, y=(h-dh)/2;
    ctx.fillStyle = '#e8eaed'; ctx.fillRect(0,0,w,h);
    if (mode === 'input') {ctx.drawImage(sheet,0,sy,sw,sh,x,y,dw,dh);return;}
    ctx.drawImage(sheet,sw,sy,sw,sh,x,y,dw,dh);
    ctx.save(); ctx.beginPath(); ctx.rect(0,0,w*Number(wipe.value)/100,h); ctx.clip();
    ctx.drawImage(sheet,0,sy,sw,sh,x,y,dw,dh); ctx.restore();
  }
  async function present(index) {
    const token = ++ticket; requested = Math.max(0,Math.min(count-1,Math.round(index)));
    const target = requested, chunk = Math.floor(target/perSheet);
    try {
      const next = await loadSheet(chunk);
      if (ticket !== token) return false;
      sheet = next; drawn = target; depthError = ''; paint();
      sweep?.setAvailable(sceneLoading.hidden && mode === 'depth' && Boolean(ctx));
      pair.setFrame(target); time.value = target;
      output.textContent = 'Frame ' + formatFrame(target,count);
      output.title = 'Source frame ' + (target+1) + ' of ' + count;
      time.setAttribute('aria-valuetext',output.textContent+', '+output.title);
      lab.dataset.frame = String(target); updateStatus();
      if (wanted && visible) loadSheet((chunk+1)%(count/perSheet)).catch(() => {});
      return true;
    } catch {
      if (ticket !== token) return false;
      sheet = null; drawn = -1; ctx?.clearRect(0,0,canvas.width,canvas.height);
      sweep?.setAvailable(false);
      depthError = 'The depth frame could not load. Select the scene to retry.'; wanted = false;
      updateStatus(); return false;
    }
  }
  function schedule() {
    clearTimeout(timer); timer = 0;
    play.disabled = !sceneLoading.hidden || drawn < 0;
    time.disabled = play.disabled;
    const playing = wanted && !play.disabled && visible && !document.hidden;
    showPlayState(play,playing,'synchronized scene');
    if (!playing) { nextFrameAt = 0; return; }
    const period = 1000/fps;
    if (!nextFrameAt) nextFrameAt = performance.now() + period;
    timer = setTimeout(async () => {
      nextFrameAt = performance.now() + period;
      const advanced = await present((drawn+1)%count);
      if (advanced || depthError) schedule();
    },Math.max(0,nextFrameAt - performance.now()));
  }
  function chooseScene(button) {
    clearTimeout(timer);
    sceneKey = button.dataset.scene;
    activeScene = button.dataset.sceneId; lab.dataset.scene = sceneKey;
    aspect = Number(button.dataset.nativeWidth)/Number(button.dataset.nativeHeight);
    lab.style.setProperty('--frame-ratio',String(aspect));
    const label = button.getAttribute('aria-label') ?? button.textContent.trim();
    canvas.setAttribute('aria-label',label+' synchronized D4RT and CROSSBOW depth comparison');
    setPressed(sceneButtons,'scene',sceneKey);
    sceneLoading.style.setProperty('--scene-preview', `url("${$('img',button).src}")`);
    for (const [key,method] of [['d4rt','D4RT'],['crossbow','CROSSBOW']]) {
      const p = $('#poster-'+key);
      p.src = 'assets/orbit/'+activeScene+'-'+key+'.webp'; p.alt=method+', '+label+' at source frame 17'; p.hidden=false;
      $('#cloud-'+key).setAttribute('aria-label',method+' interactive 3D reconstruction of '+label);
    }
    time.value=initialFrame; output.textContent='Frame '+formatFrame(initialFrame,count);
    pair.setFrame(initialFrame); pair.setTracks(tracksOn);
    prepareSequence(initialFrame);
    pair.load(activeScene);
  }
  sceneButtons.forEach(button => button.addEventListener('click', () => {
    if (activeScene !== button.dataset.sceneId) { chooseScene(button); return; }
    if (!sceneLoading.hidden) return;
    if (!available3D) chooseScene(button);
    else if (depthError) prepareSequence(requested);
  }));
  modes.forEach(button => button.addEventListener('click', () => {
    if (button.dataset.mode === mode || !activeScene) return;
    mode = button.dataset.mode;
    setPressed(modes,'mode',mode); screen.dataset.input=String(mode==='input');
    $('#left-label').textContent=mode==='input'?'Input video':'D4RT';
    prepareSequence(requested);
  }));
  function drawSplit() {
    divider.style.left = wipe.value + '%';
    wipe.setAttribute('aria-valuetext', wipe.value + ' percent D4RT, ' + (100 - wipe.valueAsNumber) + ' percent CROSSBOW');
    paint();
  }
  wipe.addEventListener('input', drawSplit);
  const sweepButton = $('#wipe-auto');
  const sweep = window.CrossbowDepthSweep?.attach({slider: wipe, button: sweepButton, stage: screen, render: drawSplit});
  if (!sweep && sweepButton) sweepButton.disabled = true;
  time.addEventListener('input', () => {wanted=false;clearTimeout(timer);present(Number(time.value)).then(schedule);});
  play.addEventListener('click', () => {
    if (wanted && drawn >= 0 && requested !== drawn) { ++ticket; requested = drawn; }
    wanted = !wanted; schedule();
  });
  tracks.addEventListener('click', () => {
    tracksOn=!tracksOn; tracks.setAttribute('aria-pressed',String(tracksOn)); pair.setTracks(tracksOn);
  });
  $('#reset-camera').addEventListener('click', () => pair.reset());
  new ResizeObserver(paint).observe(screen);
  inView(lab, hit => {
    visible=hit;
    if (hit && !activeScene) chooseScene(sceneButtons[0]);
    else schedule();
  },'100px');
  const films = {
    main:{file:'crossbow-film',poster:'film-poster',chapters:[[0.0,"Opening comparison"],[13.066667,"Testing the decoder"],[49.966667,"Inside the encoder"],[66.1,"Gated refinement"],[89.533333,"Video depth"],[102.433333,"3D reconstructions"],[123.066667,"3D tracks"],[134.8,"Surface normals"],[146.133333,"Depth"],[184.533333,"Point maps"],[222.933333,"Benchmark results"],[240.1,"Training ablation"],[260.4,"Design ablations"]]},
    normals:{file:'surface-normals',poster:'surface-normals-poster',chapters:[[0,'Octopus'],[4.8,'Judo']]}
  };
  const film = $('#film-video');
  const filmStatus = $('#film-status');
  const filmRevision = new URL($('source',film).src).search;
  const filmAsset = filename => 'media/' + filename + filmRevision;
  function captionURL(name) {
    const local = window.crossbowCaptions?.[name];
    if (location.protocol === 'file:' && local) return URL.createObjectURL(new Blob([local],{type:'text/vtt'}));
    return filmAsset(name+'.en.vtt');
  }
  let activeFilm = 'main', caption = captionURL(films.main.file);
  $('track',film).src = caption;
  const filmTrack = $('track',film).track;
  const captionStrip = $('#film-captions');
  if (filmTrack && window.CSS?.supports('selector(video::cue)')) {
    function showFilmCaptions() {
      const nativeView = document.fullscreenElement === film || document.webkitFullscreenElement === film ||
        document.pictureInPictureElement === film || film.webkitDisplayingFullscreen ||
        (film.webkitPresentationMode && film.webkitPresentationMode !== 'inline');
      const below = filmTrack.mode === 'showing' && !nativeView;
      captionStrip.hidden = !below;
      film.classList.toggle('captions-below', below);
      captionStrip.textContent = below ? Array.from(filmTrack.activeCues || [], cue => cue.text.replace(/\s+/g, ' ')).join(' ') : '';
    }
    filmTrack.addEventListener('cuechange', showFilmCaptions);
    film.textTracks.addEventListener('change', showFilmCaptions);
    document.addEventListener('fullscreenchange', showFilmCaptions);
    document.addEventListener('webkitfullscreenchange', showFilmCaptions);
    for (const event of ['loadedmetadata','emptied','enterpictureinpicture','leavepictureinpicture','webkitpresentationmodechanged','webkitbeginfullscreen','webkitendfullscreen']) {
      film.addEventListener(event, showFilmCaptions);
    }
    showFilmCaptions();
  }
  const chapterBar = $('#film-chapters');
  let pendingChapter = null;
  function markChapter(time) {
    let active = chapterBar.firstElementChild;
    for (const button of chapterBar.children) {
      if (Number(button.dataset.time) > time) break;
      active = button;
    }
    if (!active || active.hasAttribute('aria-current')) return;
    chapterBar.querySelector('[aria-current]')?.removeAttribute('aria-current');
    active.setAttribute('aria-current','true');
  }
  function setChapters() {
    pendingChapter = null;
    filmStatus.textContent = '';
    const buttons = films[activeFilm].chapters.map(([time,title]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = title;
      button.dataset.time = String(time);
      button.setAttribute('aria-controls',film.id);
      button.addEventListener('click', () => seekChapter(time));
      return button;
    });
    chapterBar.replaceChildren(...buttons);
    chapterBar.hidden = false;
    markChapter(0);
  }
  setChapters();
  let seekGeneration = 0;
  const filmBlobs = new Map();
  function wholeFilm(key) {
    if (!filmBlobs.has(key)) {
      const req = fetch(filmAsset(films[key].file+'.mp4')).then(response => {
        if (!response.ok) throw new Error('Could not load the film.');
        return response.blob();
      }).then(blob => URL.createObjectURL(blob)).catch(error => { filmBlobs.delete(key); throw error; });
      filmBlobs.set(key,req);
    }
    return filmBlobs.get(key);
  }
  function seekChapter(target) {
    const key = activeFilm, generation = ++seekGeneration;
    pendingChapter = target;
    markChapter(target);
    filmStatus.textContent = '';
    const current = () => activeFilm === key && seekGeneration === generation;
    function seek() {
      if (!current()) return;
      film.currentTime = target;
      pendingChapter = null;
      filmStatus.textContent = '';
      film.play().catch(() => {});
    }
    async function ready() {
      if (!current()) return;
      const ranges = film.seekable;
      const canSeek = target === 0 || Array.from({length:ranges.length}, (_,i) => i)
        .some(i => target >= ranges.start(i) && target <= ranges.end(i));
      if (canSeek || !/^https?:$/.test(location.protocol) || film.currentSrc.startsWith('blob:')) { seek(); return; }
      // Some static servers stream MP4s without accepting byte-range requests.
      // A complete local media source makes a selected chapter seekable there too.
      filmStatus.textContent = 'Loading the selected chapter…';
      try {
        const url = await wholeFilm(key);
        if (!current()) return;
        film.addEventListener('loadedmetadata',seek,{once:true});
        film.src = url; film.load();
      } catch {
        if (current()) {
          pendingChapter = null;
          markChapter(film.currentTime);
          filmStatus.textContent = 'The chapter could not load. Select it again to retry.';
        }
      }
    }
    if (film.readyState >= 1) ready();
    else { film.addEventListener('loadedmetadata',ready,{once:true}); film.load(); }
  }
  const syncChapter = () => markChapter(pendingChapter ?? film.currentTime);
  film.addEventListener('timeupdate', syncChapter);
  film.addEventListener('seeked', syncChapter);
  $$('[data-film]').forEach(button => button.addEventListener('click', () => {
    const key = button.dataset.film; if (activeFilm === key) return;
    const resume = !film.paused, captionsOn = film.textTracks[0]?.mode === 'showing';
    const meta = films[key]; activeFilm = key; ++seekGeneration; setChapters();
    film.pause(); film.removeAttribute('src'); if (caption.startsWith('blob:')) URL.revokeObjectURL(caption); caption = captionURL(meta.file);
    film.poster = filmAsset(meta.poster+'.webp');
    for (const title of $$('[data-film-title]')) {
      title.setAttribute('aria-hidden', String(title.dataset.filmTitle !== key));
    }
    $('source',film).src = filmAsset(meta.file+'.mp4'); $('track',film).src = caption;
    setPressed($$('[data-film]'),'film',key); film.load();
    if (captionsOn && film.textTracks[0]) film.textTracks[0].mode = 'showing';
    if (resume) film.play().catch(() => {});
  }));
  inView(film, visible => { if (!visible && !film.paused) film.pause(); });
  document.addEventListener('visibilitychange', () => { syncHero(); schedule(); if (document.hidden) film.pause(); });
  const copy = $('#copy-cite');
  copy.addEventListener('click',async () => {
    const value = $('#bib').textContent;
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(value); copied = true; } catch {}
    }
    if (!copied) {
      const range = document.createRange(), sel = getSelection();
      range.selectNodeContents($('#bib')); sel.removeAllRanges(); sel.addRange(range);
      try { copied = document.execCommand('copy'); } catch {}
      if (copied) sel.removeAllRanges();
    }
    $('#copy-status').textContent = copied ? 'Citation copied.' : 'Citation selected. Copy it with your keyboard.';
    $('span',copy).textContent = copied ? 'Copied' : 'Selected';
    setTimeout(() => { $('span',copy).textContent = 'Copy'; },2200);
  });
})();
