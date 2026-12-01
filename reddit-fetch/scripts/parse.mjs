// Reddit 게시글 파서.
// 두 가지 입력을 받는다: 공식 JSON(.json)과, 브라우저에서 DOM을 뽑은 결과.
// Reddit이 IP를 막으면 JSON이 403이 되므로 DOM 경로가 실제 기본값이 된다.

/** 브라우저 안에서 실행되는 추출기. 문자열이므로 페이지에서 그대로 평가된다. */
export const REDDIT_EXTRACTOR = `(() => {
  const attr = (el, name) => (el && el.getAttribute(name)) || null;
  const post = document.querySelector("shreddit-post");
  if (!post) {
    const text = (document.body && document.body.innerText) || "";
    const reason = /prove your humanity|whoa there|blocked|unusual traffic|captcha/i.test(text)
      ? "reddit_blocked"
      : "no_post_element";
    return { ok: false, reason, post: null, images: [], videos: [], comments: [] };
  }

  const bodyEl = document.querySelector('[slot="text-body"]');
  let body = "";
  if (bodyEl) {
    const blocks = Array.from(bodyEl.querySelectorAll("pre, p, li, h1, h2, h3, h4, blockquote"));
    const text = blocks
      .map((el) => {
        const raw = (el.innerText || "").trim();
        if (!raw) return "";
        if (el.tagName === "PRE") return raw;
        return raw.split("\\n").map((line) => line.trim()).join("\\n");
      })
      .filter(Boolean)
      .join("\\n\\n");
    body = text || (bodyEl.innerText || "").trim();
  }

  const images = [];
  const seen = new Set();
  document.querySelectorAll('[slot="post-media-container"] img, #post-image, figure img, shreddit-gallery-carousel img').forEach((img) => {
    const src = img.currentSrc || img.src;
    if (!src || seen.has(src)) return;
    seen.add(src);
    images.push({ url: src, width: img.naturalWidth || null, height: img.naturalHeight || null });
  });

  const videos = [];
  document.querySelectorAll("shreddit-player, shreddit-player-2, video").forEach((el) => {
    const source = el.querySelector && el.querySelector("source");
    const src = attr(el, "src") || (source && source.getAttribute("src")) || el.src || null;
    if (src && !videos.some((v) => v.url === src)) {
      videos.push({ url: src, width: null, height: null, gif: src.indexOf(".gif") >= 0 || src.indexOf("format=mp4") >= 0 });
    }
  });

  const comments = [];
  document.querySelectorAll("shreddit-comment").forEach((c) => {
    const slot = c.querySelector('[slot="comment"]');
    comments.push({
      id: attr(c, "thingid"),
      author: attr(c, "author"),
      depth: Number(attr(c, "depth") || "-1"),
      score: Number(attr(c, "score") || "") || null,
      stickied: attr(c, "stickied") === "true",
      text: slot ? slot.textContent.trim() : ""
    });
  });

  return {
    ok: true,
    post: {
      id: attr(post, "id"),
      title: attr(post, "post-title"),
      author: attr(post, "author"),
      subreddit: attr(post, "subreddit-prefixed-name"),
      score: Number(attr(post, "score") || "") || null,
      commentCount: Number(attr(post, "comment-count") || "") || null,
      createdAt: attr(post, "created-timestamp"),
      permalink: attr(post, "permalink"),
      contentHref: attr(post, "content-href"),
      postType: attr(post, "post-type"),
      body: (body || "").trim()
    },
    images: images,
    videos: videos,
    comments: comments
  };
})()`;

/** 검색 결과 카드에서만 필요한 필드. */
export const REDDIT_SEARCH_EXTRACTOR = `(() => {
  const attr = (el, name) => (el && el.getAttribute(name)) || null;
  const blocked = !document.querySelector("shreddit-post") && /prove your humanity|whoa there|blocked|captcha/i.test((document.body && document.body.innerText) || "");
  const posts = [];
  document.querySelectorAll("shreddit-post").forEach((p) => {
    const id = (attr(p, "id") || "").replace(/^t3_/, "");
    if (!id) return;
    const title = attr(p, "post-title");
    posts.push({
      id,
      title,
      author: attr(p, "author"),
      subreddit: attr(p, "subreddit-prefixed-name"),
      score: Number(attr(p, "score") || "") || null,
      commentCount: Number(attr(p, "comment-count") || "") || null,
      createdAt: attr(p, "created-timestamp"),
      permalink: attr(p, "permalink"),
      postType: attr(p, "post-type"),
    });
  });
  return { ok: !blocked && posts.length > 0, blocked, posts };
})()`;

