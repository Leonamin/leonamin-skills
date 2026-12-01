// X 게시글 파서.
//
// 로그아웃 상태의 X는 게시글 페이지 HTML 안에 TweetDetail GraphQL 응답을
// 자바스크립트 문자열 리터럴로 직렬화해 넣는다. 그 리터럴을 꺼내면 원글,
// 작성자의 이어쓰기 사슬, 인용 글, Article 본문까지 한 번에 얻을 수 있다.
// 이 파일은 Leonamin/bakje의 src/lib/adapters/x.ts를 읽기용으로 옮긴 것이며,
// 아카이빙 쪽 동작(DB·번역·30MB 저장 한도)은 들어 있지 않다.

const MAX_VIDEO_BITRATE = 5_000_000;

/** 따옴표로 시작하는 JS/JSON 문자열 리터럴 본문을 끝까지 읽는다. */
export function readJsString(src, quoteIdx) {
  if (src[quoteIdx] !== '"') return null;
  let out = "";
  let i = quoteIdx + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      out += c + src[i + 1];
      i += 2;
      continue;
    }
    if (c === '"') return { body: out, end: i + 1 };
    out += c;
    i += 1;
  }
  return null;
}

/** X의 JS 직렬화는 `<`를 `\x3C`로 내보내는데 JSON에는 \x 이스케이프가 없다. */
export function decodeLiteral(body) {
  return JSON.parse(`"${body.replace(/\\(?:x([0-9A-Fa-f]{2})|[\s\S])/g, (m, h) => (h ? `\\u00${h}` : m))}"`);
}

/**
 * HTML에서 TweetDetail 페이로드를 꺼낸다.
 * 반환값은 `threaded_conversation_with_injections_v2`가 있는 응답을 우선하고,
 * 없으면 마지막 수단으로 다른 페이로드(단일 트윗 뷰)를 돌려준다.
 */
export function extractTweetDetail(html) {
  let fallback = null;
  let from = 0;
  for (;;) {
    const at = html.indexOf('value:"', from);
    if (at < 0) break;
    from = at + 7;
    const lit = readJsString(html, at + 6);
    if (!lit) continue;
    try {
      const text = decodeLiteral(lit.body);
      if (!text.trimStart().startsWith("{")) continue;
      const parsed = JSON.parse(text);
      if (!parsed?.data) continue;
      if (parsed.data.threaded_conversation_with_injections_v2) return parsed;
      if (!fallback) fallback = parsed;
    } catch {
      /* 원하는 페이로드가 아니다 */
    }
  }
  return fallback;
}

function unwrap(result) {
  if (!result) return null;
  if (result.result && result.result.rest_id) return unwrap(result.result);
  if (result.tweet && result.tweet.rest_id) return result.tweet;
  return result;
}

/** 장문 노트(`note_tweet`)가 있으면 그쪽이 280자 잘림 없는 전문이다. */
function pickText(node) {
  const note = node?.note_tweet?.note_tweet_results?.result?.text;
  if (typeof note === "string" && note.trim()) return { text: note, fromNote: true };
  const legacyFull = node?.legacy?.full_text;
  if (typeof legacyFull === "string" && legacyFull.trim()) return { text: legacyFull, fromNote: false };
  const detailFull = node?.details?.full_text;
  if (typeof detailFull === "string") return { text: detailFull, fromNote: false };
  return { text: "", fromNote: false };
}

export function bestVideoUrl(media) {
  const variants =
    media?.video_info?.variants ??
    media?.videoInfo?.variants ??
    media?.variants ??
    media?.media_url_https_variants ??
    [];
  const mp4 = variants
    .filter((v) => typeof v?.url === "string" && (v.content_type === "video/mp4" || /\.mp4($|\?)/.test(v.url)))
    .map((v) => ({ url: v.url, rate: (v.bitrate ?? v.bit_rate ?? 0) || 0 }))
    .sort((a, b) => b.rate - a.rate);
  // 읽기용이라 아카이빙보다 화질을 조금 더 허용한다. 상한을 넘으면 가장 낮은 변형을 쓴다.
  return (mp4.find((v) => v.rate <= MAX_VIDEO_BITRATE) ?? mp4[mp4.length - 1])?.url ?? null;
}

