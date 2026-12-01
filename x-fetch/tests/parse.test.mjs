import test from "node:test";
import assert from "node:assert/strict";

import {
  articleTweetIds,
  classify,
  extractArticle,
  extractArticleMedia,
  extractTweetDetail,
  isAgeRestricted,
  parseX,
  parseXSyndication,
} from "../scripts/parse.mjs";
import { parseInput } from "../scripts/fetch.mjs";
import { renderMarkdown } from "../scripts/render.mjs";
import { articleHtml, photo, timeline, tweet, video, xHtml } from "./fixtures/build.mjs";

test("SSR 스트리밍 리터럴에서 TweetDetail 페이로드를 꺼낸다", () => {
  const html = xHtml(timeline([tweet({ id: 100, text: "hello <world>" })]));
  const payload = extractTweetDetail(html);
  assert.ok(payload?.data?.threaded_conversation_with_injections_v2);
});

test("원글·부모 맥락·작성자 이어쓰기·인용만 조립하고 남의 댓글은 버린다", () => {
  const payload = timeline([
    tweet({ id: 200, handle: "bob", text: "parent post" }),
    tweet({ id: 100, handle: "alice", text: "hello <world>", replyTo: "200", media: [photo("https://pbs.example/a.jpg")] }),
    tweet({ id: 101, handle: "alice", text: "second", replyTo: "100", createdAt: "2026-11-20T12:02:00.000Z" }),
    tweet({ id: 102, handle: "alice", text: "third", replyTo: "101", createdAt: "2026-11-20T12:03:00.000Z" }),
    tweet({ id: 400, handle: "bob", text: "stranger reply", replyTo: "100" }),
  ]);
  // 인용은 원글 노드에 붙어 온다.
  const nodes = payload.data.threaded_conversation_with_injections_v2.instructions[0].entries;
  nodes[1].content.itemContent.tweet_results.result.quoted_status_result = {
    result: tweet({ id: 300, handle: "carol", text: "quoted post" }),
  };

  const parsed = parseX(payload, "100");
  assert.equal(parsed.parts.map((p) => p.kind).join(","), "parent_context,main,continuation,continuation,quoted");
  assert.equal(parsed.parts[1].text, "hello <world>");
  assert.equal(parsed.parts[2].text, "second");
  assert.equal(parsed.parts[3].text, "third");
  assert.ok(!parsed.parts.some((p) => p.text === "stranger reply"));
  assert.equal(parsed.parts[1].media[0].kind, "image");
  assert.equal(parsed.canonicalUrl, "https://x.com/alice/status/100");
  assert.equal(classify(parsed), "thread");
  assert.equal(parsed.metrics.views, 1000);
});

test("장문 노트는 well-known 280자 대신 note_tweet 전문을 쓴다", () => {
  const long = "long text ".repeat(100);
  const payload = timeline([tweet({ id: 100, text: "truncated…", note: long })]);
  const parsed = parseX(payload, "100");
  assert.equal(parsed.parts[0].text, long.trim());
  assert.equal(classify(parsed), "note");
});

test("영상은 읽기용 상한 이하에서 가장 높은 mp4를 고른다", () => {
  const payload = timeline([tweet({ id: 100, text: "clip", media: [video("https://video.example/high.mp4")] })]);
  const parsed = parseX(payload, "100");
  const m = parsed.parts[0].media[0];
  assert.equal(m.kind, "video");
  assert.equal(m.remoteUrl, "https://video.example/high.mp4");
  assert.equal(m.durationMs, 12_000);
});

