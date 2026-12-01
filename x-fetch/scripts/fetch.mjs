// X 페이지를 가져와 bundle.json으로 조립한다.
// 읽기용이라 로그인 없이 SSR HTML만 쓴다. 브라우저도 필요 없다.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  articleTweetIds,
  classify,
  extractArticle,
  extractArticleMedia,
  extractTweetDetail,
  isAgeRestricted,
  parseX,
  parseXSyndication,
} from "./parse.mjs";
import { attachMedia } from "./media.mjs";
import { renderMarkdown } from "./render.mjs";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export class XFetchError extends Error {
  constructor(message, { code = 3, hint } = {}) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

/** URL·짧은 링크·ID를 게시글 ID로 정규화한다. */
export function parseInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new XFetchError("게시글 URL이나 ID가 필요합니다.", { code: 2 });
  if (/^\d{5,25}$/.test(raw)) return raw;
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const m =
    /(?:^|\/\/)(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:i\/web\/)?(?:[A-Za-z0-9_]+\/status|i\/status|status)\/(\d+)/i.exec(
      url,
    );
  if (m) return m[1];
  throw new XFetchError(`X 게시글 URL이 아닙니다: ${raw}`, { code: 2 });
}

async function get(url, { accept = "text/html,application/xhtml+xml" } = {}) {
  const res = await fetch(url, {
    headers: {
      "user-agent": UA,
      accept,
      "accept-language": "en-US,en;q=0.9,ko;q=0.8",
      "cache-control": "no-cache",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  return { res, body: await res.text() };
}

export async function fetchPostPage(id) {
  const url = `https://x.com/i/status/${id}`;
  const { res, body } = await get(url);
  return { url, finalUrl: res.url, status: res.status, html: body };
}

export async function fetchSyndication(id) {
  try {
    const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=a`, {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function defaultOutDir(id) {
  return path.join(os.tmpdir(), "x-fetch", `x-${id}`);
}

/**
 * 게시글 하나를 읽어 번들을 만든다.
 * @param {string} input URL 또는 ID
 * @param {{ outDir?: string, media?: boolean, maxBytes?: number, ctxEdge?: number, maxFrames?: number }} opts
 */
export async function loadPost(input, opts = {}) {
  const id = parseInput(input);
  const outDir = opts.outDir ? path.resolve(opts.outDir) : defaultOutDir(id);
  const mediaDir = path.join(outDir, "media");
  fs.mkdirSync(outDir, { recursive: true });

  const warnings = [];
  const page = await fetchPostPage(id);
  if (page.status === 404 || page.status === 410) {
    throw new XFetchError("게시글이 삭제되었거나 존재하지 않습니다.", { hint: `status ${page.status}` });
  }
  fs.writeFileSync(path.join(outDir, "page.html"), page.html, "utf8");

  let payload = extractTweetDetail(page.html);
  let parsed = null;

  if (payload && isAgeRestricted(payload)) {
    warnings.push("age_restricted");
  }

  if (payload) {
    // Article 본문은 그 트윗 자신의 페이지에만 있다. 인용된 Article은 한 번 더 가져온다.
    const articles = new Map();
    const articleMedia = new Map();
    for (const articleId of articleTweetIds(payload, id)) {
      const html = articleId === id ? page.html : (await fetchPostPage(articleId)).html;
      const text = extractArticle(html);
      const media = extractArticleMedia(html);
      if (text) articles.set(articleId, text);
      if (media.length) articleMedia.set(articleId, media);
      if (!text) warnings.push("article_body_missing");
    }
    parsed = parseX(payload, id, { articles, articleMedia });
  }

  if (!parsed) {
    const synd = await fetchSyndication(id);
    parsed = synd ? parseXSyndication(synd, id) : null;
    if (parsed) warnings.push("partial_syndication");
  }

  if (!parsed) {
    throw new XFetchError("게시글을 파싱하지 못했습니다. 비공개이거나 삭제되었을 수 있습니다.", {
      hint: "브라우저에서는 보이면 X_FETCH_PROFILE로 로그인한 뒤 다시 시도하세요.",
    });
  }

  const type = classify(parsed);
  const { _flags, ...post } = parsed;

  const media = opts.media === false ? { warnings: [] } : await attachMedia(parsed.parts, mediaDir, opts);
  warnings.push(...media.warnings);

  const bundle = {
    schema: "sns.post/1",
    platform: "x",
    type,
    id: post.nativeId,
    url: post.canonicalUrl,
    author: {
      handle: post.authorHandle,
      name: post.authorName,
      avatarUrl: post.authorAvatar,
    },
    postedAt: post.postedAt,
    lang: post.lang,
    metrics: post.metrics,
    flags: {
      ..._flags,
      repostedBy: _flags?.repostedBy ?? null,
    },
    parts: post.parts,
    media: parsed.parts.flatMap((p, i) =>
      p.media.map((m) => ({
        part: i,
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
    ),
    warnings: [...new Set(warnings)],
    fetchedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(outDir, "bundle.json"), JSON.stringify(bundle, null, 2), "utf8");
  fs.writeFileSync(path.join(outDir, "body.md"), renderMarkdown(bundle), "utf8");

  return { bundle, outDir };
}
