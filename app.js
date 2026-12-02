/* Canvas 2D ASCII renderer + playback controller for capybara.py */

const FPS = 30;
const MONO_FONT = 'Consolas, Menlo, "DejaVu Sans Mono", "Courier New", monospace';

const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d", { alpha: false });
const loadingOverlay = document.getElementById("loading");
const loadingText = document.getElementById("loading-text");

let cfg = {
  loopLen: 20.0,
  cols: 113,
  rows: 103,
  cw: 7,
  ch: 10,
  fontPx: 11,
  trail: 0.45,
  credit: "@dwcminh.ascii",
};

let totalFrames = 600;
let frameCache = [];
let cachedCount = 0;

let atlasAlpha = null;
let artCanvas, artCtx, artImgData, artPixels32;
let trailCanvas, trailCtx;
let tmpTrailCanvas, tmpTrailCtx;
let tightCanvas, tightCtx;
let wideCanvas, wideCtx;

let paused = false;
let currentT = 0.0;
let lastDrawT = null;
let lastRenderWall = 0;
let lastFrameStepWall = 0;
let workerBusy = false;
let ready = false;

const worker = new Worker("./worker.js");

function buildAtlas(cw, ch, fontPx) {
  const glyphCount = 95; // ASCII 32..126
  const alpha = new Uint8Array(glyphCount * cw * ch);
  const c = document.createElement("canvas");
  c.width = cw;
  c.height = ch;
  const gctx = c.getContext("2d", { willReadFrequently: true });
  gctx.font = `${fontPx}px ${MONO_FONT}`;
  gctx.textAlign = "center";
  gctx.textBaseline = "middle";

  for (let code = 32; code < 127; code++) {
    gctx.fillStyle = "#000";
    gctx.fillRect(0, 0, cw, ch);
    gctx.fillStyle = "#fff";
    gctx.fillText(String.fromCharCode(code), cw / 2, ch / 2 + 0.5);
    const data = gctx.getImageData(0, 0, cw, ch).data;
    const base = (code - 32) * cw * ch;
    for (let i = 0; i < cw * ch; i++) {
      // Use max channel for crisp white glyph intensity
      const p = i * 4;
      alpha[base + i] = Math.max(data[p], data[p + 1], data[p + 2]);
    }
  }
  return alpha;
}

function initSurfaces() {
  const w = cfg.cols * cfg.cw;
  const h = cfg.rows * cfg.ch;
  canvas.width = w;
  canvas.height = h;

  atlasAlpha = buildAtlas(cfg.cw, cfg.ch, cfg.fontPx);

  artCanvas = document.createElement("canvas");
  artCanvas.width = w;
  artCanvas.height = h;
  artCtx = artCanvas.getContext("2d");
  artImgData = artCtx.createImageData(w, h);
  artPixels32 = new Uint32Array(artImgData.data.buffer);

  trailCanvas = document.createElement("canvas");
  trailCanvas.width = w;
  trailCanvas.height = h;
  trailCtx = trailCanvas.getContext("2d", { alpha: false });
  trailCtx.fillStyle = "#000";
  trailCtx.fillRect(0, 0, w, h);

  tmpTrailCanvas = document.createElement("canvas");
  tmpTrailCanvas.width = w;
  tmpTrailCanvas.height = h;
  tmpTrailCtx = tmpTrailCanvas.getContext("2d", { alpha: false });

  tightCanvas = document.createElement("canvas");
  tightCanvas.width = Math.max(1, Math.floor(w / 4));
  tightCanvas.height = Math.max(1, Math.floor(h / 4));
  tightCtx = tightCanvas.getContext("2d");

  wideCanvas = document.createElement("canvas");
  wideCanvas.width = Math.max(1, Math.floor(w / 8));
  wideCanvas.height = Math.max(1, Math.floor(h / 8));
  wideCtx = wideCanvas.getContext("2d");

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
}

