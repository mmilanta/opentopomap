// Parallel headless Chromium Canvas 2D metatile renderer pool.
// Spawns N headless Chromium workers sharing a single ephemeral loopback HTTP server,
// rendering metatiles concurrently using lib/styles.js + lib/rock-contours.js + lib/tile-renderer.js.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

function resolveChromiumBin(preferred) {
  const candidates = [
    preferred,
    process.env.CHROMIUM_BIN,
    "chromium",
    "chromium-browser",
    "google-chrome-stable",
    "google-chrome",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes("/") && fs.existsSync(bin)) return bin;
    try {
      const found = execFileSync("which", [bin], { stdio: ["ignore", "pipe", "ignore"] })
        .toString("utf8")
        .trim();
      if (found) return found;
    } catch {}
  }
  return preferred || "chromium";
}

const HARNESS_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Tile Render Worker</title></head>
<body>
<script src="/lib/rock-contours.js"></script>
<script src="/lib/styles.js"></script>
<script src="/lib/tile-renderer.js"></script>
<script>
(async function loop() {
  while (true) {
    let res;
    try {
      res = await fetch("/next-job");
    } catch (e) {
      break;
    }
    if (res.status === 204) break;
    if (!res.ok) {
      await fetch("/job-error", { method: "POST", body: JSON.stringify({ message: "next-job HTTP " + res.status }) });
      break;
    }
    const job = await res.json();
    try {
      const t0 = performance.now();
      const result = await window.TileRenderer.renderMetatile(job);
      result.ms = Math.round(performance.now() - t0);
      result.jobId = job.jobId;
      await fetch("/job-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(result),
      });
    } catch (err) {
      await fetch("/job-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.jobId, message: String(err && err.stack || err) }),
      });
      break;
    }
  }
})();
</script>
</body>
</html>`;

export class ChromiumTileRenderer {
  constructor(repoRoot, { chromiumBin = null, workers = 1 } = {}) {
    this.repoRoot = repoRoot;
    this.chromiumBin = resolveChromiumBin(chromiumBin);
    this.workerCount = Math.max(1, workers);
    this.server = null;
    this.procs = [];
    this.tmpDir = null;
    this.jobQueue = [];
    this.inFlight = new Map();
    this.waitingWorkers = [];
    this.jobSeq = 0;
    this.closed = false;
  }

  _dispatch() {
    while (this.jobQueue.length && this.waitingWorkers.length) {
      const job = this.jobQueue.shift();
      const res = this.waitingWorkers.shift();
      this.inFlight.set(job.jobId, job);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(job.json);
    }
  }

  async start() {
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openbergmap-chr-"));
    const libDir = path.join(this.repoRoot, "lib");

    this.server = http.createServer(async (req, res) => {
      try {
        if (req.method === "GET" && req.url === "/harness.html") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(HARNESS_HTML);
          return;
        }
        if (req.method === "GET" && req.url.startsWith("/lib/")) {
          const name = path.basename(req.url.split("?")[0]);
          const fp = path.join(libDir, name);
          if (!fs.existsSync(fp)) {
            res.writeHead(404);
            res.end("Not found");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          res.end(fs.readFileSync(fp));
          return;
        }
        if (req.method === "GET" && req.url === "/next-job") {
          if (this.closed) {
            res.writeHead(204);
            res.end();
            return;
          }
          this.waitingWorkers.push(res);
          this._dispatch();
          return;
        }
        if (req.method === "POST" && req.url === "/job-result") {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          res.writeHead(200);
          res.end("ok");
          const job = this.inFlight.get(result.jobId);
          this.inFlight.delete(result.jobId);
          if (job) job.resolve(result);
          return;
        }
        if (req.method === "POST" && req.url === "/job-error") {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = Buffer.concat(chunks).toString("utf8");
          res.writeHead(200);
          res.end("ok");
          let parsed = null;
          try { parsed = JSON.parse(body); } catch {}
          const job = parsed && parsed.jobId ? this.inFlight.get(parsed.jobId) : null;
          if (job) {
            this.inFlight.delete(parsed.jobId);
            job.reject(new Error(`Renderer worker error: ${parsed.message || body}`));
          } else {
            for (const j of this.inFlight.values()) j.reject(new Error(`Renderer worker error: ${body}`));
            this.inFlight.clear();
          }
          return;
        }
        res.writeHead(404);
        res.end("Not found");
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });

    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const port = this.server.address().port;
    const url = `http://127.0.0.1:${port}/harness.html`;

    for (let i = 0; i < this.workerCount; i++) {
      const wDir = path.join(this.tmpDir, `w${i}`);
      const profileDir = path.join(wDir, "profile");
      const xdgCfg = path.join(wDir, "cfg");
      const xdgCache = path.join(wDir, "cache");
      fs.mkdirSync(profileDir, { recursive: true });
      fs.mkdirSync(xdgCfg, { recursive: true });
      fs.mkdirSync(xdgCache, { recursive: true });

      const proc = spawn(
        this.chromiumBin,
        [
          "--headless=new",
          "--no-sandbox",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          "--disable-crash-reporter",
          "--disable-breakpad",
          "--no-first-run",
          "--disable-extensions",
          "--disable-background-networking",
          `--user-data-dir=${profileDir}`,
          url,
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            XDG_CONFIG_HOME: xdgCfg,
            XDG_CACHE_HOME: xdgCache,
          },
        }
      );

      let stderrBuf = "";
      proc.stderr.on("data", (d) => {
        stderrBuf += d.toString();
        if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
      });
      proc.on("exit", (code, sig) => {
        if (!this.closed && this.inFlight.size > 0 && this.procs.every((p) => p.exitCode !== null)) {
          for (const j of this.inFlight.values()) {
            j.reject(new Error(`All Chromium workers exited (code=${code}, sig=${sig}):\n${stderrBuf}`));
          }
          this.inFlight.clear();
        }
      });
      this.procs.push(proc);
    }
  }

  renderMetatile(payload) {
    return new Promise((resolve, reject) => {
      const jobId = ++this.jobSeq;
      const json = JSON.stringify({ ...payload, jobId });
      this.jobQueue.push({ jobId, json, resolve, reject });
      this._dispatch();
    });
  }

  async close() {
    this.closed = true;
    while (this.waitingWorkers.length) {
      const res = this.waitingWorkers.shift();
      try { res.writeHead(204); res.end(); } catch {}
    }
    for (const proc of this.procs) {
      try { proc.kill("SIGTERM"); } catch {}
    }
    await new Promise((r) => setTimeout(r, 150));
    for (const proc of this.procs) {
      try { proc.kill("SIGKILL"); } catch {}
      // A Chromium helper can inherit these pipes and outlive the worker.
      // Once rendering has finished they must not block the next zoom.
      proc.stdout.destroy();
      proc.stderr.destroy();
    }
    this.procs = [];
    if (this.server) {
      await new Promise((r) => this.server.close(r));
      this.server = null;
    }
    if (this.tmpDir) {
      try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch {}
      this.tmpDir = null;
    }
  }
}
