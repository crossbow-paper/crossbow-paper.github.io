const b64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in vec3 aNormal;
layout(location = 3) in float aEdge;
uniform mat4 uMVP, uMV;
uniform vec3 uCenter, uHalf;
uniform float uSizeK, uScale, uMaxSize, uNear, uFar, uInv, uHide, uDim;
uniform highp int uMode, uSplat;
uniform sampler2D uDepthLut;
out vec3 vColor;
vec3 lut(sampler2D t, float x) { return texture(t, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).rgb; }
void main() {
  if (uHide > 0.5 && aEdge > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vColor = vec3(0.0); return; }
  vec3 p = uCenter + aPos * uHalf;
  vec4 mv = uMV * vec4(p, 1.0);
  gl_Position = uMVP * vec4(p, 1.0);
  float diameter = uSizeK * length(p) * uScale / max(-mv.z, 1e-4);
  gl_PointSize = clamp(diameter * (uSplat == 1 ? 2.15 : 1.0), uSplat == 1 ? 2.0 : 1.0, uMaxSize);
  if (uMode == 1) {
    float z = max(-p.z, 1e-3);
    float x = uInv > 0.5 ? (1.0 / z - 1.0 / uFar) / (1.0 / uNear - 1.0 / uFar) : (z - uNear) / (uFar - uNear);
    vColor = lut(uDepthLut, x);
  } else if (uMode == 2) {
    vColor = aNormal;
  } else {
    vColor = aColor;
  }
  vColor = mix(vColor, vec3(1.0), uDim);
}`;
const FS = `#version 300 es
precision mediump float;
in vec3 vColor;
uniform highp int uSplat, uDepthPass;
out vec4 outColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float alpha = uSplat == 1 ? 0.98 * exp(-4.5 * r2) : 1.0;
  // Exclude almost invisible tails when writing the occluding surface.
  if (uDepthPass == 1 && alpha < 0.035) discard;
  outColor = vec4(vColor * alpha, alpha);
}`;
// Each ribbon follows consecutive, visible XYZ samples from one query.
// Neighbors determine the screen-space join; they never move the centerline.
function bindTrailJoins(viewer, starts, ends, metadata, frames) {
  const previous = new Float32Array(starts);
  const next = new Float32Array(ends);
  for (let offset = 0; offset < metadata.length; offset += 3) {
    const frame = metadata[offset], before = offset - 3, after = offset + 3;
    if (frame > 0 && metadata[before + 1]) {
      previous.set(starts.subarray(before, offset), offset);
    }
    if (frame < frames - 2 && metadata[after + 1]) {
      next.set(ends.subarray(after, after + 3), offset);
    }
  }
  viewer.buffer(5, previous, 3, viewer.gl.FLOAT, false, 1);
  viewer.buffer(6, next, 3, viewer.gl.FLOAT, false, 1);
}

const LVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec3 startPoint;
layout(location=2) in vec3 endPoint;
layout(location=3) in vec3 queryColor;
layout(location=4) in vec3 segment; // source frame, valid link, query index
layout(location=5) in vec3 previousPoint;
layout(location=6) in vec3 nextPoint;
uniform mat4 uMVP;
uniform vec2 uView;
uniform float uFrame, uTrail, uWidth, uHL, uSampleRate;
uniform highp usampler2D uTrackStart;
out vec3 tint;
out float distanceFromPath, strokeRadius, freshness, emphasis;

vec2 screenPosition(vec4 clip) {
  return (clip.xy / clip.w) * uView * 0.5;
}

vec2 joint(vec2 normal, vec2 neighborDirection) {
  float lengthPx = length(neighborDirection);
  if (lengthPx < 0.001) return normal;
  vec2 other = vec2(-neighborDirection.y, neighborDirection.x) / lengthPx;
  vec2 bisector = normal + other;
  if (dot(bisector, bisector) < 0.01) return normal;
  bisector = normalize(bisector);
  return bisector / max(dot(bisector, normal), 0.60);
}

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  distanceFromPath = 0.0;
  strokeRadius = 0.0;
  freshness = 0.0;
  emphasis = 0.0;
  tint = queryColor;
  float runStart = float(texelFetch(uTrackStart, ivec2(int(segment.z), int(uFrame)), 0).r);
  float first = max(runStart, uFrame - uTrail);
  if (segment.y < 0.5 || segment.x < first || segment.x >= uFrame) return;

  vec4 a = uMVP * vec4(startPoint, 1.0);
  vec4 b = uMVP * vec4(endPoint, 1.0);
  if (!(a.w > 0.0001 && b.w > 0.0001)) return;
  vec2 start = screenPosition(a), end = screenPosition(b);
  vec2 travel = end - start;
  float lengthPx = length(travel);
  if (!(lengthPx > 0.0001)) return;
  vec2 normal = vec2(-travel.y, travel.x) / lengthPx;
  bool atEnd = corner.x > 0.5;
  vec2 neighborStep = travel;
  if (!atEnd && segment.x > first) {
    vec4 previous = uMVP * vec4(previousPoint, 1.0);
    if (previous.w > 0.0001) neighborStep = start - screenPosition(previous);
  } else if (atEnd && segment.x + 1.0 < uFrame) {
    vec4 next = uMVP * vec4(nextPoint, 1.0);
    if (next.w > 0.0001) neighborStep = screenPosition(next) - end;
  }
  vec2 edge = joint(normal, neighborStep);
  // A subpixel trajectory should cover less ink than a long one. Evaluate
  // at the shared vertex so adjoining segments agree while the point speeds up.
  // Measure motion over the same time interval at either sampling rate.
  float stepWidth = (lengthPx + length(neighborStep)) * (uSampleRate / 7.5) / (2.0 * uWidth);
  float coverage = mix(0.15, 1.0, 1.0 - exp(-0.90 * stepWidth * stepWidth));
  freshness = clamp(1.0 - (uFrame - segment.x - corner.x) / uTrail, 0.0, 1.0);
  bool selected = abs(uHL - segment.z) < 0.5;
  emphasis = coverage * (uHL < 0.0 || selected ? 1.0 : 0.18);
  strokeRadius = uWidth * mix(0.27, 1.03, freshness) * mix(0.40, 1.45, coverage) * (selected ? 1.45 : 1.0);
  distanceFromPath = corner.y * (strokeRadius + 0.80);
  vec4 clip = atEnd ? b : a;
  clip.xy += (2.0 * distanceFromPath / uView) * edge * clip.w;
  clip.z -= 0.00001 * clip.w;
  gl_Position = clip;
}`;