function drawFrame(frameData, t) {
  const { cols, rows, cw, ch, trail } = cfg;
  const w = cols * cw;
  const h = rows * ch;
  const { charBytes, rgbBytes } = frameData;

  // Fill art image buffer (little-endian ABGR in Uint32Array -> 0xff000000 is opaque black)
  artPixels32.fill(0xff000000);
  const cellSize = cw * ch;
  const data = artImgData.data;

  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    const py0 = r * ch;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      const gIdx = charBytes[idx];
      if (gIdx === 0) continue;

      const rgbOff = idx * 3;
      const cr = rgbBytes[rgbOff];
      const cg = rgbBytes[rgbOff + 1];
      const cb = rgbBytes[rgbOff + 2];
      const gBase = gIdx * cellSize;
      const px0 = c * cw;

      for (let py = 0; py < ch; py++) {
        let pOut = ((py0 + py) * w + px0) * 4;
        const gRow = gBase + py * cw;
        for (let px = 0; px < cw; px++) {
          const a = atlasAlpha[gRow + px];
          if (a > 0) {
            data[pOut] = (cr * a + 255) >> 8;
            data[pOut + 1] = (cg * a + 255) >> 8;
            data[pOut + 2] = (cb * a + 255) >> 8;
          }
          pOut += 4;
        }
      }
    }
  }
  artCtx.putImageData(artImgData, 0, 0);

  // Motion trails: fade previous frame by TRAIL and take pixelwise max with current art
  if (lastDrawT === null || t < lastDrawT) {
    trailCtx.globalCompositeOperation = "source-over";
    trailCtx.globalAlpha = 1.0;
    trailCtx.fillStyle = "#000";
    trailCtx.fillRect(0, 0, w, h);
  } else {
    tmpTrailCtx.globalCompositeOperation = "source-over";
    tmpTrailCtx.globalAlpha = 1.0;
    tmpTrailCtx.fillStyle = "#000";
    tmpTrailCtx.fillRect(0, 0, w, h);
    tmpTrailCtx.globalAlpha = trail;
    tmpTrailCtx.drawImage(trailCanvas, 0, 0);

    trailCtx.globalCompositeOperation = "copy";
    trailCtx.globalAlpha = 1.0;
    trailCtx.drawImage(tmpTrailCanvas, 0, 0);
  }
  lastDrawT = t;

  trailCtx.globalCompositeOperation = "lighten";
  trailCtx.globalAlpha = 1.0;
  trailCtx.drawImage(artCanvas, 0, 0);
  trailCtx.globalCompositeOperation = "source-over";

  // Output + two-pass additive glow (tight 1/4 + wide 1/8)
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1.0;
  ctx.drawImage(trailCanvas, 0, 0);

  tightCtx.clearRect(0, 0, tightCanvas.width, tightCanvas.height);
  tightCtx.filter = "blur(2px)";
  tightCtx.drawImage(trailCanvas, 0, 0, tightCanvas.width, tightCanvas.height);
  tightCtx.filter = "none";

  wideCtx.clearRect(0, 0, wideCanvas.width, wideCanvas.height);
  wideCtx.filter = "blur(3px)";
  wideCtx.drawImage(tightCanvas, 0, 0, wideCanvas.width, wideCanvas.height);
  wideCtx.filter = "none";

  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = 0.75;
  ctx.drawImage(tightCanvas, 0, 0, w, h);
  ctx.globalAlpha = 0.45;
  ctx.drawImage(wideCanvas, 0, 0, w, h);
  ctx.globalAlpha = 1.0;
  ctx.globalCompositeOperation = "source-over";
}

function frameIndexForT(t) {
  const idx = Math.floor(t * FPS);
  return Math.max(0, Math.min(totalFrames - 1, idx));
}

function findNextUncached(startIdx) {
  if (cachedCount >= totalFrames) return -1;
  for (let offset = 0; offset < totalFrames; offset++) {
    const idx = (startIdx + offset) % totalFrames;
    if (!frameCache[idx]) return idx;
  }
  return -1;
}

