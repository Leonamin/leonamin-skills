// 최소 CDP 클라이언트. 설치된 Chromium을 직접 띄워 Reddit을 읽는다.
// Reddit은 같은 IP에 챌린지를 자주 내므로, 통과한 쿠키가 남는 저장 프로필을 쓴다.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const CANDIDATES = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "brave-browser",
];

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function which(name) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (isExecutable(p)) return p;
  }
  return null;
}

function playwrightChromium() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), ".cache", "ms-playwright"),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), "AppData", "Local", "ms-playwright"),
  ].filter(Boolean);

  for (const root of roots) {
    let dirs;
    try {
      dirs = fs.readdirSync(root).filter((d) => d.startsWith("chromium"));
    } catch {
      continue;
    }
    for (const d of dirs.sort().reverse()) {
      for (const rel of [
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      ]) {
        const p = path.join(root, d, rel);
        if (isExecutable(p)) return p;
      }
    }
  }
  return null;
}

export function findChrome() {
  if (process.env.REDDIT_FETCH_CHROME) {
    if (!isExecutable(process.env.REDDIT_FETCH_CHROME)) {
      throw new Error(`REDDIT_FETCH_CHROME가 실행 파일이 아닙니다: ${process.env.REDDIT_FETCH_CHROME}`);
    }
    return process.env.REDDIT_FETCH_CHROME;
  }
  for (const name of CANDIDATES) {
    const p = which(name);
    if (p) return p;
  }
  const pw = playwrightChromium();
  if (pw) return pw;
  throw new Error(
    "Chromium을 찾지 못했습니다. `REDDIT_FETCH_CHROME`에 실행 파일 경로를 지정하거나 Chrome/Chromium을 설치하세요.",
  );
}

export function defaultProfileDir() {
  if (process.env.REDDIT_FETCH_PROFILE) return process.env.REDDIT_FETCH_PROFILE;
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(base, "reddit-fetch", "profile");
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) {
          try {
            fn(msg);
          } catch {
            /* 리스너 오류가 수신을 막지 않게 한다 */
          }
        }
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP 시간 초과: ${method}`));
      }, 60_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 이미 닫힘 */
    }
  }
}

async function waitForFile(file, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Chromium이 시작되지 않았습니다 (${file} 없음)`);
}

export async function openBrowser({ headless = true, profileDir = defaultProfileDir() } = {}) {
  try {
    return await launchChrome({ headless, profileDir, extraArgs: [] });
  } catch (e) {
    if (e.sandboxBlocked || /No usable sandbox|SUID sandbox|zygote_host/i.test(e.message)) {
      return launchChrome({ headless, profileDir, extraArgs: ["--no-sandbox"] });
    }
    throw e;
  }
}

async function launchChrome({ headless, profileDir, extraArgs }) {
  const bin = findChrome();
  fs.mkdirSync(profileDir, { recursive: true });
  const portFile = path.join(profileDir, "DevToolsActivePort");
  fs.rmSync(portFile, { force: true });

  const args = [
    headless ? "--headless=new" : "",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    "--window-size=1280,900",
    "--lang=en-US",
    ...(process.env.REDDIT_FETCH_NO_SANDBOX === "1" || process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    ...extraArgs,
    "about:blank",
  ].filter(Boolean);

  const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += String(d)));

  let exited = false;
  child.on("exit", () => (exited = true));

  try {
    await Promise.race([
      waitForFile(portFile, 20_000),
      new Promise((_, reject) => child.once("exit", () => reject(new Error("Chromium이 곧바로 종료되었습니다.")))),
    ]);
  } catch (e) {
    child.kill("SIGKILL");
    if (/SingletonLock|ProcessSingleton/i.test(stderr)) {
      throw new Error(`프로필이 이미 사용 중입니다: ${profileDir}`);
    }
    const err = new Error(`${e.message}\n${stderr.slice(-800)}`);
    err.sandboxBlocked = /No usable sandbox|SUID sandbox|zygote_host/i.test(stderr);
    throw err;
  }
  if (exited) throw new Error(`Chromium이 곧바로 종료되었습니다.\n${stderr.slice(-800)}`);

  const [port, wsPath] = fs.readFileSync(portFile, "utf8").split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP 연결 실패")), { once: true });
    setTimeout(() => reject(new Error("CDP 연결 시간 초과")), 10_000);
  });

  const cdp = new Cdp(ws);

  return {
    cdp,
    profileDir,
    async openPage(url = "about:blank") {
      const { targetId } = await cdp.send("Target.createTarget", { url });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      return {
        targetId,
        sessionId,
        send: (method, params) => cdp.send(method, params, sessionId),
        async navigate(to) {
          const loaded = new Promise((resolve) => {
            const fn = (msg) => {
              if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") resolve();
            };
            cdp.on("Page.loadEventFired", fn);
          });
          await cdp.send("Page.navigate", { url: to }, sessionId);
          await Promise.race([loaded, new Promise((r) => setTimeout(r, 25_000))]);
        },
        async evaluate(expression, { awaitPromise = false } = {}) {
          const r = await cdp.send(
            "Runtime.evaluate",
            { expression, returnByValue: true, awaitPromise },
            sessionId,
          );
          if (r.exceptionDetails) {
            throw new Error(`페이지 평가 실패: ${r.exceptionDetails.text ?? "알 수 없음"}`);
          }
          return r.result?.value;
        },
        close: () => cdp.send("Target.closeTarget", { targetId }),
      };
    },
    async close() {
      try {
        await cdp.send("Browser.close", {});
      } catch {
        /* 이미 종료 */
      }
      cdp.close();
      await new Promise((resolve) => {
        if (exited) return resolve();
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 1500);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      child.stderr?.destroy();
    },
  };
}
