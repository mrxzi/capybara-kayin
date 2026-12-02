/* Web Worker running the unmodified capybara.py simulation via Pyodide + NumPy */

importScripts("https://cdn.jsdelivr.net/pyodide/v0.27.5/full/pyodide.js");

let pyodide = null;
let renderFramePy = null;

async function init() {
  try {
    self.postMessage({ type: "status", stage: "runtime", message: "Loading Python WebAssembly runtime..." });
    pyodide = await loadPyodide({
      indexURL: "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/",
    });

    self.postMessage({ type: "status", stage: "numpy", message: "Loading NumPy..." });
    await pyodide.loadPackage("numpy");

    self.postMessage({ type: "status", stage: "capybara", message: "Building capybara 3D point cloud..." });
    let resp = await fetch("./capybara.txt");
    if (!resp.ok) {
      resp = await fetch("./capybara.py");
    }
    if (!resp.ok) {
      throw new Error(`Failed to fetch capybara source (${resp.status})`);
    }
    const source = await resp.text();
    pyodide.FS.writeFile("/capybara.py", source, { encoding: "utf8" });

    pyodide.runPython(`
import sys, types
import numpy as np

# capybara.py only uses pygame inside Renderer/main; frame() is pure NumPy.
sys.modules["pygame"] = types.ModuleType("pygame")
sys.path.insert(0, "/")

import capybara

def _render_frame(t, cols, rows, aspect):
    char, col, info = capybara.frame(float(t), int(cols), int(rows), float(aspect))
    return {
        "char": np.ascontiguousarray(char, dtype=np.uint8).tobytes(),
        "rgb": np.ascontiguousarray(np.clip(col, 0.0, 1.0) * 255.0, dtype=np.uint8).tobytes(),
        "info": {k: int(v) for k, v in info.items()},
    }
`);

    renderFramePy = pyodide.globals.get("_render_frame");
    const loopLen = pyodide.runPython("float(capybara.LOOP)");
    const cols = pyodide.runPython("int(capybara.COLS)");
    const rows = pyodide.runPython("int(capybara.ROWS)");
    const cw = pyodide.runPython("int(capybara.CW)");
    const ch = pyodide.runPython("int(capybara.CH)");
    const fontPx = pyodide.runPython("int(capybara.FONT_PX)");
    const trail = pyodide.runPython("float(capybara.TRAIL)");
    const credit = pyodide.runPython("str(capybara.CREDIT)");

    self.postMessage({
      type: "ready",
      config: { loopLen, cols, rows, cw, ch, fontPx, trail, credit },
    });
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err && err.message ? err.message : String(err),
    });
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "render" || !renderFramePy) return;

  const { frameIdx, t, cols, rows, aspect, priority } = msg;
  const result = renderFramePy(t, cols, rows, aspect);
  try {
    const jsResult = result.toJs({ dict_converter: Object.fromEntries });
    const charBytes = new Uint8Array(jsResult.char);
    const rgbBytes = new Uint8Array(jsResult.rgb);
    const info = jsResult.info;

    self.postMessage(
      {
        type: "frame",
        frameIdx,
        t,
        priority,
        charBytes,
        rgbBytes,
        info,
      },
      [charBytes.buffer, rgbBytes.buffer]
    );
  } finally {
    result.destroy();
  }
};

init();