test("Article 본문·링크·코드·미디어를 마크다운으로 복원한다", () => {
  const blocks = [
    ["b1", "header-one", "Intro"],
    ["b2", "unstyled", "read more"],
    ["b3", "atomic", ""],
    ["b4", "atomic", ""],
    ["b5", "unordered-list-item", "one"],
  ];
  const article = {
    title: "Deep dive",
    content_state: {
      blocks: [
        { type: "header-one", text: "Intro", entity_ranges: [] },
        { type: "unstyled", text: "read more", entity_ranges: [{ key: "1", offset: 0, length: 4 }] },
        { type: "atomic", text: "", entity_ranges: [{ key: "2", offset: 0, length: 1 }] },
        { type: "atomic", text: "", entity_ranges: [] },
        { type: "unordered-list-item", text: "one", entity_ranges: [] },
      ],
      entity_map: [
        { key: "1", value: { type: "LINK", data: { url: "https://example.com" } } },
        { key: "2", value: { type: "MEDIA", data: { media_items: [{ media_id: "m1" }] } } },
      ],
    },
    media_entities: [
      {
        media_id: "m1",
        media_info: {
          __typename: "ApiImage",
          original_img_url: "https://pbs.example/article.jpg",
          original_img_width: 800,
          original_img_height: 600,
        },
      },
    ],
  };
  const html = articleHtml({ blocks, codes: { 3: { lang: "js", code: "console.log(1)" } }, article });

  const text = extractArticle(html);
  assert.match(text, /^## Intro/);
  assert.match(text, /\[read\]\(https:\/\/example\.com\) more/);
  assert.match(text, /!\[\]\(https:\/\/pbs\.example\/article\.jpg\)/);
  assert.match(text, /```js\nconsole\.log\(1\)\n```/);
  assert.match(text, /- one/);

  const media = extractArticleMedia(html);
  assert.equal(media.length, 1);
  assert.equal(media[0].kind, "image");
});

test("Article 트윗은 본문이 있는 파트로 표시하고 미디어를 합친다", () => {
  const article = {
    title: "Deep dive",
    content_state: { blocks: [{ type: "unstyled", text: "body", entity_ranges: [] }], entity_map: [] },
    media_entities: [],
  };
  const html = articleHtml({ blocks: [["b1", "unstyled", "body"]], article });
  const body = extractArticle(html);
  const payload = timeline([tweet({ id: 100, text: "see article", articleTitle: "Deep dive" })]);

  assert.deepEqual(articleTweetIds(payload, "100"), ["100"]);

  const parsed = parseX(payload, "100", { articles: new Map([["100", body]]) });
  assert.equal(parsed.parts[0].format, "markdown");
  assert.equal(parsed.parts[0].text, "# Deep dive\n\nbody");
  assert.equal(classify(parsed), "article");
});

test("연령 제한 표식을 감지한다", () => {
  assert.equal(isAgeRestricted({ data: { __typename: "BlurredMediaTombstone" } }), true);
  assert.equal(isAgeRestricted(timeline([tweet({ id: 1, text: "ok" })])), false);
});

test("syndication 폴백은 원글 하나만 읽는다", () => {
  const parsed = parseXSyndication(
    {
      text: "only me",
      user: { screen_name: "dave", name: "Dave" },
      created_at: "2026-11-01T00:00:00.000Z",
      mediaDetails: [photo("https://pbs.example/d.jpg")],
    },
    "555",
  );
  assert.equal(parsed.parts.length, 1);
  assert.equal(parsed.canonicalUrl, "https://x.com/dave/status/555");
  assert.equal(parsed.parts[0].media[0].kind, "image");
});

test("URL과 ID를 게시글 ID로 정규화한다", () => {
  const cases = [
    ["1234567890", "1234567890"],
    ["https://x.com/alice/status/1234567890?s=20", "1234567890"],
    ["https://twitter.com/i/status/1234567890", "1234567890"],
    ["https://mobile.twitter.com/alice/status/1234567890", "1234567890"],
    ["x.com/alice/status/1234567890", "1234567890"],
  ];
  for (const [input, id] of cases) assert.equal(parseInput(input), id, input);
  assert.throws(() => parseInput("https://example.com/post/1"), /X 게시글 URL이 아닙니다/);
});

test("markdown 렌더링에 종류·경고·파트 제목이 들어간다", () => {
  const bundle = {
    platform: "x",
    type: "article",
    url: "https://x.com/alice/status/100",
    author: { handle: "alice", name: "Alice" },
    postedAt: "2026-11-20T12:00:00.000Z",
    lang: "en",
    metrics: { likes: 1200, views: 50000 },
    flags: {},
    warnings: ["article_body_missing"],
    parts: [
      {
        kind: "main",
        text: "# Title\n\nbody",
        format: "markdown",
        sourceUrl: "https://x.com/alice/status/100",
        media: [{ kind: "image", file: "/tmp/a/media/01.jpg", contextFile: "/tmp/a/media/01-ctx.jpg" }],
      },
    ],
    media: [{ kind: "image", file: "/tmp/a/media/01.jpg" }],
  };
  const md = renderMarkdown(bundle);
  assert.match(md, /# @alice · Alice/);
  assert.match(md, /`article`/);
  assert.match(md, /경고: article_body_missing/);
  assert.match(md, /## 본문/);
  assert.match(md, /!\[이미지\]\(01-ctx\.jpg\)/);
});