export function decodeEntities(s) {
  return String(s ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function parseInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new Error("게시글 URL이나 ID가 필요합니다.");
  if (/^[a-z0-9]{5,10}$/i.test(raw)) return { id: raw.toLowerCase(), share: false };

  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`Reddit 게시글 URL이 아닙니다: ${raw}`);
  }
  const host = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
  const isReddit = host === "reddit.com" || host.endsWith(".reddit.com") || host === "redd.it";
  if (!isReddit) throw new Error(`Reddit 게시글 URL이 아닙니다: ${raw}`);

  const direct = /\/comments\/([a-z0-9]+)/i.exec(parsedUrl.pathname);
  if (direct) return { id: direct[1].toLowerCase(), share: false };

  if (host === "redd.it") {
    const short = /^\/([a-z0-9]+)/i.exec(parsedUrl.pathname);
    if (short) return { id: short[1].toLowerCase(), share: false };
  }

  if (/\/r\/[^/]+\/s\/[A-Za-z0-9]+/.test(parsedUrl.pathname)) {
    return { id: null, share: true, url };
  }
  throw new Error(`Reddit 게시글 URL이 아닙니다: ${raw}`);
}

function imageFromJson(url, w, h) {
  return { url: decodeEntities(url), width: w ?? null, height: h ?? null };
}

/** 공식 JSON에서 읽는다. `json[0]`이 게시글, `json[1]`이 댓글 목록이다. */
export function parseJsonPost(json, id) {
  const postData = json?.[0]?.data?.children?.[0]?.data;
  if (!postData) return null;

  const images = [];
  const gallery = [];
  if (postData.is_gallery && postData.media_metadata) {
    for (const meta of Object.values(postData.media_metadata)) {
      const src = meta?.s?.u || meta?.s?.gif;
      if (src) gallery.push(imageFromJson(src, meta.s.x ?? null, meta.s.y ?? null));
    }
  }
  const preview = postData.preview?.images?.[0]?.source;
  // 링크 글에도 썸네일 preview가 붙는다. 이미지 글이 확실할 때만 미디어로 센다.
  const looksLikeImage =
    postData.post_hint === "image" ||
    (!postData.is_self && /\.(jpe?g|png|gif|webp)(\?|$)/i.test(postData.url ?? ""));
  if (preview?.url && !gallery.length && looksLikeImage) {
    images.push(imageFromJson(preview.url, preview.width, preview.height));
  }

  const videos = [];
  const rv = postData.secure_media?.reddit_video ?? postData.media?.reddit_video;
  if (rv?.fallback_url) {
    videos.push({ url: decodeEntities(rv.fallback_url), width: rv.width ?? null, height: rv.height ?? null, gif: false });
  }

  const parent = postData.crosspost_parent_list?.[0];
  const crosspost = parent
    ? {
        title: parent.title ?? null,
        author: parent.author ?? null,
        url: parent.permalink ? `https://www.reddit.com${parent.permalink}` : null,
        body: parent.selftext ?? "",
        subreddit: parent.subreddit_name_prefixed ?? null,
      }
    : null;

  const post = {
    id: postData.id ?? id,
    title: postData.title ?? null,
    author: postData.author ?? null,
    subreddit: postData.subreddit_name_prefixed ?? null,
    score: postData.score ?? null,
    commentCount: postData.num_comments ?? null,
    createdAt: postData.created_utc ? new Date(postData.created_utc * 1000).toISOString() : null,
    permalink: postData.permalink ? `https://www.reddit.com${postData.permalink}` : `https://www.reddit.com/comments/${id}`,
    body: postData.selftext ?? "",
    externalUrl: postData.is_self ? null : postData.url ?? null,
    isSelf: Boolean(postData.is_self),
    isGallery: Boolean(postData.is_gallery),
    isVideo: Boolean(videos.length),
    isPoll: Boolean(postData.poll_data),
    poll: postData.poll_data
      ? {
          options: (postData.poll_data.options ?? []).map((o) => ({ text: o.text, votes: o.vote_count ?? null })),
          totalVotes: postData.poll_data.total_vote_count ?? null,
        }
      : null,
    postType: null,
    images,
    gallery,
    videos,
    crosspost,
  };
  post.postType = post.isGallery
    ? "gallery"
    : post.isVideo
      ? "video"
      : post.isPoll
        ? "poll"
        : post.crosspost
          ? "crosspost"
          : images.length
            ? "image"
            : post.isSelf
              ? "text"
              : "link";

  return { post, comments: flattenJsonComments(json?.[1]?.data?.children ?? [], post.author) };
}

function flattenJsonComments(children, opAuthor, depth = 0, out = []) {
  for (const c of children) {
    if (c?.kind !== "t1" || !c.data) continue;
    out.push({
      author: c.data.author ?? null,
      depth: c.data.depth ?? depth,
      score: c.data.score ?? null,
      stickied: Boolean(c.data.stickied),
      isOP: Boolean(opAuthor && c.data.author === opAuthor),
      body: c.data.body ?? "",
    });
    const replies = c.data.replies?.data?.children ?? [];
    if (replies.length) flattenJsonComments(replies, opAuthor, depth + 1, out);
  }
  return out;
}

