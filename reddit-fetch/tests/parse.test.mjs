import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPost,
  classify,
  decodeEntities,
  parseDomPost,
  parseInput,
  parseJsonPost,
} from "../scripts/parse.mjs";
import { renderMarkdown } from "../scripts/render.mjs";
import { comment, domExtract, jsonPost, post } from "./fixtures/build.mjs";

const OP = "alice";

test("URL과 ID를 게시글 ID로 정규화한다", () => {
  assert.deepEqual(parseInput("https://www.reddit.com/r/programming/comments/1xet3k2/title/"), {
    id: "1xet3k2",
    share: false,
  });
  assert.deepEqual(parseInput("https://redd.it/1xet3k2"), { id: "1xet3k2", share: false });
  assert.deepEqual(parseInput("1xet3k2"), { id: "1xet3k2", share: false });
  assert.equal(parseInput("https://www.reddit.com/r/programming/s/AbCdEf").share, true);
  assert.throws(() => parseInput("https://example.com/comments/abc"), /Reddit 게시글 URL이 아닙니다/);
});

test("텍스트 글을 읽고 작성자 최상위 댓글은 이어쓰기로 분리한다", () => {
  const p = post({ selftext: "hello world", isSelf: true });
  const comments = [
    comment({ author: OP, body: "OP follow-up", depth: 0 }),
    comment({ author: "bob", body: "community reply", depth: 0 }),
    comment({ author: "carol", body: "reply to bob", depth: 1 }),
  ];
  const parsed = parseJsonPost(jsonPost(p, comments), "abc123");

  assert.equal(parsed.post.author, OP);
  assert.equal(parsed.comments.length, 3);
  assert.equal(parsed.comments[0].isOP, true);

  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "self");
  assert.equal(built.parts[0].kind, "main");
  assert.equal(built.parts[0].text, "hello world");
  assert.deepEqual(built.parts.slice(1).map((x) => x.kind), ["continuation"]);
  assert.equal(built.comments.length, 2);
  assert.equal(built.comments[0].author, "bob");
});

test("링크 글은 본문에 외부 URL을 붙인다", () => {
  const p = post({ isSelf: false, postHint: "link", url: "https://example.com/story", selftext: "" });
  const parsed = parseJsonPost(jsonPost(p), "abc123");
  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "link");
  assert.equal(built.parts[0].text, "https://example.com/story");
});

test("갤러리는 이미지들을 순서대로 담는다", () => {
  const p = post({
    isSelf: false,
    isGallery: true,
    mediaMetadata: {
      one: { s: { u: "https://preview.redd.it/a.jpg?width=800&amp;s=1", x: 800, y: 600 } },
      two: { s: { u: "https://preview.redd.it/b.jpg?width=800&amp;s=2", x: 800, y: 600 } },
    },
  });
  const parsed = parseJsonPost(jsonPost(p), "abc123");
  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "gallery");
  assert.equal(built.media.length, 2);
  assert.equal(built.media[0].remoteUrl, "https://preview.redd.it/a.jpg?width=800&s=1");
  assert.equal(built.media[1].ordinal, 1);
});

test("영상 글은 fallback_url을 쓴다", () => {
  const p = post({ isSelf: false, videoUrl: "https://v.redd.it/x/DASH_720.mp4?source=fallback" });
  const parsed = parseJsonPost(jsonPost(p), "abc123");
  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "video");
  assert.equal(built.media[0].kind, "video");
  assert.equal(built.media[0].remoteUrl, "https://v.redd.it/x/DASH_720.mp4?source=fallback");
});

test("크로스포스트는 인용 파트로 붙인다", () => {
  const p = post({
    isSelf: false,
    crosspost: {
      title: "Original title",
      author: "dave",
      permalink: "/r/original/comments/zzz/original/",
      selftext: "original body",
      subreddit_name_prefixed: "r/original",
    },
  });
  const parsed = parseJsonPost(jsonPost(p, [comment({ author: OP, body: "my take", depth: 0 })]), "abc123");
  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "crosspost");
  assert.equal(built.parts[1].kind, "quoted");
  assert.match(built.parts[1].text, /Original title/);
  assert.match(built.parts[1].text, /original body/);
  assert.equal(built.parts[1].sourceUrl, "https://www.reddit.com/r/original/comments/zzz/original/");
});

