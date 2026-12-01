// 미디어 내려받기와 프레임 추출. 외부 패키지 없이 ffmpeg만 쓴다.
// x-fetch와 같은 구현을 쓴다(스킬은 각자 독립 설치되므로 복사본을 둔다).
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export const FFMPEG = process.env.FFMPEG || "ffmpeg";
export const FFPROBE = process.env.FFPROBE || "ffprobe";

const EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

function extOf(contentType, url) {
  const base = contentType?.split(";")[0]?.trim().toLowerCase();
  if (base && EXT_BY_TYPE[base]) return EXT_BY_TYPE[base];
  const m = /\.(jpe?g|png|webp|gif|mp4|webm|mov)(?:$|\?)/i.exec(url);
  return m ? m[1].toLowerCase().replace("jpeg", "jpg") : "bin";
}

export function hasFfmpeg() {
  try {
    return spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

function run(cmd, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: "spawn failed" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** 크기 한도를 넘으면 중간에 끊고 too_large로 표시한다. */
async function download(url, file, maxBytes) {
  const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow" });
  if (!res.ok) return { ok: false, reason: `http_${res.status}` };
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared && declared > maxBytes) return { ok: false, reason: "too_large" };

  const reader = res.body.getReader();
  const fh = await fsp.open(file, "w");
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await fh.close();
        await fsp.rm(file, { force: true });
        return { ok: false, reason: "too_large" };
      }
      await fh.write(value);
    }
  } finally {
    await fh.close().catch(() => {});
  }
  return { ok: true, size, contentType: res.headers.get("content-type") };
}

async function makeContextCopy(src, dest, maxEdge) {
  const r = await run(FFMPEG, [
    "-y",
    "-i",
    src,
    "-vf",
    `scale='min(${maxEdge},iw)':-2`,
    "-q:v",
    "3",
    dest,
  ]);
  return r.code === 0 && fs.existsSync(dest);
}

async function makePoster(url, dest, { seekMs = 500, maxEdge = 1280 } = {}) {
  const scale = `scale='min(${maxEdge},iw)':-2`;
  for (const a of [["-ss", String(seekMs / 1000)], ["-ss", "0"]]) {
    const r = await run(FFMPEG, ["-y", ...a, "-i", url, "-frames:v", "1", "-vf", scale, "-q:v", "3", dest]);
    if (r.code === 0 && fs.existsSync(dest) && fs.statSync(dest).size > 0) return true;
  }
  return false;
}

export async function probeDurationMs(url) {
  const r = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "json", url]);
  if (r.code !== 0) return null;
  try {
    const sec = Number(JSON.parse(r.stdout)?.format?.duration);
    return Number.isFinite(sec) ? Math.round(sec * 1000) : null;
  } catch {
    return null;
  }
}

/**
 * parts의 미디어를 내려받고 파일 경로를 붙인다.
 * 이미지는 원본 + 컨텍스트용 축소본, 영상은 포스터 한 장. 영상 원본은 받지 않는다.
 */
export async function attachMedia(parts, dir, { maxBytes = 25 * 1024 * 1024, ctxEdge = 1568 } = {}) {
  const warnings = [];
  const seen = new Map();
  const haveFfmpeg = hasFfmpeg();
  let n = 0;

  fs.mkdirSync(dir, { recursive: true });

  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    for (const m of part.media ?? []) {
      if (seen.has(m.remoteUrl)) {
        Object.assign(m, seen.get(m.remoteUrl));
        continue;
      }
      n += 1;
      const base = String(n).padStart(2, "0");

      if (m.kind === "image") {
        const tmp = path.join(dir, `${base}.bin`);
        const got = await download(m.remoteUrl, tmp, maxBytes);
        if (!got.ok) {
          warnings.push(got.reason === "too_large" ? "media_too_large" : "media_failed");
          m.file = null;
          continue;
        }
        const file = path.join(dir, `${base}.${extOf(got.contentType, m.remoteUrl)}`);
        await fsp.rename(tmp, file);
        m.file = file;
        m.bytes = got.size;
        if (haveFfmpeg && ctxEdge > 0) {
          const ctx = path.join(dir, `${base}-ctx.jpg`);
          if (await makeContextCopy(file, ctx, ctxEdge)) m.contextFile = ctx;
        }
      } else {
        // 영상·GIF는 원본을 받지 않고 포스터 한 장만 만든다.
        m.file = null;
        if (haveFfmpeg) {
          const poster = path.join(dir, `${base}-poster.jpg`);
          if (await makePoster(m.remoteUrl, poster)) m.poster = poster;
        }
      }
      seen.set(m.remoteUrl, { file: m.file, contextFile: m.contextFile, poster: m.poster, bytes: m.bytes });
    }
  }

  return { warnings, downloaded: n };
}

/** 영상 하나에서 프레임을 뽑는다. 원본 파일을 받지 않고 URL에서 바로 읽는다. */
export async function extractFrames(media, dir, { count = 8, maxEdge = 1280, durationMs = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const seconds = durationMs ? Math.max(durationMs / 1000, 1) : null;
  const fps = seconds ? Math.min(count / seconds, 2) : 0.5;
  const out = path.join(dir, "frame-%02d.jpg");
  const r = await run(FFMPEG, [
    "-y",
    "-i",
    media.remoteUrl,
    "-vf",
    `fps=${fps.toFixed(3)},scale='min(${maxEdge},iw)':-2`,
    "-frames:v",
    String(count),
    "-q:v",
    "3",
    out,
  ]);
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^frame-\d+\.jpg$/.test(f))
    .sort()
    .map((f) => path.join(dir, f));
  return { ok: r.code === 0 && files.length > 0, files, stderr: r.stderr.slice(-400) };
}

export async function extractAudio(media, file) {
  const r = await run(FFMPEG, ["-y", "-i", media.remoteUrl, "-vn", "-ac", "1", "-b:a", "96k", file]);
  return r.code === 0 && fs.existsSync(file);
}
