(function () {
  "use strict";

  const data = window.PVUL_LATTICE;
  if (!data || !data.caInt16Base64) return;

  const canvas = document.getElementById("lattice-canvas");
  if (!canvas) return;

  const reducedMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Decode base64 little-endian Int16 monomer C-alpha coordinates
  function decodeMonomer(b64, scale) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    const n = (bytes.byteLength / 6) | 0;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      out[i * 3]     = view.getInt16(o,     true) * scale;
      out[i * 3 + 1] = view.getInt16(o + 2, true) * scale;
      out[i * 3 + 2] = view.getInt16(o + 4, true) * scale;
    }
    return out;
  }

  // Deterministic lightweight hash for per-dot organic variation
  function hash01(i) {
    let x = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    x = (x ^ (x >>> 16)) >>> 0;
    return x / 4294967296;
  }

  // Build p6 hexagonal S-layer lattice from the single SymProFold monomer:
  // 19 hexameric unit cells (2 concentric rings), cropped smoothly to a circle
  // so edges dissolve organically into black space.
  function buildLatticePoints() {
    const mono = decodeMonomer(data.caInt16Base64, data.scale);
    const monoCount = (mono.length / 3) | 0;

    // Sample every 3rd C-alpha for crisp, distinct floating light dots
    const stride = 3;
    const maxRadius = 525.0; // Angstroms
    const maxR2 = maxRadius * maxRadius;

    // 19 unit cells in hexagonal grid (ring 0, 1, 2)
    const cells = [];
    for (let q = -2; q <= 2; q++) {
      for (let r = -2; r <= 2; r++) {
        if (Math.abs(q + r) <= 2) cells.push([q, r]);
      }
    }

    const v1x = data.v1[0], v1y = data.v1[1];
    const v2x = data.v2[0], v2y = data.v2[1];

    // Precompute 6-fold rotation cos/sin
    const cos6 = new Float32Array(6);
    const sin6 = new Float32Array(6);
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      cos6[k] = Math.cos(a);
      sin6[k] = Math.sin(a);
    }

    // First pass: count points inside circular boundary
    let count = 0;
    for (let c = 0; c < cells.length; c++) {
      const tx = cells[c][0] * v1x + cells[c][1] * v2x;
      const ty = cells[c][0] * v1y + cells[c][1] * v2y;
      for (let k = 0; k < 6; k++) {
        const ck = cos6[k], sk = sin6[k];
        for (let i = 0; i < monoCount; i += stride) {
          const mx = mono[i * 3];
          const my = mono[i * 3 + 1];
          const x = mx * ck - my * sk + tx;
          const y = mx * sk + my * ck + ty;
          if (x * x + y * y <= maxR2) count++;
        }
      }
    }

    // Interleaved attributes: x, y, z, radialFade, seed, phase
    const positions = new Float32Array(count * 3);
    const meta = new Float32Array(count * 3); // radialFade, sizeRand, phase

    const invScale = 1.0 / maxRadius; // normalize lattice to [-1, 1]
    let idx = 0;
    for (let c = 0; c < cells.length; c++) {
      const tx = cells[c][0] * v1x + cells[c][1] * v2x;
      const ty = cells[c][0] * v1y + cells[c][1] * v2y;
      for (let k = 0; k < 6; k++) {
        const ck = cos6[k], sk = sin6[k];
        for (let i = 0; i < monoCount; i += stride) {
          const mx = mono[i * 3];
          const my = mono[i * 3 + 1];
          const mz = mono[i * 3 + 2];
          const x = mx * ck - my * sk + tx;
          const y = mx * sk + my * ck + ty;
          const r2 = x * x + y * y;
          if (r2 > maxR2) continue;

          const rNorm = Math.sqrt(r2) * invScale;
          // Smooth radial vignette from r=0.52 to r=1.0
          let t = (1.0 - rNorm) / 0.48;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const fade = t * t * (3.0 - 2.0 * t);

          const p3 = idx * 3;
          positions[p3]     = x * invScale;
          positions[p3 + 1] = y * invScale;
          positions[p3 + 2] = mz * invScale;

          meta[p3]     = fade;
          meta[p3 + 1] = hash01(idx * 3 + 1);
          meta[p3 + 2] = hash01(idx * 3 + 2) * Math.PI * 2.0;
          idx++;
        }
      }
    }

    return { positions, meta, count };
  }

  // Minimal 4x4 matrix helpers (column-major for WebGL)
  function mat4Mul(a, b) {
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        out[col * 4 + row] =
          a[row]      * b[col * 4] +
          a[4 + row]  * b[col * 4 + 1] +
          a[8 + row]  * b[col * 4 + 2] +
          a[12 + row] * b[col * 4 + 3];
      }
    }
    return out;
  }

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad * 0.5);
    const nf = 1.0 / (near - far);
    const out = new Float32Array(16);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) * nf;
    out[11] = -1;
    out[14] = 2 * far * near * nf;
    return out;
  }

  function mat4Translate(x, y, z) {
    const out = new Float32Array(16);
    out[0] = out[5] = out[10] = out[15] = 1;
    out[12] = x; out[13] = y; out[14] = z;
    return out;
  }

  function mat4RotX(a) {
    const c = Math.cos(a), s = Math.sin(a);
    const out = new Float32Array(16);
    out[0] = out[15] = 1;
    out[5] = c; out[6] = s;
    out[9] = -s; out[10] = c;
    return out;
  }

  function mat4RotY(a) {
    const c = Math.cos(a), s = Math.sin(a);
    const out = new Float32Array(16);
    out[5] = out[15] = 1;
    out[0] = c; out[2] = -s;
    out[8] = s; out[10] = c;
    return out;
  }

  function mat4RotZ(a) {
    const c = Math.cos(a), s = Math.sin(a);
    const out = new Float32Array(16);
    out[10] = out[15] = 1;
    out[0] = c; out[1] = s;
    out[4] = -s; out[5] = c;
    return out;
  }

  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false
  });

  if (!gl) return;

  const vertSrc = `
    precision mediump float;
    attribute vec3 aPos;
    attribute vec3 aMeta; // x: radialFade, y: sizeRand, z: phase

    uniform mat4 uProj;
    uniform mat4 uView;
    uniform float uTime;
    uniform float uDpr;
    uniform float uBaseSize;
    uniform vec2 uOffset;

    varying float vAlpha;

    void main() {
      // Subtle floating micro-drift along the lattice normal
      float phase = aMeta.z;
      float drift = sin(uTime * 0.55 + phase) * 0.0028;
      vec3 pos = aPos + vec3(0.0, 0.0, drift);

      vec4 viewPos = uView * vec4(pos, 1.0);
      vec4 clipPos = uProj * viewPos;
      clipPos.xy += uOffset * clipPos.w;
      gl_Position = clipPos;

      float dist = max(0.6, -viewPos.z);

      // Perspective point size with gentle organic variation
      float sizeVar = 0.72 + aMeta.y * 0.76;
      float ptSize = (uBaseSize * sizeVar * uDpr) / dist;
      gl_PointSize = clamp(ptSize, 1.5 * uDpr, 15.0 * uDpr);

      // Depth cueing: near points brighter, far points softer
      float depthFactor = clamp(1.52 - (dist - 1.35) * 0.44, 0.24, 1.0);

      // Gentle starlight shimmer
      float twinkle = 0.80 + 0.20 * sin(uTime * (0.7 + aMeta.y * 0.8) + phase);

      // Slightly brighter occasional pinpoint light accents
      float sparkle = 0.88 + 0.48 * step(0.90, aMeta.y);

      vAlpha = aMeta.x * depthFactor * twinkle * sparkle;
    }
  `;

  const fragSrc = `
    precision mediump float;
    varying float vAlpha;

    void main() {
      vec2 d = gl_PointCoord - vec2(0.5);
      float r2 = dot(d, d);
      if (r2 > 0.25) discard;

      // Bright pinpoint white light core + soft luminous halo
      float core = exp(-r2 * 24.0);
      float halo = exp(-r2 * 4.8) * 0.34;
      float intensity = (core + halo) * vAlpha * 0.66;

      gl_FragColor = vec4(1.0, 1.0, 1.0, intensity);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  const vs = compile(gl.VERTEX_SHADER, vertSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(prog));
    return;
  }
  gl.useProgram(prog);

  const lattice = buildLatticePoints();

  const posBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, lattice.positions, gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);

  const metaBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
  gl.bufferData(gl.ARRAY_BUFFER, lattice.meta, gl.STATIC_DRAW);
  const aMeta = gl.getAttribLocation(prog, "aMeta");
  gl.enableVertexAttribArray(aMeta);
  gl.vertexAttribPointer(aMeta, 3, gl.FLOAT, false, 0, 0);

  const uProj = gl.getUniformLocation(prog, "uProj");
  const uView = gl.getUniformLocation(prog, "uView");
  const uTime = gl.getUniformLocation(prog, "uTime");
  const uDpr = gl.getUniformLocation(prog, "uDpr");
  const uBaseSize = gl.getUniformLocation(prog, "uBaseSize");
  const uOffset = gl.getUniformLocation(prog, "uOffset");

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  gl.clearColor(0.0, 0.0, 0.0, 1.0);

  let width = 0, height = 0, dpr = 1;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener("resize", resize, { passive: true });

  // Interactive orbit state (smooth inertia + gentle autonomous rotation)
  let dragging = false;
  let lastX = 0, lastY = 0;
  let userYaw = 0.0;
  let userPitch = 0.0;
  let velYaw = 0.0;
  let velPitch = 0.0;

  // Subtle pointer parallax
  let ptrX = 0.0, ptrY = 0.0;
  let smoothPtrX = 0.0, smoothPtrY = 0.0;

  canvas.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "touch") return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  window.addEventListener("pointermove", function (e) {
    if (e.pointerType === "touch") return;
    if (width > 0 && height > 0) {
      ptrX = (e.clientX / width - 0.5) * 2.0;
      ptrY = (e.clientY / height - 0.5) * 2.0;
    }
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    velYaw = dx * 0.0045;
    velPitch = dy * 0.0045;
    userYaw += velYaw;
    userPitch = Math.max(-1.2, Math.min(1.2, userPitch + velPitch));
  }, { passive: true });

  function endDrag() { dragging = false; }
  window.addEventListener("pointerup", endDrag, { passive: true });
  window.addEventListener("pointercancel", endDrag, { passive: true });

  let startTs = performance.now();
  let lastTs = startTs;
  let spinAngle = 0.35;

  function render(now) {
    const dt = Math.min(0.05, (now - lastTs) * 0.001);
    lastTs = now;
    const t = reducedMotion ? 0.0 : (now - startTs) * 0.001;

    if (!reducedMotion) {
      spinAngle += dt * 0.095;
      if (!dragging) {
        userYaw += velYaw;
        userPitch = Math.max(-1.2, Math.min(1.2, userPitch + velPitch));
        velYaw *= 0.94;
        velPitch *= 0.94;
      }
      smoothPtrX += (ptrX - smoothPtrX) * 0.04;
      smoothPtrY += (ptrY - smoothPtrY) * 0.04;
    }

    const aspect = width / Math.max(1, height);
    const isPortrait = aspect < 0.95;

    const fov = isPortrait ? 0.76 : 0.66;
    const camDist = isPortrait ? 2.85 : 2.50;
    const proj = mat4Perspective(fov, aspect, 0.1, 20.0);

    // Oblique viewing angle that slowly breathes so both the 6-fold pores
    // and the 3D sheet topography are continuously revealed
    const basePitch = -0.78 + (reducedMotion ? 0.0 : Math.sin(t * 0.16) * 0.24);
    const baseRoll  = 0.14 + (reducedMotion ? 0.0 : Math.cos(t * 0.11) * 0.08);

    const pitch = basePitch + userPitch + smoothPtrY * 0.06;
    const yaw   = userYaw + smoothPtrX * 0.08;

    let view = mat4Translate(0.0, 0.0, -camDist);
    view = mat4Mul(view, mat4RotX(pitch));
    view = mat4Mul(view, mat4RotY(yaw));
    view = mat4Mul(view, mat4RotZ(spinAngle + baseRoll));

    // Frame off-center to complement top-left Fold9 typography and copy
    const offsetX = isPortrait ? 0.0 : 0.30;
    const offsetY = isPortrait ? -0.22 : 0.02;

    const baseSize = isPortrait ? 8.6 : 9.8;

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix4fv(uProj, false, proj);
    gl.uniformMatrix4fv(uView, false, view);
    gl.uniform1f(uTime, t);
    gl.uniform1f(uDpr, dpr);
    gl.uniform1f(uBaseSize, baseSize);
    gl.uniform2f(uOffset, offsetX, offsetY);

    gl.drawArrays(gl.POINTS, 0, lattice.count);

    if (!reducedMotion) {
      requestAnimationFrame(render);
    }
  }

  requestAnimationFrame(render);
})();
