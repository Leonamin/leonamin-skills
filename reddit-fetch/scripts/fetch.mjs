// Reddit 게시글을 가져와 bundle.json으로 조립한다.
// JSON이 막히면 브라우저 DOM으로 내려간다. Reddit은 같은 IP에 챌린지를 자주 낸다.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openBrowser, defaultProfileDir } from "./browser.mjs";
import {
  REDDIT_EXTRACTOR,
  REDDIT_SEARCH_EXTRACTOR,
  buildPost,
  parseDomPost,
  parseInput,
  parseJsonPost,
} from "./parse.mjs";
import { attachMedia } from "./media.mjs";
import { renderMarkdown } from "./render.mjs";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export class RedditFetchError extends Error {
  constructor(message, { code = 3, hint } = {}) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, timeoutMs) {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { blocked: true, status: res.status };
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json")) return { blocked: true, status: res.status };
    return { json: await res.json(), status: res.status };
  } catch (e) {
    return { blocked: true, status: 0, error: String(e?.message ?? e) };
  }
}

async function withPage({ profileDir, headless = true }, fn) {
  const browser = await openBrowser({ headless, profileDir: profileDir ?? defaultProfileDir() });
  try {
    const page = await browser.openPage("about:blank");
    return await fn(page);
  } finally {
    await browser.close();
  }
}

async function waitForPosts(page, timeoutMs = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const count = await page.evaluate(
      "document.querySelectorAll('shreddit-post').length",
    );
    if (count > 0) return true;
    const blocked = await page.evaluate(
      `/prove your humanity|whoa there|blocked|captcha/i.test((document.body && document.body.innerText) || '')`,
    );
    if (blocked) return false;
    await sleep(700);
  }
  return false;
}

export function defaultOutDir(id) {
  return path.join(os.tmpdir(), "reddit-fetch", `reddit-${id}`);
}

async function fetchDomPost(id, opts) {
  return withPage(opts, async (page) => {
    await page.navigate(`https://www.reddit.com/comments/${id}/`);
    const ok = await waitForPosts(page, opts.timeoutMs ?? 15_000);
    if (!ok) return { blocked: true };
    const extract = await page.evaluate(REDDIT_EXTRACTOR);
    if (!extract?.ok) return { blocked: extract?.reason === "reddit_blocked", reason: extract?.reason };
    return { parsed: parseDomPost(extract, id), page };
  });
}

export async function resolveShare(url, opts = {}) {
  return withPage(opts, async (page) => {
    await page.navigate(url);
    const ok = await waitForPosts(page, opts.timeoutMs ?? 15_000);
    if (!ok) {
      throw new RedditFetchError("공유 링크를 여는 데 실패했습니다. Reddit이 챌린지를 요구합니다.", {
        code: 4,
        hint: "`reddit.mjs setup`으로 한 번 통과하세요.",
      });
    }
    const info = await page.evaluate(
      `(() => {
        const el = document.querySelector('shreddit-post');
        const id = el ? (el.getAttribute('id') || '').replace(/^t3_/, '') : null;
        return { id, href: location.href };
      })()`,
    );
    if (!info?.id) throw new RedditFetchError("공유 링크에서 게시글 ID를 찾지 못했습니다.");
    return { id: info.id, url: info.href.replace(/\?.*$/, "") };
  });
}

/**
 * 게시글 하나를 읽어 번들을 만든다.
 * @param {string} input URL 또는 ID
 * @param {{ outDir?: string, media?: boolean, maxBytes?: number, ctxEdge?: number, browser?: boolean, profileDir?: string, maxComments?: number }} opts
 */
export async function loadPost(input, opts = {}) {
  let target;
  try {
    target = parseInput(input);
  } catch (e) {
    throw new RedditFetchError(e.message, { code: 2 });
  }
  let id = target.id;
  let resolvedUrl = null;

  if (target.share) {
    const resolved = await resolveShare(target.url, opts);
    id = resolved.id;
    resolvedUrl = resolved.url;
  }

  const warnings = [];
  let parsed = null;
  let source = null;

  if (!opts.browser) {
    const r = await getJson(`https://www.reddit.com/comments/${id}.json?raw_json=1&limit=200&depth=4&sort=top`, 8_000);
    if (r.json) {
      parsed = parseJsonPost(r.json, id);
      if (parsed) source = "json";
    }
  }

  if (!parsed) {
    const r = await fetchDomPost(id, opts);
    if (!r.parsed) {
      throw new RedditFetchError("Reddit이 요청을 차단했습니다(챌린지 또는 429).", {
        code: 4,
        hint: "`reddit.mjs setup`으로 headed 브라우저에서 한 번 통과한 뒤 다시 시도하세요.",
      });
    }
    parsed = r.parsed;
    source = "browser";
  }

  const outDir = opts.outDir ? path.resolve(opts.outDir) : defaultOutDir(id);
  const mediaDir = path.join(outDir, "media");
  fs.mkdirSync(outDir, { recursive: true });

  const built = buildPost(parsed.post, parsed.comments, { maxComments: opts.maxComments ?? 30 });
  const media = opts.media === false ? { warnings: [] } : await attachMedia(built.parts, mediaDir, opts);
  warnings.push(...media.warnings);

  const bundle = {
    schema: "sns.post/1",
    platform: "reddit",
    type: built.type,
    id: parsed.post.id,
    url: parsed.post.permalink,
    title: parsed.post.title,
    author: { handle: parsed.post.author, name: null, avatarUrl: null },
    subreddit: parsed.post.subreddit,
    postedAt: parsed.post.createdAt,
    lang: null,
    metrics: { likes: parsed.post.score, replies: parsed.post.commentCount },
    parts: built.parts,
    comments: built.comments,
    source,
    flags: { resolvedShare: resolvedUrl },
    media: built.media.map((m) => ({
      part: 0,
      kind: m.kind,
      file: m.file ?? null,
      contextFile: m.contextFile ?? null,
      poster: m.poster ?? null,
      remoteUrl: m.remoteUrl,
      width: m.width ?? null,
      height: m.height ?? null,
      durationMs: m.durationMs ?? null,
      bytes: m.bytes ?? null,
    })),
    warnings: [...new Set(warnings)],
    fetchedAt: new Date().toISOString(),
  };

  if (built.truncated) bundle.warnings.push("comments_truncated");

  fs.writeFileSync(path.join(outDir, "bundle.json"), JSON.stringify(bundle, null, 2), "utf8");
  fs.writeFileSync(path.join(outDir, "body.md"), renderMarkdown(bundle), "utf8");

  return { bundle, outDir };
}