function requestFrame(frameIdx, priority) {
  if (workerBusy || !ready) return;
  workerBusy = true;
  const t = frameIdx / FPS;
  worker.postMessage({
    type: "render",
    frameIdx,
    t,
    cols: cfg.cols,
    rows: cfg.rows,
    aspect: (cfg.cols * cfg.cw) / (cfg.rows * cfg.ch),
    priority,
  });
}

worker.onmessage = (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "status") {
    loadingText.textContent = msg.message;
    return;
  }

  if (msg.type === "error") {
    loadingText.textContent = `Error: ${msg.message}`;
    loadingOverlay.classList.add("error");
    return;
  }

  if (msg.type === "ready") {
    cfg = msg.config;
    totalFrames = Math.round(cfg.loopLen * FPS);
    frameCache = new Array(totalFrames).fill(null);
    initSurfaces();
    ready = true;
    lastRenderWall = performance.now();
    lastFrameStepWall = lastRenderWall;
    requestFrame(0, "live");
    return;
  }

  if (msg.type === "frame") {
    workerBusy = false;
    const { frameIdx, charBytes, rgbBytes, info } = msg;
    if (!frameCache[frameIdx]) {
      frameCache[frameIdx] = { charBytes, rgbBytes, info };
      cachedCount++;
    }

    if (loadingOverlay.style.display !== "none") {
      loadingOverlay.style.display = "none";
    }

    if (msg.priority === "live") {
      const now = performance.now();
      drawFrame(frameCache[frameIdx], currentT);
      lastRenderWall = now;

      if (!paused) {
        const dt = Math.min((now - lastFrameStepWall) / 1000, 1 / 15);
        currentT += Math.max(dt, 1 / FPS);
        if (currentT > cfg.loopLen) currentT = 0.0;
      }
      lastFrameStepWall = now;
    }

    // Keep pre-rendering remaining uncached frames whenever worker finishes
    if (paused || frameCache[frameIndexForT(currentT)]) {
      const nextBg = findNextUncached(frameIndexForT(currentT) + 1);
      if (nextBg >= 0) {
        requestFrame(nextBg, "bg");
      }
    }
  }
};

function tick(now) {
  requestAnimationFrame(tick);
  if (!ready) return;

  if (paused) {
    if (!workerBusy) {
      const nextBg = findNextUncached(frameIndexForT(currentT));
      if (nextBg >= 0) requestFrame(nextBg, "bg");
    }
    return;
  }

  // Pace playback at 30 FPS
  if (now - lastRenderWall < 1000 / FPS - 2) {
    return;
  }

  const idx = frameIndexForT(currentT);
  if (frameCache[idx]) {
    drawFrame(frameCache[idx], currentT);
    const dt = Math.min((now - lastFrameStepWall) / 1000, 1 / 15);
    lastRenderWall = now;
    lastFrameStepWall = now;
    currentT += dt > 0 ? dt : 1 / FPS;
    if (currentT > cfg.loopLen) {
      currentT = 0.0;
    }
    if (!workerBusy) {
      const nextBg = findNextUncached(idx + 1);
      if (nextBg >= 0) requestFrame(nextBg, "bg");
    }
  } else if (!workerBusy) {
    requestFrame(idx, "live");
  }
}

function togglePause() {
  if (!ready) return;
  paused = !paused;
  if (!paused) {
    const now = performance.now();
    lastRenderWall = now;
    lastFrameStepWall = now;
  }
}

function restart() {
  if (!ready) return;
  currentT = 0.0;
  lastDrawT = null;
  const now = performance.now();
  lastRenderWall = now;
  lastFrameStepWall = now;
  if (frameCache[0]) {
    drawFrame(frameCache[0], 0.0);
  } else {
    requestFrame(0, "live");
  }
}

function saveScreenshot() {
  if (!ready) return;
  const link = document.createElement("a");
  link.download = `capybara_${Math.floor(Date.now() / 1000)}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

window.addEventListener("keydown", (e) => {
  if (e.code === "Space") {
    e.preventDefault();
    togglePause();
  } else if (e.key === "r" || e.key === "R") {
    restart();
  } else if (e.key === "s" || e.key === "S") {
    saveScreenshot();
  }
});

requestAnimationFrame(tick);