function mediaOf(node) {
  const list = node?.media_entities2 ?? node?.legacy?.extended_entities?.media ?? node?.legacy?.entities?.media ?? [];
  const out = [];
  list.forEach((m, i) => {
    if (!m) return;
    const type = String(m.type ?? "");
    if (type === "photo") {
      const url = m.media_url_https ?? m.media_url ?? null;
      if (url) {
        out.push({
          kind: "image",
          remoteUrl: url.includes("?") ? url : `${url}?format=jpg&name=large`,
          width: m.original_info?.width ?? null,
          height: m.original_info?.height ?? null,
          ordinal: i,
        });
      }
      return;
    }
    const video = bestVideoUrl(m);
    if (video) {
      out.push({
        kind: type === "animated_gif" ? "gif" : "video",
        remoteUrl: video,
        width: m.original_info?.width ?? null,
        height: m.original_info?.height ?? null,
        durationMs: m.video_info?.duration_millis ?? null,
        ordinal: i,
      });
    }
  });
  return out;
}

function toNode(raw, displayType) {
  const node = unwrap(raw);
  if (!node?.rest_id) return null;
  const user = node.core?.user_results?.result ?? node.user ?? {};
  const handle = user.core?.screen_name ?? user.legacy?.screen_name ?? node.user?.screen_name ?? null;
  const name = user.core?.name ?? user.legacy?.name ?? node.user?.name ?? null;
  const avatar = user.avatar?.image_url ?? user.legacy?.profile_image_url_https ?? null;
  const createdMs = node.details?.created_at_ms ?? null;
  const counts = node.counts ?? {};
  const { text, fromNote } = pickText(node);
  return {
    id: String(node.rest_id),
    author: handle,
    authorName: name,
    avatar,
    text,
    fromNote,
    createdAt:
      typeof createdMs === "number"
        ? new Date(createdMs).toISOString()
        : node.legacy?.created_at
          ? new Date(node.legacy.created_at).toISOString()
          : null,
    lang: node.legacy?.lang ?? node.details?.lang ?? null,
    replyTo: node.reply_to_results?.rest_id ?? node.legacy?.in_reply_to_status_id_str ?? null,
    displayType,
    media: mediaOf(node),
    metrics: {
      likes: counts.favorite_count ?? node.favorite_count ?? null,
      replies: counts.reply_count ?? null,
      reposts: counts.retweet_count ?? null,
      views: node.views?.count ? Number(node.views.count) : null,
    },
    quoted: undefined,
    // 리포스트는 원글을 꺼내 읽는 편이 낫다. 감싼 사람은 따로 기록한다.
    repostOf: node.legacy?.retweeted_status_result?.result
      ? toNode(node.legacy.retweeted_status_result.result, null)
      : undefined,
    articleTitle: node.article?.article_results?.result?.title,
  };
}

/** 타임라인 instructions에서 트윗 노드를 모은다. 검색 응답에도 같은 모양이 쓰인다. */
export function collectFromInstructions(instructions) {
  const nodes = new Map();

  const visitContent = (content, displayType) => {
    const tw = content?.itemContent?.tweet_results?.result ?? content?.tweet_results?.result;
    if (!tw) return;
    const node = toNode(tw, content?.display_type ?? displayType ?? null);
    if (!node) return;
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };

  for (const ins of instructions ?? []) {
    for (const entry of ins?.entries ?? []) {
      const dt = entry?.content?.display_type ?? null;
      visitContent(entry?.content?.content ?? entry?.content, dt);
      for (const item of entry?.content?.items ?? []) {
        visitContent(item?.item?.content ?? item?.item, item?.item?.content?.display_type ?? dt);
      }
    }
  }

  // 인용 글은 각 트윗 노드 옆에 함께 실려 온다.
  for (const ins of instructions ?? []) {
    for (const entry of ins?.entries ?? []) {
      const bag = [entry?.content?.content, entry?.content];
      for (const item of entry?.content?.items ?? []) bag.push(item?.item?.content ?? item?.item);
      for (const c of bag) {
        const tw = unwrap(c?.itemContent?.tweet_results?.result);
        if (!tw?.rest_id) continue;
        const q = tw.quoted_status_result?.result ?? tw.quoted_tweet_results?.result;
        const qn = q ? toNode(q, null) : null;
        const existing = nodes.get(String(tw.rest_id));
        if (qn && existing && !existing.quoted) existing.quoted = qn;
      }
    }
  }
  return nodes;
}