test("투표 글은 선택지를 본문에 넣는다", () => {
  const p = post({
    isSelf: true,
    poll: { options: [{ text: "A", vote_count: 3 }, { text: "B", vote_count: 1 }], total_vote_count: 4 },
  });
  const parsed = parseJsonPost(jsonPost(p), "abc123");
  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "poll");
  assert.match(built.parts[0].text, /- A \(3\)/);
});

test("브라우저 DOM 추출도 같은 모양으로 읽는다", () => {
  const extract = domExtract({
    body: "dom body",
    postType: "image",
    images: [{ url: "https://i.redd.it/a.jpg", width: 100, height: 50 }],
    comments: [
      { author: OP, depth: 0, score: 2, stickied: false, text: "OP note" },
      { author: "bob", depth: 0, score: 9, stickied: false, text: "nice" },
      { author: "AutoModerator", depth: 0, score: 1, stickied: true, text: "rules" },
    ],
  });
  const parsed = parseDomPost(extract, "abc123");
  assert.equal(parsed.post.id, "abc123");
  assert.equal(parsed.post.permalink, "https://www.reddit.com/r/test/comments/abc123/a_post/");
  assert.equal(parsed.comments[0].isOP, true);

  const built = buildPost(parsed.post, parsed.comments);
  assert.equal(built.type, "image");
  assert.deepEqual(built.parts.map((p) => p.kind), ["main", "continuation"]);
  assert.ok(!built.comments.some((c) => c.author === "AutoModerator"));
  assert.equal(built.comments[0].author, "bob");
});

test("링크 글의 외부 URL만 본문에 붙이고 레딧 내부 링크는 붙이지 않는다", () => {
  const external = parseDomPost(
    domExtract({ postType: "link", contentHref: "https://example.com/x", body: "" }),
    "abc123",
  );
  assert.equal(buildPost(external.post, []).parts[0].text, "https://example.com/x");

  const internal = parseDomPost(
    domExtract({ postType: "link", contentHref: "https://i.redd.it/a.jpg", body: "" }),
    "abc123",
  );
  assert.equal(internal.post.externalUrl, null);
});

test("댓글 수 상한과 깊이 상한을 넘으면 자른다", () => {
  const comments = Array.from({ length: 40 }, (_, i) => ({
    author: `u${i}`,
    depth: i < 5 ? 4 : 0,
    score: 1,
    stickied: false,
    isOP: false,
    body: `comment ${i}`,
  }));
  const built = buildPost({ author: OP, isSelf: true }, comments, { maxComments: 10, maxDepth: 3 });
  assert.equal(built.comments.length, 10);
  assert.equal(built.truncated, true);
});

test("HTML 엔티티를 푼다", () => {
  assert.equal(decodeEntities("https://x/a.jpg?w=1&amp;s=2"), "https://x/a.jpg?w=1&s=2");
});

test("markdown 렌더링에 제목·서브레딧·댓글이 들어간다", () => {
  const bundle = {
    platform: "reddit",
    type: "self",
    title: "A post",
    url: "https://www.reddit.com/r/test/comments/abc123/a_post/",
    author: { handle: "alice" },
    subreddit: "r/test",
    postedAt: "2026-10-25T04:39:02.000Z",
    metrics: { likes: 120, replies: 8 },
    warnings: [],
    parts: [{ kind: "main", text: "hello", media: [] }],
    comments: [
      { author: "bob", depth: 0, score: 9, body: "nice" },
      { author: "carol", depth: 1, score: 3, body: "agreed" },
    ],
    media: [],
  };
  const md = renderMarkdown(bundle);
  assert.match(md, /^# A post/);
  assert.match(md, /r\/test/);
  assert.match(md, /## 댓글 \(2개\)/);
  assert.match(md, /\*\*@bob\*\* \(9\)/);
  assert.match(md, /^  > agreed/m);
});
