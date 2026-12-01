#!/usr/bin/env node
// X 게시글 읽기 CLI. 로그인 없이 읽고, 검색만 로그인 프로필을 쓴다.

import fs from "node:fs";
import path from "node:path";
import { loadPost, parseInput, XFetchError } from "./fetch.mjs";
import { extractAudio, extractFrames, FFMPEG, FFPROBE, hasFfmpeg } from "./media.mjs";
import { findChrome, defaultProfileDir, openBrowser } from "./browser.mjs";
import { AuthRequiredError, loginX, searchX } from "./search.mjs";

const HELP = `x-fetch — X 게시글 읽기

  x.mjs post <url|id> [--out DIR] [--no-media] [--json]
      게시글 하나를 읽어 bundle.json과 body.md로 만든다.
      기본값: 이미지는 내려받고, 영상은 포스터 한 장만 만든다.

  x.mjs media <url|id> [--frames N] [--audio] [--out DIR] [--json]
      영상에서 프레임을 뽑는다. 원본 영상은 저장하지 않는다.

  x.mjs search "<쿼리>" [--sort top|live] [--limit N] [--pages N] [--json]
      로그인 프로필로 검색한다. 먼저 x.mjs login 이 필요하다.

  x.mjs login [--profile DIR]
      headed 브라우저를 열어 직접 로그인한다. 쿠키는 프로필 폴더에만 남는다.

  x.mjs doctor
      Chromium·ffmpeg·로그인 상태를 점검한다.

환경 변수
  X_FETCH_CHROME      Chromium 실행 파일 경로
  X_FETCH_PROFILE     로그인 프로필 폴더
  X_FETCH_NO_SANDBOX  1이면 --no-sandbox 로 실행
`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next == null || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function intFlag(flags, name, fallback) {
  if (flags[name] == null || flags[name] === true) return fallback;
  const n = Number(flags[name]);
  return Number.isFinite(n) ? n : fallback;
}

function printSummary({ bundle, outDir }) {
  const who = bundle.author?.handle ? `@${bundle.author.handle}` : "(작성자 미상)";
  const name = bundle.author?.name && bundle.author.name !== bundle.author.handle ? ` (${bundle.author.name})` : "";
  const parts = bundle.parts.map((p) => `${p.kind}:${p.text.length}자`).join(", ");
  const images = bundle.media.filter((m) => m.kind === "image" && m.file).length;
  const videos = bundle.media.filter((m) => m.kind === "video" || m.kind === "gif").length;

  console.log(`${bundle.platform} 게시글 · ${bundle.type}`);
  console.log(`${who}${name} · ${bundle.postedAt ?? "날짜 없음"}${bundle.lang ? ` · ${bundle.lang}` : ""}`);
  console.log(bundle.url);
  console.log(`파트: ${parts}`);
  console.log(`미디어: 이미지 ${images}장, 영상 ${videos}개`);
  if (bundle.warnings.length) console.log(`경고: ${bundle.warnings.join(", ")}`);
  console.log("");
  console.log(`출력: ${outDir}`);
  console.log(`  ${path.join(outDir, "bundle.json")}`);
  console.log(`  ${path.join(outDir, "body.md")}`);
  for (const m of bundle.media) {
    if (m.file) console.log(`  ${m.contextFile ?? m.file}`);
    else if (m.poster) console.log(`  ${m.poster} (${m.kind} 포스터)`);
  }
  if (videos) console.log(`\n영상 프레임: x.mjs media "${bundle.url}" --frames 8`);
}

async function cmdPost(positional, flags) {
  const input = positional[0];
  if (!input) throw new XFetchError("게시글 URL이나 ID가 필요합니다.", { code: 2 });
  const { bundle, outDir } = await loadPost(input, {
    outDir: typeof flags.out === "string" ? flags.out : undefined,
    media: !flags["no-media"],
    maxBytes: intFlag(flags, "max-bytes", 25 * 1024 * 1024),
    ctxEdge: intFlag(flags, "ctx-edge", 1568),
  });
  if (flags.json) console.log(JSON.stringify(bundle, null, 2));
  else printSummary({ bundle, outDir });
}