export function collectNodes(data) {
  const instructions =
    data?.data?.threaded_conversation_with_injections_v2?.instructions ?? data?.data?.tweetResult?.instructions ?? [];

  const nodes = collectFromInstructions(instructions);

  // 새 SSR 형식은 인용 글을 tweet_result_by_rest_id 쪽에만 싣는다.
  const solo = unwrap(data?.data?.tweet_result_by_rest_id?.result);
  const sq = solo?.quoted_status_result?.result ?? solo?.quoted_tweet_results?.result;
  const existing = solo?.rest_id ? nodes.get(String(solo.rest_id)) : undefined;
  if (sq && existing && !existing.quoted) existing.quoted = toNode(sq, null) ?? undefined;
  return nodes;
}

function cleanText(text, node) {
  let out = text;
  // 미디어를 이미 보존했다면 남는 t.co 링크는 잡음이다.
  if (node.media.length) {
    out = out.replace(/\s*https:\/\/t\.co\/\w+$/g, "");
  }
  return out.replace(/\u200b/g, "").trim();
}

/**
 * Article 트윗의 페이지에는 draft.js 비슷한 블록 목록(`articleDocument.contentKey`)이
 * 이스케이프된 JS 문자열로 실려 있다. 코드 블록은 같은 페이지의 `highlights`에
 * "<블록 번호>:<언어><코드>" 키로 따로 있다.
 */
export function extractArticle(html) {
  const m = /articleDocument:\$R\[\d+\]=\{contentKey:("(?:[^"\\]|\\.)*")/.exec(html);
  if (!m) return null;
  let blocks;
  try {
    blocks = JSON.parse(JSON.parse(m[1]));
  } catch {
    return null;
  }
  if (!Array.isArray(blocks)) return null;

  const code = new Map();
  const hl = html.indexOf("highlights:", m.index);
  if (hl >= 0) {
    const langs = "bash|shell|sh|json|markdown|md|text|python|javascript|js|typescript|ts|tsx|jsx|yaml|yml|toml|html|css|sql|diff|";
    const re = new RegExp(`"(\\d+):(${langs})((?:[^"\\\\]|\\\\.)*)":\\$R\\[`, "g");
    for (const k of html.slice(hl, hl + 2_000_000).matchAll(re)) {
      try {
        code.set(Number(k[1]), "```" + k[2] + "\n" + JSON.parse(`"${k[3]}"`) + "\n```");
      } catch {
        /* 해당 블록은 건너뛴다 */
      }
    }
  }

  const art = articleResult(html);
  const ranges = (art?.content_state?.blocks ?? []).map((b) => b.entity_ranges ?? []);
  const entities = new Map((art?.content_state?.entity_map ?? []).map((e) => [String(e.key), e.value]));
  const mediaUrls = new Map(
    (art?.media_entities ?? [])
      .map((m) => [String(m.media_id), articleMediaOf(m.media_info)?.remoteUrl])
      .filter((e) => e[1]),
  );

  // 같은 줄 안의 링크는 [글자](주소)로, 이미지·영상·임베드 트윗은 블록 자리에 한 줄로 남긴다.
  const inline = (i, text) => {
    for (const r of [...(ranges[i] ?? [])].sort((a, b) => b.offset - a.offset)) {
      const e = entities.get(String(r.key));
      if (e?.type !== "LINK" || !e.data?.url) continue;
      text = `${text.slice(0, r.offset)}[${text.slice(r.offset, r.offset + r.length)}](${e.data.url})${text.slice(r.offset + r.length)}`;
    }
    return text;
  };
  const atomic = (i) => {
    const e = entities.get(String(ranges[i]?.[0]?.key));
    if (e?.type === "MEDIA") {
      return (e.data?.media_items ?? [])
        .map((it) => mediaUrls.get(String(it.media_id)))
        .filter(Boolean)
        .map((u) => `![](${u})`)
        .join("\n");
    }
    return e?.type === "TWEET" && e.data?.tweet_id ? `https://x.com/i/status/${e.data.tweet_id}` : "";
  };

  let n = 0;
  return blocks
    .map(([, type, raw], i) => {
      if (type === "atomic") return code.get(i) || atomic(i);
      const text = inline(i, raw ?? "");
      if (type === "header-one" || type === "header-two") return `## ${text}`;
      if (type === "header-three") return `### ${text}`;
      if (type === "unordered-list-item") return `- ${text}`;
      if (type === "ordered-list-item") return `${++n}. ${text}`;
      return text;
    })
    .filter(Boolean)
    .join("\n\n");
}

