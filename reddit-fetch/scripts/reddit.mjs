#!/usr/bin/env node
// Reddit 게시글 읽기 CLI. JSON이 막히면 저장 프로필을 가진 브라우저로 내려간다.

import fs from "node:fs";
import path from "node:path";
import { loadPost, searchReddit, setup, RedditFetchError } from "./fetch.mjs";
import { extractAudio, extractFrames, FFMPEG, FFPROBE, hasFfmpeg } from "./media.mjs";
import { defaultProfileDir, findChrome, openBrowser } from "./browser.mjs";
import { parseInput } from "./parse.mjs";

const HELP = `reddit-fetch — Reddit 게시글 읽기

  reddit.mjs post <url|id> [--out DIR] [--no-media] [--browser] [--json]
      게시글 하나를 읽어 bundle.json과 body.md로 만든다.
      기본값: 이미지는 내려받고, 영상은 포스터 한 장만 만든다.

  reddit.mjs media <url|id> [--frames N] [--audio] [--out DIR] [--json]
      영상에서 프레임을 뽑는다. 원본 영상은 저장하지 않는다.

  reddit.mjs search "<쿼리>" [--sub SUBREDDIT] [--sort relevance|top|new] [--time all|year|month|week] [--limit N] [--json]
      전체 또는 서브레딧 안에서 검색한다.

  reddit.mjs setup [--profile DIR]
      headed 브라우저에서 Reddit 챌린지를 한 번 통과한다. 쿠키는 프로필 폴더에만 남는다.

  reddit.mjs doctor
      Chromium·ffmpeg·Reddit 접근 상태를 점검한다.

환경 변수
  REDDIT_FETCH_CHROME      Chromium 실행 파일 경로
  REDDIT_FETCH_PROFILE     브라우저 프로필 폴더
  REDDIT_FETCH_NO_SANDBOX  1이면 --no-sandbox 로 실행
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
  console.log(`${bundle.platform} 게시글 · ${bundle.type}`);
  console.log(bundle.title ?? "(제목 없음)");
  console.log(
    `${who}${bundle.subreddit ? ` · ${bundle.subreddit}` : ""} · ${bundle.postedAt ?? "날짜 없음"}`,
  );
  console.log(bundle.url);
  console.log(`파트: ${bundle.parts.map((p) => `${p.kind}:${p.text.length}자`).join(", ")}`);
  console.log(`댓글: ${bundle.comments.length}개 · 미디어: ${bundle.media.length}개`);
  if (bundle.warnings.length) console.log(`경고: ${bundle.warnings.join(", ")}`);
  console.log("");
  console.log(`출력: ${outDir}`);
  console.log(`  ${path.join(outDir, "bundle.json")}`);
  console.log(`  ${path.join(outDir, "body.md")}`);
  for (const m of bundle.media) {
    if (m.file) console.log(`  ${m.contextFile ?? m.file}`);
    else if (m.poster) console.log(`  ${m.poster} (${m.kind} 포스터)`);
  }
  if (bundle.media.some((m) => m.kind === "video" || m.kind === "gif")) {
    console.log(`\n영상 프레임: reddit.mjs media "${bundle.url}" --frames 8`);
  }
}

async function cmdPost(positional, flags) {
  const input = positional[0];
  if (!input) throw new RedditFetchError("게시글 URL이나 ID가 필요합니다.", { code: 2 });
  const { bundle, outDir } = await loadPost(input, {
    outDir: typeof flags.out === "string" ? flags.out : undefined,
    media: !flags["no-media"],
    browser: Boolean(flags.browser),
    profileDir: typeof flags.profile === "string" ? flags.profile : undefined,
    maxComments: intFlag(flags, "max-comments", 30),
    maxBytes: intFlag(flags, "max-bytes", 25 * 1024 * 1024),
    ctxEdge: intFlag(flags, "ctx-edge", 1568),
  });
  if (flags.json) console.log(JSON.stringify(bundle, null, 2));
  else printSummary({ bundle, outDir });
}

async function cmdMedia(positional, flags) {
  const input = positional[0];
  if (!input) throw new RedditFetchError("게시글 URL이나 ID가 필요합니다.", { code: 2 });
  let id;
  try {
    id = parseInput(input).id ?? "post";
  } catch {
    id = "post";
  }
  const outDir = typeof flags.out === "string" ? path.resolve(flags.out) : path.join(process.cwd(), `reddit-media-${id}`);
  const { bundle } = await loadPost(input, {
    outDir: path.join(outDir, ".post"),
    media: false,
    browser: Boolean(flags.browser),
    profileDir: typeof flags.profile === "string" ? flags.profile : undefined,
  });

  const videos = bundle.media.filter((m) => m.kind === "video" || m.kind === "gif");
  if (!videos.length) {
    console.log("이 게시글에는 영상이 없습니다.");
    return;
  }
  if (!hasFfmpeg()) throw new RedditFetchError("ffmpeg가 필요합니다.", { code: 3, hint: `FFMPEG=${FFMPEG}` });

  const count = intFlag(flags, "frames", 8);
  const results = [];
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const dir = path.join(outDir, `video-${i + 1}`);
    fs.mkdirSync(dir, { recursive: true });
    const { ok, files, stderr } = await extractFrames(v, dir, { count, durationMs: v.durationMs });
    const entry = { video: i + 1, url: v.remoteUrl, frames: files };
    if (flags.audio) {
      const audio = path.join(dir, "audio.m4a");
      if (await extractAudio(v, audio)) entry.audio = audio;
    }
    if (!ok) entry.error = stderr;
    results.push(entry);
  }

  if (flags.json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  for (const r of results) {
    console.log(`영상 ${r.video}: ${r.frames.length}프레임`);
    for (const f of r.frames) console.log(`  ${f}`);
    if (r.audio) console.log(`  ${r.audio}`);
    if (r.error) console.log(`  실패: ${r.error}`);
  }
}

async function cmdSearch(positional, flags) {
  const query = positional.join(" ").trim();
  if (!query) throw new RedditFetchError("검색어가 필요합니다.", { code: 2 });
  const result = await searchReddit(query, {
    subreddit: typeof flags.sub === "string" ? flags.sub.replace(/^r\//, "") : undefined,
    sort: typeof flags.sort === "string" ? flags.sort : "relevance",
    time: typeof flags.time === "string" ? flags.time : "all",
    limit: intFlag(flags, "limit", 25),
    browser: Boolean(flags.browser),
    profileDir: typeof flags.profile === "string" ? flags.profile : undefined,
  });

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.items.length) {
    console.log("결과 없음");
    return;
  }
  for (const it of result.items) {
    const when = it.createdAt ? it.createdAt.slice(0, 10) : "-";
    console.log(`${it.subreddit ?? ""} · ${when} · ${it.type ?? "-"} · ♥ ${it.score ?? "-"} · 💬 ${it.comments ?? "-"}`);
    console.log(it.title ?? "(제목 없음)");
    console.log(it.url ?? "");
    console.log("");
  }
  console.log(`${result.items.length}건 (${result.source})`);
}

async function cmdSetup(flags) {
  const profileDir = typeof flags.profile === "string" ? flags.profile : defaultProfileDir();
  const { ok } = await setup({ profileDir });
  if (ok) console.log(`Reddit 접근 확인됨. 프로필: ${profileDir}`);
  else {
    console.error("챌린지를 통과하지 못했습니다.");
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
      const page = await browser.openPage("about:blank");
      await page.navigate("https://www.reddit.com/r/programming/");
      const count = await page.evaluate("document.querySelectorAll('shreddit-post').length");
      const title = await page.evaluate("document.title");
      lines.push(
        count > 0
          ? `reddit: 정상 (${count}개 게시글)`
          : `reddit: 차단됨 (${String(title).slice(0, 40)}) — reddit.mjs setup 필요`,
      );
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
    case "setup":
      return cmdSetup(flags);
    case "doctor":
      return cmdDoctor();
    default:
      throw new RedditFetchError(`알 수 없는 명령: ${command}\n\n${HELP}`, { code: 2 });
  }
}

main().catch((e) => {
  if (e instanceof RedditFetchError) {
    console.error(`error: ${e.message}`);
    if (e.hint) console.error(`hint: ${e.hint}`);
    process.exitCode = e.code;
    return;
  }
  console.error(`error: ${e?.stack ?? e}`);
  process.exitCode = 1;
});
