const { app, BrowserWindow } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const POC_DIR = __dirname;
const DEFAULT_QA = [36, 48, 66, 80, 115, 184, 198, 212];
const FPS = 30;

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const pageFile = getArg("--page", "index.html");
const frameCount = Math.max(1, Number(getArg("--frames", "300")) || 300);
const outSubdir = getArg("--out", "out");
const hasCustomOut = process.argv.includes("--out") && outSubdir !== "out";
const qaArg = getArg("--qa", "");
const QA_FRAMES = qaArg
  ? qaArg.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 1)
  : DEFAULT_QA;
const OUT_DIR = path.isAbsolute(outSubdir) ? outSubdir : path.join(POC_DIR, outSubdir);
const FRAMES_DIR = path.join(OUT_DIR, "frames");
const qaOnly = process.argv.includes("--qa-only");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const filePath = path.resolve(POC_DIR, rel);
      if (!filePath.startsWith(POC_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
        res.end(data);
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/${pageFile}` });
    });
  });
}

function writeDataUrlPng(dataUrl, destPath) {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, "");
  fs.writeFileSync(destPath, Buffer.from(b64, "base64"));
}

app.whenReady().then(async () => {
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  const { server, url } = await startStaticServer();
  const win = new BrowserWindow({
    show: false,
    width: 1920,
    height: 1080,
    useContentSize: true,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: false,
      nodeIntegration: false,
    },
  });

  try {
    await win.loadURL(url);
    await win.webContents.executeJavaScript("window.assetsReady");

    const framesToRender = qaOnly
      ? Array.from(new Set([1, ...QA_FRAMES, frameCount])).sort((a, b) => a - b)
      : Array.from({ length: frameCount }, (_, i) => i + 1);

    const qaSet = new Set(QA_FRAMES);
    const t0 = Date.now();
    for (let idx = 0; idx < framesToRender.length; idx++) {
      const f = framesToRender[idx];
      const t = (f - 1) / FPS;
      const dataUrl = await win.webContents.executeJavaScript(`window.getFrameDataUrl(${t})`);
      const framePath = path.join(FRAMES_DIR, `f${String(f).padStart(4, "0")}.png`);
      writeDataUrlPng(dataUrl, framePath);
      if (qaSet.has(f)) {
        const prefix = hasCustomOut ? "qa_f" : "qa_html_f";
        const qaPath = path.join(OUT_DIR, `${prefix}${String(f).padStart(3, "0")}.png`);
        fs.copyFileSync(framePath, qaPath);
      }
      if ((idx + 1) % 30 === 0 || idx === framesToRender.length - 1) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`[render] ${idx + 1}/${framesToRender.length} frames (${elapsed}s)`);
      }
    }

    const csUrl = await win.webContents.executeJavaScript(
      `window.buildContactSheet(${JSON.stringify(QA_FRAMES)})`,
    );
    const csPath = path.join(OUT_DIR, "contact_sheet.png");
    writeDataUrlPng(csUrl, csPath);
    console.log(`[render] Saved contact sheet -> ${csPath}`);
  } finally {
    win.destroy();
    server.close();
    app.quit();
  }
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