async function cmdMedia(positional, flags) {
  const input = positional[0];
  if (!input) throw new XFetchError("게시글 URL이나 ID가 필요합니다.", { code: 2 });
  const id = parseInput(input);
  const outDir = typeof flags.out === "string" ? path.resolve(flags.out) : path.join(process.cwd(), `x-media-${id}`);
  const { bundle } = await loadPost(input, { outDir: path.join(outDir, ".post"), media: false });

  const videos = bundle.media.filter((m) => m.kind === "video" || m.kind === "gif");
  if (!videos.length) {
    console.log("이 게시글에는 영상이 없습니다.");
    return;
  }
  if (!hasFfmpeg()) throw new XFetchError("ffmpeg가 필요합니다.", { code: 3, hint: `FFMPEG=${FFMPEG}` });

  const count = intFlag(flags, "frames", 8);
  const results = [];
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const dir = path.join(outDir, `video-${i + 1}`);
    fs.mkdirSync(dir, { recursive: true });
    const { ok, files, stderr } = await extractFrames(v, dir, { count, durationMs: v.durationMs });
    const entry = { video: i + 1, url: v.remoteUrl, durationMs: v.durationMs, frames: files };
    if (flags.audio) {
      const audio = path.join(dir, "audio.m4a");
      if (await extractAudio(v, audio)) entry.audio = audio;
    }
    if (!ok) entry.error = stderr;
    results.push(entry);
  }

  if (flags.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      console.log(`영상 ${r.video}: ${r.frames.length}프레임${r.durationMs ? ` (${Math.round(r.durationMs / 1000)}초)` : ""}`);
      for (const f of r.frames) console.log(`  ${f}`);
      if (r.audio) console.log(`  ${r.audio}`);
      if (r.error) console.log(`  실패: ${r.error}`);
    }
  }
}

async function cmdSearch(positional, flags) {
  const query = positional.join(" ").trim();
  if (!query) throw new XFetchError("검색어가 필요합니다.", { code: 2 });
  const result = await searchX(query, {
    limit: intFlag(flags, "limit", 20),
    sort: flags.sort === "live" ? "live" : "top",
    pages: intFlag(flags, "pages", 1),
    profileDir: typeof flags.profile === "string" ? flags.profile : defaultProfileDir(),
  });
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.items.length) {
    console.log(result.note ?? "결과 없음");
    return;
  }
  for (const it of result.items) {
    const when = it.postedAt ? it.postedAt.slice(0, 10) : "-";
    const kind = it.article ? "article" : it.media.length ? it.media.join("+") : "text";
    console.log(`@${it.author ?? "?"} · ${when} · ${kind}`);
    console.log(it.text.replace(/\n/g, " ").slice(0, 160));
    console.log(it.url);
    console.log("");
  }
  console.log(`${result.items.length}건 (스캔 ${result.scanned}건)`);
}

async function cmdLogin(flags) {
  const profileDir = typeof flags.profile === "string" ? flags.profile : defaultProfileDir();
  const { loggedIn } = await loginX({ profileDir });
  if (loggedIn) console.log(`로그인 확인됨. 프로필: ${profileDir}`);
  else {
    console.error("로그인을 확인하지 못했습니다.");
    process.exitCode = 4;
  }
}

async function cmdDoctor() {
  const lines = [];
  lines.push(`node: ${process.version}`);
  try {
    lines.push(`chromium: ${findChrome()}`);
  } catch (e) {
    lines.push(`chromium: 없음 (${e.message})`);
  }
  lines.push(`ffmpeg: ${hasFfmpeg() ? FFMPEG : "없음"}`);
  lines.push(`ffprobe: ${FFPROBE}`);
  lines.push(`profile: ${defaultProfileDir()}`);
  lines.push(`profile dir: ${fs.existsSync(defaultProfileDir()) ? "있음" : "없음"}`);

  try {
    const browser = await openBrowser({ headless: true });
    try {
      const { cookies } = await browser.cookieJar();
      const ok = (cookies ?? []).some((c) => c.name === "auth_token" && /(^|\.)(x|twitter)\.com$/.test(c.domain ?? ""));
      lines.push(`logged in: ${ok ? "예 (검색 가능)" : "아니오 (읽기는 로그인 없이 가능)"}`);
    } finally {
      await browser.close();
    }
  } catch (e) {
    lines.push(`browser check: 실패 (${e.message})`);
  }

  console.log(lines.join("\n"));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "-h" || command === "--help" || command === "help") {
    console.log(HELP);
    return;
  }
  const { positional, flags } = parseArgs(rest);
  switch (command) {
    case "post":
      return cmdPost(positional, flags);
    case "media":
      return cmdMedia(positional, flags);
    case "search":
      return cmdSearch(positional, flags);
    case "login":
      return cmdLogin(flags);
    case "doctor":
      return cmdDoctor();
    default:
      throw new XFetchError(`알 수 없는 명령: ${command}\n\n${HELP}`, { code: 2 });
  }
}

main().catch((e) => {
  if (e instanceof XFetchError || e instanceof AuthRequiredError) {
    console.error(`error: ${e.message}`);
    if (e.hint) console.error(`hint: ${e.hint}`);
    process.exitCode = e.code;
    return;
  }
  console.error(`error: ${e?.stack ?? e}`);
  process.exitCode = 1;
});