/** `ArticleByTweetId` 응답의 Article. 링크·미디어 자리 정보(entity_map)와 미디어 목록이 여기에만 있다. */
export function articleResult(html) {
  const at = html.indexOf('name:"ArticleByTweetId"');
  const v = at < 0 ? -1 : html.indexOf('value:"', at);
  if (v < 0) return null;
  const lit = readJsString(html, v + 6);
  if (!lit) return null;
  try {
    return (
      JSON.parse(decodeLiteral(lit.body))?.data?.tweet_result_by_rest_id?.result?.article?.article_results?.result ?? null
    );
  } catch {
    return null;
  }
}

function articleMediaOf(info) {
  if (info?.__typename === "ApiImage" && info.original_img_url) {
    return {
      kind: "image",
      remoteUrl: info.original_img_url,
      width: info.original_img_width ?? null,
      height: info.original_img_height ?? null,
    };
  }
  const url = info?.variants ? bestVideoUrl(info) : null;
  if (!url) return null;
  return {
    kind: info.__typename === "ApiGif" ? "gif" : "video",
    remoteUrl: url,
    width: info.preview_image?.original_img_width ?? null,
    height: info.preview_image?.original_img_height ?? null,
  };
}

/** Article 안의 이미지·영상. 본문과 달리 `ArticleByTweetId` 응답에만 실려 있다. */
export function extractArticleMedia(html) {
  const out = [];
  (articleResult(html)?.media_entities ?? []).forEach((m, i) => {
    const ref = articleMediaOf(m?.media_info);
    if (ref) out.push({ ...ref, ordinal: i });
  });
  return out;
}

/** 본문을 따로 가져와야 하는 Article 트윗 id (원글 자신, 인용 글). */
export function articleTweetIds(payload, nativeId) {
  const focal = collectNodes(payload).get(nativeId);
  return [focal, focal?.quoted].filter((n) => n?.articleTitle).map((n) => n.id);
}

/** 로그인 없이는 볼 수 없는 연령 제한 게시글이면 true. X는 본문 대신 BlurredMediaTombstone을 준다. */
export function isAgeRestricted(payload) {
  return JSON.stringify(payload ?? null).includes('"BlurredMediaTombstone"');
}

function partFrom(node, kind, articles, articleMedia) {
  const article = articles?.get(node.id);
  return {
    kind,
    text: article ? `# ${node.articleTitle}\n\n${article}` : cleanText(node.text, node),
    sourceUrl: `https://x.com/${node.author ?? "i"}/status/${node.id}`,
    postedAt: node.createdAt,
    format: article ? "markdown" : undefined,
    media: [...node.media, ...(articleMedia?.get(node.id) ?? [])].map((m, i) => ({ ...m, ordinal: i })),
  };
}

/**
 * 페이로드에서 읽을 부분을 조립한다.
 * - 원글
 * - 원글이 답글이면 부모(맥락)
 * - 작성자가 자기 글에 이어 붙인 사슬(타래)
 * - 인용/리포스트 원본
 * 남의 댓글과 댓글의 댓글은 대화를 오염시키므로 넣지 않는다.
 */