const LFS = `#version 300 es
precision highp float;
in vec3 tint;
in float distanceFromPath, strokeRadius, freshness, emphasis;
out vec4 outColor;
void main() {
  float distancePx = abs(distanceFromPath);
  float aa = clamp(fwidth(distanceFromPath), 0.55, 1.35);
  float body = 1.0 - smoothstep(strokeRadius - 0.55 * aa, strokeRadius + 0.20 * aa, distancePx);
  float outer = 1.0 - smoothstep(strokeRadius + 0.05 * aa, strokeRadius + 0.80 * aa, distancePx);
  float rim = (outer - body) * 0.42;
  float fade = freshness * (2.0 - freshness) * emphasis;
  float highlight = 0.04 + 0.13 * pow(freshness, 4.0) * body;
  vec3 ink = mix(tint, vec3(1.0), highlight);
  outColor = vec4((ink * body + vec3(0.10, 0.12, 0.16) * rim) * fade, (body + rim) * fade);
}`;

// A hollow ring identifies a predicted occlusion inside the image.
const HVS = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 queryColor;
layout(location=2) in vec2 state;
uniform mat4 uMVP;
uniform float uSize, uHL;
out vec3 tint;
out float opacity;
void main() {
  tint = queryColor;
  bool selected = abs(uHL - state.y) < 0.5;
  opacity = (uHL < 0.0 || selected) ? 0.20 : 0.05;
  gl_PointSize = uSize * (selected ? 1.45 : 1.0);
  vec4 projected = uMVP * vec4(position, 1.0);
  gl_Position = state.x == 0.0 && projected.w > 0.0001 ? projected : vec4(2.0, 2.0, 2.0, 1.0);
}`;

const HFS = `#version 300 es
precision mediump float;
in vec3 tint;
in float opacity;
out vec4 outColor;
void main() {
  float r = 2.0 * length(gl_PointCoord - 0.5);
  float ring = smoothstep(0.45, 0.68, r) * (1.0 - smoothstep(0.82, 1.0, r));
  float alpha = ring * opacity;
  outColor = vec4(tint * alpha, alpha);
}`;

const M4 = {
  persp(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  lookAt(e, c, up) {
    let z = [e[0] - c[0], e[1] - c[1], e[2] - c[2]];
    let l = Math.hypot(...z); z = z.map((v) => v / l);
    let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
    l = Math.hypot(...x) || 1; x = x.map((v) => v / l);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const d = (a) => a[0] * e[0] + a[1] * e[1] + a[2] * e[2];
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -d(x), -d(y), -d(z), 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
    return o;
  },
};

// Estimate one display camera for the entire sequence from matched source pixels
// in frame zero. The reconstruction and its trajectories stay in model coordinates.
const SourceFraming = (() => {
  const median = numbers => {
    const a = numbers.sort((x, y) => x - y);
    const i = a.length >> 1;
    return a.length % 2 ? a[i] : .5 * (a[i-1] + a[i]);
  };
  function lensAxis(samples, ray, pixel, fallback) {
    let used = samples, lens = fallback;
    for (let pass = 0; pass < 4 && used.length >= 40; pass++) {
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const sample of used) {
        const x = sample[ray], y = sample[pixel];
        sx += x; sy += y; sxx += x*x; sxy += x*y;
      }
      const n = used.length, variance = sxx - sx*sx/n;
      if (variance <= 1e-9) break;
      const focal = (sxy - sx*sy/n) / variance, center = (sy - focal*sx)/n;
      if (!(focal > .05 && focal < 50 && center > -.2 && center < 1.2)) break;
      lens = [focal, center];
      const residual = p => Math.abs(focal*p[ray] + center - p[pixel]);
      const cutoff = Math.max(.001, 3 * median(used.map(residual)));
      used = samples.filter(p => residual(p) < cutoff);
    }
    return lens;
  }
  function matchForeground(profiles, sources, foreground) {
    const reference = sources.map(m => profiles.find(p => p.model === m));
    const ids = [...foreground].sort((a,b) => a-b);
    const step = Math.max(1, Math.ceil(ids.length/96));
    const landmarks = ids.filter((_,i) => i%step === 0);
    const targetRatios = [];
    const pairRatios = profiles.map(() => []);
    function span(profile, a, b) {
      const x = profile.model.cameraSamples.get(a), y = profile.model.cameraSamples.get(b);
      if (!x || !y) return NaN;
      const {focalX, focalY, aspect} = profile.lens;
      return Math.hypot((x.x-y.x)*focalX*aspect, (x.y-y.y)*focalY);
    }
    for (let i = 0; i < landmarks.length; i++) {
      const a = landmarks[i], x = sources[0].cameraSamples.get(a);
      for (let j = i+1; j < landmarks.length; j++) {
        const b = landmarks[j], y = sources[0].cameraSamples.get(b);
        const sourceSpan = Math.hypot((x.u-y.u)*reference[0].lens.aspect, x.v-y.v);
        if (sourceSpan < .12) continue;
        const spans = reference.map(p => span(p,a,b));
        if (!spans.every(value => value > 1e-5 && Number.isFinite(value))) continue;
        // The geometric mean is symmetric in the two methods.
        const sharedSpan = Math.exp(spans.reduce((sum,s) => sum+Math.log(s), 0) / spans.length);
        targetRatios.push(sourceSpan/sharedSpan);
        profiles.forEach((profile,k) => {
          const length = span(profile,a,b);
          if (length > 1e-5 && Number.isFinite(length)) pairRatios[k].push(sharedSpan/length);
        });
      }
    }
    if (targetRatios.length < 40) return;
    const targetScale = median(targetRatios);
    profiles.forEach(({model,lens},k) => {
      if (pairRatios[k].length < 40) return;
      const scale = targetScale * median(pairRatios[k]);
      lens.focalX *= scale;
      lens.focalY *= scale;
      const support = foreground.map(i => model.cameraSamples.get(i)).filter(Boolean);
      lens.centerX = median(support.map(s => s.u - lens.focalX*s.x));
      lens.centerY = median(support.map(s => s.v - lens.focalY*s.y));
    });
  }
  function apply(models) {
    const available = models.filter(model => model.cameraSamples?.size);
    if (!available.length) return;
    const pair = ['d4rt','arrow_l'].map(id => available.find(m => m.id === id)).filter(Boolean);
    const sources = pair.length ? pair : [available[0]];
    const matches = [...sources[0].cameraSamples.keys()].filter(index => sources.every(m => m.cameraSamples.has(index)));
    const inside = (s, margin) => s.u > margin && s.u < 1-margin && s.v > margin && s.v < 1-margin;
    const distributed = matches.filter(i => inside(sources[0].cameraSamples.get(i), .035));
    const central = matches.filter(i => inside(sources[0].cameraSamples.get(i), .12));
    if (central.length < 40) return;
    // A near foreground point must rank near in both reconstructions. Taking
    // the median of the same closest quarter keeps distant sky out of the orbit scale.
    const rank = new Map(central.map(index => [index, 0]));
    for (const source of sources) {
      const depths = source.cameraSamples;
      [...central].sort((a,b) => depths.get(a).depth - depths.get(b).depth)
        .forEach((index, i) => rank.set(index, Math.max(i, rank.get(index))));
    }
    const foreground = central.sort((a,b) => rank.get(a) - rank.get(b)).slice(0, Math.ceil(central.length/4));
    const profiles = available.map(model => {
      const {viewer, cameraSamples} = model;
      const anchors = distributed.map(index => cameraSamples.get(index)).filter(Boolean);
      const depths = foreground.map(index => cameraSamples.get(index)?.depth).filter(Number.isFinite);
      const D = viewer?.D || model.asset.D, aspect = D.grid[0]/D.grid[1];
      const nativeFocal = degrees => .5/Math.tan(degrees*Math.PI/360);
      const fy = nativeFocal(D.camera.fov_y), fx = D.camera.fov_x > 0 ? nativeFocal(D.camera.fov_x) : fy/aspect;
      const [focalX, centerX] = lensAxis(anchors, 'x', 'u', [fx,.5]);
      const [focalY, centerY] = lensAxis(anchors, 'y', 'v', [fy,.5]);
      return {model, depths, lens:{focalX, centerX, focalY, centerY, aspect}};
    });
    matchForeground(profiles, sources, foreground);
    for (const {model:{viewer}, depths, lens} of profiles) {
      if (!viewer) continue;
      viewer.sourceCamera = lens;
      if (depths.length >= 20) viewer.d0 = median(depths);
      viewer.reset();
    }
  }
  return {apply};
})();

class Viewer {
  // opts: stat (element for the status pill), dim (wash the cloud out towards
  // white, 0-1), yaw / pitch (initial view around the pivot, radians), zoom
  // (initial distance / median depth), amp (auto-orbit amplitude), size (point
  // size).
  constructor(canvas, D, opts = {}) {
    this.c = canvas;
    this.D = D;
    const gl = canvas.getContext('webgl2', {antialias: true, alpha: true, premultipliedAlpha: true});
    if (!gl) throw new Error('WebGL 2 is not available in this browser.');
    this.gl = gl;
    this.events = new AbortController();
    this.resources = {buffers: [], arrays: [], programs: [], textures: []};
    this.pointStyle = opts.pointStyle || 'splats';
    this.sortCache = null;
    this.mode = 'frame';
    this.color = 0;
    this.hide = true;
    this.size = opts.size || 1.6;
    this.dim = opts.dim || 0;
    this.yaw0 = opts.yaw || 0;
    this.pitch0 = opts.pitch || 0;
    this.zoom0 = opts.zoom || 1;
    this.amp = opts.amp || 1;
    this.statEl = opts.stat || null;
    this.showCloud = true;
    this.trk = null;
    this.frameRate = D.fps || 7.5;
    this.trail = Math.max(1, Math.round(this.frameRate * 1.6));
    this.occ = false;
    this.trackLimit = Infinity;
    this.hl = -1;
    this.frame = 0;
    this.ready = false;
    this.visible = true;
    this.fov = D.camera.fov_y * Math.PI / 180;
    this.d0 = Math.max(D.camera.pivot, 1e-3);
    const P = D.points;
    this.extent = Math.hypot(...P.center) + Math.hypot(...P.half);
    this.prog = this.program(VS, FS);
    this.u = this.uniforms(this.prog, ['uMVP', 'uMV', 'uCenter', 'uHalf', 'uSizeK', 'uScale', 'uMaxSize', 'uNear', 'uFar', 'uInv', 'uHide', 'uDim', 'uMode', 'uDepthLut', 'uSplat', 'uDepthPass']);
    this.texDepth = this.lut(b64(D.depth_vis.lut));
    this.maxSize = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 64;
    this.vao = this.vertexArray();
    this.splatIndexBuffer = gl.createBuffer();
    this.resources.buffers.push(this.splatIndexBuffer);
    this.autoWanted = true;
    this.reset();
    this.bind();
    requestAnimationFrame((x) => this.spin(x));
    this.resizeObserver = new ResizeObserver(() => this.request()); this.resizeObserver.observe(canvas);
    // Only draw while on screen.
    this.intersectionObserver = new IntersectionObserver((es) => {
      this.visible = es[es.length - 1].isIntersecting;
      if (this.visible) this.request();
    }); this.intersectionObserver.observe(canvas);
  }
  program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    const shaders = [sh(gl.VERTEX_SHADER, vs), sh(gl.FRAGMENT_SHADER, fs)];
    for (const shader of shaders) gl.attachShader(p, shader);
    gl.linkProgram(p);
    for (const shader of shaders) gl.deleteShader(shader);
    this.resources.programs.push(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }
  uniforms(prog, names) {
    const u = {};
    for (const n of names) u[n] = this.gl.getUniformLocation(prog, n);
    return u;
  }
  lut(bytes) {
    const gl = this.gl, t = gl.createTexture();
    this.resources.textures.push(t);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  vertexArray() {
    const array = this.gl.createVertexArray();
    this.resources.arrays.push(array);
    return array;
  }
  buffer(loc, arr, size, type, norm, divisor = 0) {
    const gl = this.gl, b = gl.createBuffer();
    this.resources.buffers.push(b);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, type, norm, 0, 0);
    gl.vertexAttribDivisor(loc, divisor);
  }
  setData(bytes) {
    const gl = this.gl, n = this.D.points.count;
    this.floatPositions = this.D.points.encoding === 'float32_rgb_edge';
    const rgbStart = this.floatPositions ? 12 : 6, edgeStart = this.floatPositions ? 15 : 12;
    const edge = bytes.subarray(edgeStart * n, (edgeStart + 1) * n);
    gl.bindVertexArray(this.vao);
    if (this.floatPositions) {
      this.positions = new Float32Array(bytes.buffer, bytes.byteOffset, 3 * n);
      this.buffer(0, this.positions, 3, gl.FLOAT, false);
    } else {
      const encoded = new Int16Array(bytes.buffer, bytes.byteOffset, 3 * n);
      this.buffer(0, encoded, 3, gl.SHORT, true);
      const {center, half} = this.D.points;
      this.positions = Float32Array.from(encoded, (v, i) => center[i % 3] + Math.max(-1, v / 32767) * half[i % 3]);
    }
    this.sortCache = null;
    this.buffer(1, bytes.subarray(rgbStart * n, (rgbStart + 3) * n), 3, gl.UNSIGNED_BYTE, true);
    if (this.floatPositions) { gl.disableVertexAttribArray(2); gl.vertexAttrib3f(2, .5, .5, .5); }
    else this.buffer(2, bytes.subarray(9 * n, 12 * n), 3, gl.UNSIGNED_BYTE, true);
    this.buffer(3, edge, 1, gl.UNSIGNED_BYTE, false);
    gl.bindVertexArray(null);
    // Visible points per frame with and without the depth-edge points.
    const P = this.D.points;
    this.edgeCounts = P.frame_offsets.map((o, f) => {
      let k = 0;
      for (let i = o, e = o + P.frame_counts[f]; i < e; i++) k += edge[i];
      return k;
    });
    this.ready = true;
    this.request();
  }
  setTracks(d) {
    // d: N tracks of T frames; xyz (N * T * 3, OpenGL axes), vis (N * T),
    // rgb (N * 3).
    const gl = this.gl, N = d.N, T = d.T, segs = N * Math.max(0, T - 1);
    if (!this.lprog) {
      this.lprog = this.program(LVS, LFS);
      this.hprog = this.program(HVS, HFS);
      this.lu = this.uniforms(this.lprog, ['uMVP', 'uView', 'uFrame', 'uTrail', 'uWidth', 'uHL', 'uTrackStart', 'uSampleRate']);
      this.hu = this.uniforms(this.hprog, ['uMVP', 'uSize', 'uHL']);
    }
    const A = new Float32Array(segs * 3), B = new Float32Array(segs * 3);
    const M = new Float32Array(segs * 3), C = new Uint8Array(segs * 3);
    let s = 0;
    for (let i = 0; i < N; i++) {
      for (let t = 0; t < T - 1; t++, s++) {
        const a = (i * T + t) * 3;
        for (let j = 0; j < 3; j++) {
          A[s * 3 + j] = d.xyz[a + j];
          B[s * 3 + j] = d.xyz[a + 3 + j];
          C[s * 3 + j] = d.rgb[i * 3 + j];
        }
        M[s * 3] = t;
        M[s * 3 + 1] = d.vis[i * T + t] && d.vis[i * T + t + 1] && (!d.links || d.links[i*T+t+1]) ? 1 : 0;
        M[s * 3 + 2] = i;
      }
    }
    const lvao = this.vertexArray();
    gl.bindVertexArray(lvao);
    this.buffer(0, new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]), 2, gl.FLOAT, false);
    this.buffer(1, A, 3, gl.FLOAT, false, 1);
    this.buffer(2, B, 3, gl.FLOAT, false, 1);
    this.buffer(3, C, 3, gl.UNSIGNED_BYTE, true, 1);
    this.buffer(4, M, 3, gl.FLOAT, false, 1);
    bindTrailJoins(this, A, B, M, T);
    const HP = new Float32Array(N * T * 3), HC = new Uint8Array(N * T * 3), HM = new Float32Array(N * T * 2);
    for (let t = 0; t < T; t++) {
      for (let i = 0; i < N; i++) {
        const o = t * N + i, a = (i * T + t) * 3;
        for (let j = 0; j < 3; j++) {
          HP[o * 3 + j] = d.xyz[a + j];
          HC[o * 3 + j] = d.rgb[i * 3 + j];
        }
        const sample=i*T+t,x=d.xy?.[sample*2],y=d.xy?.[sample*2+1];
        const inImage=d.imageMask ? (d.imageMask[sample>>3] >> (sample&7)) & 1
                                  : !d.xy || (Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=1&&y>=0&&y<=1);
        const finite=Number.isFinite(d.xyz[a])&&Number.isFinite(d.xyz[a+1])&&Number.isFinite(d.xyz[a+2]);
        HM[o * 2] = inImage&&finite?d.vis[sample]:-1;
        HM[o * 2 + 1] = i;
      }
    }
    const hvao = this.vertexArray();
    gl.bindVertexArray(hvao);
    this.buffer(0, HP, 3, gl.FLOAT, false);
    this.buffer(1, HC, 3, gl.UNSIGNED_BYTE, true);
    this.buffer(2, HM, 2, gl.FLOAT, false);
    gl.bindVertexArray(null);
    // Earliest frame in the current uninterrupted visible run. An occluded
    // track starts after the current frame, hiding its entire historical trail.
    const starts = new Uint8Array(N*T);
    for(let i=0;i<N;i++) {
      let start=0;
      for(let t=0;t<T;t++) {
        if(!d.vis[i*T+t])start=t+1;
        else if(t===0 || !d.vis[i*T+t-1] || (d.links && !d.links[i*T+t]))start=t;
        starts[t*N+i]=start;
      }
    }
    const startTexture=gl.createTexture();
    this.resources.textures.push(startTexture);
    gl.bindTexture(gl.TEXTURE_2D,startTexture);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8UI,N,T,0,gl.RED_INTEGER,gl.UNSIGNED_BYTE,starts);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    this.trk = {N, T, segs, lvao, hvao, startTexture, starts};
    this.request();
  }
  reset() {
    // The first frame's camera (or the `yaw` / `pitch` view around the pivot
    // depth), orbiting gently when auto orbit is on.
    this.yaw = this.yaw0;
    this.pitch = this.pitch0;
    // Preserve the source optical center. The common margin is applied in the
    // lens so a distant background cannot shrink a subject in just one method.
    this.dist = this.d0 * (this.sourceCamera ? 1 : this.zoom0);
    this.pivot = [0, 0, -this.d0];
    if (this.autoWanted) this.setAuto(true);
    this.request();
  }
  setAuto(on) {
    this.auto = on;
    this.baseYaw = this.yaw;
    this.basePitch = this.pitch;
    this.autoStart = performance.now();
    if (this.onAuto) this.onAuto(on);
  }
  spin(ts) {
    if(this.disposed)return;
    if (this.auto && (this.ready || this.trk) && this.visible) {
      const t = (ts - this.autoStart) / 1000;
      this.yaw = this.baseYaw + 0.16 * this.amp * Math.sin(t * 0.7);
      this.pitch = this.basePitch + 0.05 * this.amp * Math.sin(t * 1.4);
      this.draw();
    }
    requestAnimationFrame((x) => this.spin(x));
  }
  eye() {
    const cp = Math.cos(this.pitch);
    return [this.pivot[0] + this.dist * Math.sin(this.yaw) * cp,
            this.pivot[1] + this.dist * Math.sin(this.pitch),
            this.pivot[2] + this.dist * Math.cos(this.yaw) * cp];
  }
  projection(aspect, near, far) {
    const matrix = M4.persp(this.fov, aspect, near, far), source = this.sourceCamera;
    if (!source) return matrix;
    const sx = Math.min(1, source.aspect/aspect) / this.zoom0;
    const sy = Math.min(1, aspect/source.aspect) / this.zoom0;
    matrix[0] = 2*source.focalX*sx;
    matrix[5] = 2*source.focalY*sy;
    matrix[8] = (1-2*source.centerX)*sx;
    matrix[9] = (2*source.centerY-1)*sy;
    return matrix;
  }
  bind() {
    const c = this.c, ptrs = new Map();
    const on = (name, callback, options = {}) =>
      c.addEventListener(name, callback, {...options, signal: this.events.signal});
    let pan = false;
    on('contextmenu', (e) => e.preventDefault());
    on('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      pan = e.button === 1 || e.button === 2 || e.shiftKey;
      c.classList.add('drag');
      if (this.auto) this.setAuto(false);
    });
    on('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (this.pinch) this.zoom(this.pinch / d);
        this.pinch = d;
        return;
      }
      const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
      if (pan) this.pan(dx, dy); else this.orbit(dx, dy);
    });
    const up = (e) => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) this.pinch = null;
      if (!ptrs.size) c.classList.remove('drag');
    };
    on('pointerup', up);
    on('pointercancel', up);
    on('wheel', (e) => {
      e.preventDefault();
      if (this.auto) this.setAuto(false);
      this.zoom(Math.exp(e.deltaY * 0.0012));
    }, {passive: false});
    on('dblclick', () => this.reset());
  }
  orbit(dx, dy) {
    this.yaw -= dx * 0.005;
    this.pitch = clamp(this.pitch + dy * 0.005, -1.45, 1.45);
    this.request();
  }
  pan(dx, dy) {
    const V = this.V;
    if (!V) return;
    const width = Math.max(1, this.c.clientWidth), height = Math.max(1, this.c.clientHeight);
    const projection = this.projection(width/height, .1, 100);
    const right = -dx*2*this.dist/(projection[0]*width), up = dy*2*this.dist/(projection[5]*height);
    for (let i = 0; i < 3; i++) this.pivot[i] += V[i*4]*right + V[i*4+1]*up;
    this.request();
  }
  zoom(f) {
    this.dist = clamp(this.dist * f, this.d0 * 0.02, this.d0 * 60);
    this.request();
  }
  copyCameraFrom(source) {
    this.yaw = source.yaw;
    this.pitch = source.pitch;
    this.dist = (source.dist/source.d0) * this.d0;
    this.pivot = source.pivot.map(value => (value/source.d0) * this.d0);
    this.request();
  }
  setFrame(f) { this.frame = f; if (this.mode === 'frame' || (this.trk && this.showTracks !== false)) this.request(); }
  request() {
    if(this.disposed)return;
    if (this.pending || !this.visible) return;
    this.pending = true;
    requestAnimationFrame(() => this.draw());
  }
  // Order screen-space Gaussian footprints back-to-front by the depth of their
  // predicted XYZ centers. Translation and camera zoom cannot change that order.
  orderSplats(first, count) {
    const gl = this.gl, v = this.V;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.splatIndexBuffer);
    const last = this.sortCache;
    if (last && last.first === first && last.count === count &&
        last.x === v[2] && last.y === v[6] && last.z === v[10]) return;
    this.sortCache = {first, count, x: v[2], y: v[6], z: v[10]};
    if (!this.sortWork || this.sortWork.a.length < count) {
      const floats = new Float32Array(count);
      this.sortWork = {floats, keys: new Uint32Array(floats.buffer),
        a: new Uint32Array(count), b: new Uint32Array(count), buckets: new Uint32Array(2048)};
    }
    const {floats, keys, a, b, buckets} = this.sortWork;
    const positions = this.positions;
    for (let i = 0, j = first * 3; i < count; i++, j += 3) {
      floats[i] = v[2] * positions[j] + v[6] * positions[j + 1] + v[10] * positions[j + 2];
      // Map signed IEEE floats to monotonically increasing unsigned keys.
      const bits = keys[i];
      keys[i] = bits ^ ((bits & 0x80000000) ? 0xffffffff : 0x80000000);
      a[i] = i;
    }
    let source = a, target = b;
    for (const shift of [0, 11, 22]) {
      buckets.fill(0);
      for (let i = 0; i < count; i++) buckets[(keys[source[i]] >>> shift) & 2047]++;
      let offset = 0;
      for (let j = 0; j < buckets.length; j++) {
        const size = buckets[j]; buckets[j] = offset; offset += size;
      }
      for (let i = 0; i < count; i++) {
        const index = source[i], bucket = (keys[index] >>> shift) & 2047;
        target[buckets[bucket]++] = index;
      }
      [source, target] = [target, source];
    }
    if (first) for (let i = 0; i < count; i++) source[i] += first;
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, source.subarray(0, count), gl.DYNAMIC_DRAW);
  }
  dispose({loseContext = false} = {}) {
    if (this.disposed) return;
    this.disposed = true;
    this.events.abort();
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    const gl = this.gl, resources = this.resources;
    gl.bindVertexArray(null); gl.useProgram(null);
    for (const v of resources.arrays) gl.deleteVertexArray(v);
    for (const b of resources.buffers) gl.deleteBuffer(b);
    for (const t of resources.textures) gl.deleteTexture(t);
    for (const p of resources.programs) gl.deleteProgram(p);
    this.positions = this.sortWork = this.trk = null;
    if (loseContext) gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  draw() {
    if(this.disposed)return;
    this.pending = false;
    const gl = this.gl, c = this.c, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(c.clientWidth * dpr)), H = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.ready && !this.trk) return;
    const D = this.D, P = D.points, dv = D.depth_vis;
    this.V = M4.lookAt(this.eye(), this.pivot, [0, 1, 0]);
    const near = Math.max(this.d0 * 0.004, 1e-3), far = (this.dist + this.extent) * 4 + 1;
    const projection = this.projection(W/H, near, far);
    const mvp = M4.mul(projection, this.V);
    let shown = 0;
    if (this.ready && this.showCloud) {
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(this.prog);
      gl.uniformMatrix4fv(this.u.uMVP, false, mvp);
      gl.uniformMatrix4fv(this.u.uMV, false, this.V);
      gl.uniform3fv(this.u.uCenter, this.floatPositions ? [0, 0, 0] : P.center);
      gl.uniform3fv(this.u.uHalf, this.floatPositions ? [1, 1, 1] : P.half);
      gl.uniform1f(this.u.uSizeK, P.size_k * this.size);
      gl.uniform1f(this.u.uScale, H * projection[5] / 2);
      gl.uniform1f(this.u.uMaxSize, Math.min(this.maxSize, 48 * dpr));
      gl.uniform1f(this.u.uNear, dv.near);
      gl.uniform1f(this.u.uFar, dv.far);
      gl.uniform1f(this.u.uInv, dv.inverse ? 1 : 0);
      gl.uniform1f(this.u.uHide, this.hide ? 1 : 0);
      gl.uniform1f(this.u.uDim, this.dim);
      gl.uniform1i(this.u.uMode, this.color);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texDepth);
      gl.uniform1i(this.u.uDepthLut, 0);
      gl.bindVertexArray(this.vao);
      const single = this.mode === 'frame';
      const first = single ? P.frame_offsets[this.frame] : 0;
      const count = single ? P.frame_counts[this.frame] : P.count;
      const splats = this.pointStyle === 'splats';
      gl.uniform1i(this.u.uSplat, splats ? 1 : 0);
      gl.uniform1i(this.u.uDepthPass, 0);
      if (splats) {
        // Visible cloud coverage occludes the original 3D ribbons and rings.
        if (this.trk && this.showTracks !== false) {
          gl.colorMask(false, false, false, false);
          gl.uniform1i(this.u.uDepthPass, 1);
          gl.drawArrays(gl.POINTS, first, count);
          gl.colorMask(true, true, true, true);
          gl.uniform1i(this.u.uDepthPass, 0);
        }
        this.orderSplats(first, count);
        gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawElements(gl.POINTS, count, gl.UNSIGNED_INT, 0);
        gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
      } else {
        gl.drawArrays(gl.POINTS, first, count);
      }
      shown = count - (this.hide ? (single ? this.edgeCounts[this.frame] : this.edgeCounts.reduce((a,b) => a+b,0)) : 0);
      gl.bindVertexArray(null);
    }
    if (this.trk && this.showTracks !== false) this.drawTracks(mvp, W, H, dpr);
    if (this.statEl) {
      const tracking = this.trk && this.showTracks !== false;
      const scope = this.mode === 'frame' ? `frame ${this.frame + 1}` : `all ${this.D.num_frames} frames`;
      this.statEl.textContent = `${shown.toLocaleString()} points · ${scope}`
        + (tracking ? ` · ${Math.min(this.trk.N,this.trackLimit).toLocaleString()} tracks` : '');
    }
  }
  drawTracks(mvp, W, H, dpr) {
    // Trails and occlusion rings both use the depth written by the point cloud.
    const gl = this.gl, k = this.trk;
    const count=Math.min(k.N,this.trackLimit);
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (k.segs) {
      gl.useProgram(this.lprog);
      gl.uniformMatrix4fv(this.lu.uMVP, false, mvp);
      gl.uniform2f(this.lu.uView, W, H);
      gl.uniform1f(this.lu.uFrame, this.frame);
      gl.uniform1f(this.lu.uTrail, this.trail);
      gl.uniform1f(this.lu.uSampleRate, this.frameRate);
      gl.uniform1f(this.lu.uWidth, 1.3 * dpr);
      gl.uniform1f(this.lu.uHL, this.hl);
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,k.startTexture);gl.uniform1i(this.lu.uTrackStart,1);
      gl.bindVertexArray(k.lvao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count*Math.max(0,k.T-1));
    }
    if (this.occ) {
      gl.useProgram(this.hprog);
      gl.uniformMatrix4fv(this.hu.uMVP, false, mvp);
      gl.uniform1f(this.hu.uSize, 3.8 * dpr);
      gl.uniform1f(this.hu.uHL, this.hl);
      gl.bindVertexArray(k.hvao);
      gl.drawArrays(gl.POINTS, this.frame * k.N, count);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);gl.depthFunc(gl.LESS);gl.activeTexture(gl.TEXTURE0);
  }
}