/**
 * 서브레딧 또는 전체 검색.
 * @param {string} query
 * @param {{ subreddit?: string, sort?: string, time?: string, limit?: number, profileDir?: string, browser?: boolean }} opts
 */
export async function searchReddit(query, opts = {}) {
  const { subreddit, sort = "relevance", time = "all", limit = 25, browser = false } = opts;
  const base = subreddit ? `https://www.reddit.com/r/${subreddit}` : "https://www.reddit.com";
  const params = new URLSearchParams({ q: query, sort, t: time, limit: String(limit) });
  if (subreddit) params.set("restrict_sr", "1");

  if (!browser) {
    const r = await getJson(`${base}/search.json?${params}`, 8_000);
    if (r.json) {
      const items = (r.json?.data?.children ?? [])
        .filter((c) => c.kind === "t3")
        .map((c) => {
          const d = c.data;
          return {
            id: d.id,
            url: d.permalink ? `https://www.reddit.com${d.permalink}` : null,
            title: d.title,
            author: d.author,
            subreddit: d.subreddit_name_prefixed,
            score: d.score,
            comments: d.num_comments,
            createdAt: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
            type: d.post_hint ?? (d.is_self ? "self" : "link"),
          };
        });
      return { items, source: "json" };
    }
  }

  return withPage(opts, async (page) => {
    await page.navigate(`${base}/search/?${params}`);
    const ok = await waitForPosts(page, opts.timeoutMs ?? 15_000);
    if (!ok) {
      throw new RedditFetchError("검색이 차단되었습니다(챌린지 또는 429).", {
        code: 4,
        hint: "`reddit.mjs setup`으로 한 번 통과한 뒤 다시 시도하세요.",
      });
    }
    const extract = await page.evaluate(REDDIT_SEARCH_EXTRACTOR);
    if (!extract?.ok) {
      throw new RedditFetchError("검색 결과를 읽지 못했습니다.", { code: 3 });
    }
    const items = extract.posts.slice(0, limit).map((p) => ({
      id: p.id,
      url: p.permalink ? `https://www.reddit.com${p.permalink}` : null,
      title: p.title,
      author: p.author,
      subreddit: p.subreddit,
      score: p.score,
      comments: p.commentCount,
      createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
      type: p.postType ?? "unknown",
    }));
    return { items, source: "browser" };
  });
}

/** headed 브라우저에서 챌린지를 통과하게 한다. 쿠키는 프로필 폴더에 남는다. */
export async function setup({ profileDir = defaultProfileDir(), timeoutMs = 300_000 } = {}) {
  const browser = await openBrowser({ headless: false, profileDir });
  try {
    const page = await browser.openPage("about:blank");
    await page.navigate("https://www.reddit.com/r/programming/");

    const interactive = Boolean(process.stdin.isTTY);
    process.stderr.write(
      interactive
        ? "브라우저에서 챌린지를 통과한 뒤 Enter를 누르세요...\n"
        : "브라우저에서 챌린지를 통과하세요. 최대 5분 확인합니다...\n",
    );

    const entered = interactive
      ? new Promise((resolve) => {
          process.stdin.resume();
          process.stdin.once("data", () => {
            process.stdin.pause();
            resolve(true);
          });
        })
      : new Promise(() => {});

    const polled = (async () => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const count = await page.evaluate("document.querySelectorAll('shreddit-post').length");
        if (count > 0) return true;
        await sleep(2000);
      }
      return false;
    })();

    const first = await Promise.race([entered, polled]);
    const ok =
      first === true
        ? (await page.evaluate("document.querySelectorAll('shreddit-post').length")) > 0
        : false;
    return { ok: Boolean(ok), profileDir };
  } finally {
    await browser.close();
  }
}