/** 브라우저 DOM 추출 결과에서 읽는다. */
export function parseDomPost(extract, id) {
  if (!extract?.ok || !extract.post) return null;
  const p = extract.post;

  const images = (extract.images ?? []).map((img) => ({ url: img.url, width: img.width ?? null, height: img.height ?? null }));
  const videos = (extract.videos ?? []).map((v) => ({ url: v.url, width: v.width ?? null, height: v.height ?? null, gif: Boolean(v.gif) }));

  // 링크 글은 본문이 아니라 URL에 내용이 있다.
  let body = (p.body ?? "").replace(/\s*(더 읽기|더 보기|Show more|Read more|See more|자세히 보기)\s*$/i, "").trim();
  const externalUrl = p.contentHref ?? null;
  const isExternal = externalUrl && !/reddit\.com|redd\.it|redditmedia\.com|v\.redd\.it/i.test(externalUrl);

  const post = {
    id: (p.id ?? id).replace(/^t3_/, ""),
    title: p.title ?? null,
    author: p.author ?? null,
    subreddit: p.subreddit ?? null,
    score: p.score ?? null,
    commentCount: p.commentCount ?? null,
    createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    permalink: p.permalink ? `https://www.reddit.com${p.permalink}` : `https://www.reddit.com/comments/${id}`,
    body,
    externalUrl: isExternal ? externalUrl : null,
    isSelf: p.postType === "text" && !images.length && !videos.length,
    isGallery: images.length > 1,
    isVideo: videos.length > 0,
    isPoll: p.postType === "poll",
    poll: null,
    postType: p.postType ?? null,
    images,
    gallery: [],
    videos,
    crosspost: null,
  };

  const comments = (extract.comments ?? [])
    .filter((c) => c.depth >= 0)
    .map((c) => ({
      author: c.author ?? null,
      depth: c.depth,
      score: c.score ?? null,
      stickied: Boolean(c.stickied),
      isOP: Boolean(post.author && c.author === post.author),
      body: c.text ?? "",
    }));

  return { post, comments };
}

export function classify(post) {
  // Reddit이 준 post-type이 있으면 그것을 우선한다. DOM의 썸네일 이미지 때문에
  // 링크 글이 이미지 글로 잘못 분류되는 것을 막는다.
  const fromType = {
    gallery: "gallery",
    video: "video",
    image: "image",
    poll: "poll",
    link: "link",
    text: "self",
    self: "self",
    crosspost: "crosspost",
  }[post.postType];
  if (fromType) return fromType;

  if (post.crosspost) return "crosspost";
  if (post.isPoll) return "poll";
  if ((post.gallery?.length ?? 0) > 1) return "gallery";
  if (post.isVideo || (post.videos?.length ?? 0) > 0) return "video";
  if ((post.images?.length ?? 0) > 0) return "image";
  if (!post.isSelf && post.externalUrl) return "link";
  return "self";
}

/** 게시글과 댓글을 bundle 파트로 나눈다. */
export function buildPost(post, comments, { maxComments = 30, maxDepth = 3, continuationLimit = 10 } = {}) {
  const type = classify(post);
  const images = (post.images ?? []).filter(
    // 링크 글의 preview 썸네일은 본문 미디어가 아니다.
    (i) => type !== "link" || !/\/\/(external-)?preview\.redd\.it\//.test(i.url),
  );
  const gallery = post.gallery ?? [];
  const videos = post.videos ?? [];
  const media = [
    ...images.map((i, n) => ({ kind: "image", remoteUrl: i.url, width: i.width, height: i.height, ordinal: n })),
    ...gallery.map((i, n) => ({ kind: "image", remoteUrl: i.url, width: i.width, height: i.height, ordinal: images.length + n })),
    ...videos.map((v, n) => ({
      kind: v.gif ? "gif" : "video",
      remoteUrl: v.url,
      width: v.width,
      height: v.height,
      ordinal: images.length + gallery.length + n,
    })),
  ];

  let bodyText = post.body ?? "";
  if (type === "link" && post.externalUrl && !bodyText.includes(post.externalUrl)) {
    bodyText = bodyText ? `${bodyText}\n\n${post.externalUrl}` : post.externalUrl;
  }
  if (post.poll?.options?.length) {
    const lines = post.poll.options.map((o) => `- ${o.text}${o.votes != null ? ` (${o.votes})` : ""}`);
    bodyText = [bodyText, lines.join("\n")].filter(Boolean).join("\n\n");
  }

  const parts = [
    {
      kind: "main",
      text: bodyText,
      sourceUrl: post.permalink,
      postedAt: post.createdAt,
      media,
    },
  ];

  if (post.crosspost) {
    parts.push({
      kind: "quoted",
      text: [post.crosspost.title, post.crosspost.body].filter(Boolean).join("\n\n"),
      sourceUrl: post.crosspost.url,
      postedAt: null,
      media: [],
    });
  }

  // 작성자가 자기 글에 남긴 최상위 댓글은 글의 이어쓰기다.
  const opComments = comments
    .filter((c) => c.isOP && c.depth === 0 && c.body.trim())
    .slice(0, continuationLimit);
  for (const c of opComments) {
    parts.push({ kind: "continuation", text: c.body, sourceUrl: post.permalink, postedAt: null, media: [] });
  }

  const community = comments
    .filter((c) => !c.isOP && c.depth <= maxDepth && c.body.trim() && !c.stickied)
    .slice(0, maxComments);

  return {
    type,
    parts,
    comments: community,
    truncated: comments.length > opComments.length + community.length,
    media,
  };
}