export function parseX(payload, nativeId, { articles, articleMedia } = {}) {
  const nodes = collectNodes(payload);
  let focal = nodes.get(String(nativeId));
  if (!focal) return null;

  // 리포스트면 원글을 읽는다.
  let repostedBy = null;
  if (focal.repostOf) {
    repostedBy = focal.author;
    focal = focal.repostOf;
  }

  const parts = [];

  if (focal.replyTo) {
    const parent = nodes.get(focal.replyTo);
    if (parent && parent.author !== focal.author) parts.push(partFrom(parent, "parent_context", articles, articleMedia));
  }

  parts.push(partFrom(focal, "main", articles, articleMedia));

  const chain = [];
  let cursor = focal;
  const guard = new Set([focal.id]);
  for (let i = 0; i < 30; i++) {
    const next = [...nodes.values()].find(
      (n) => n.replyTo === cursor.id && n.author === focal.author && !guard.has(n.id),
    );
    if (!next) break;
    guard.add(next.id);
    chain.push(next);
    cursor = next;
  }
  chain.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  for (const n of chain) parts.push(partFrom(n, "continuation", articles, articleMedia));

  if (focal.quoted) parts.push(partFrom(focal.quoted, "quoted", articles, articleMedia));

  return {
    platform: "x",
    nativeId: String(focal.id),
    canonicalUrl: `https://x.com/${focal.author ?? "i"}/status/${focal.id}`,
    authorHandle: focal.author,
    authorName: focal.authorName,
    authorAvatar: focal.avatar,
    title: null,
    postedAt: focal.createdAt,
    lang: focal.lang,
    metrics: focal.metrics,
    parts,
    _flags: {
      fromNote: focal.fromNote,
      articleTitle: focal.articleTitle ?? null,
      hasArticleBody: Boolean(articles?.get(focal.id)),
      chainLength: chain.length,
      hasText: Boolean(focal.text.trim()),
      hasMedia: focal.media.length > 0,
      repostedBy,
    },
  };
}

/** SSR 페이로드를 못 얻었을 때의 단일 게시글 뷰. 타래·맥락·Article은 없다. */
export function parseXSyndication(t, nativeId) {
  if (!t?.text) return null;
  const media = [];
  (t.mediaDetails ?? []).forEach((m, i) => {
    if (m.type === "photo") {
      media.push({
        kind: "image",
        remoteUrl: m.media_url_https,
        width: m.original_info?.width ?? null,
        height: m.original_info?.height ?? null,
        ordinal: i,
      });
    } else {
      const v = bestVideoUrl(m);
      if (v) media.push({ kind: "video", remoteUrl: v, ordinal: i });
    }
  });
  return {
    platform: "x",
    nativeId: String(nativeId),
    canonicalUrl: `https://x.com/${t.user?.screen_name ?? "i"}/status/${nativeId}`,
    authorHandle: t.user?.screen_name ?? null,
    authorName: t.user?.name ?? null,
    authorAvatar: t.user?.profile_image_url_https ?? null,
    title: null,
    postedAt: t.created_at ? new Date(t.created_at).toISOString() : null,
    lang: t.lang ?? null,
    metrics: { likes: t.favorite_count ?? null, views: t.view_count ?? null },
    parts: [
      {
        kind: "main",
        text: t.text,
        sourceUrl: `https://x.com/i/status/${nativeId}`,
        postedAt: null,
        media,
      },
    ],
    _flags: { syndication: true },
  };
}

/** 읽는 쪽이 바로 알 수 있도록 게시글 종류를 하나로 정한다. */
export function classify(parsed) {
  const f = parsed._flags ?? {};
  if (f.articleTitle) return "article";
  if (f.chainLength > 0) return "thread";
  if (f.fromNote) return "note";
  if (f.repostedBy) return "repost";
  if (!f.hasText && f.hasMedia) return "media_only";
  return "tweet";
}
