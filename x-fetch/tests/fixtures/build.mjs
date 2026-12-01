// 테스트 픽스처. 실제 X 응답의 모양(SSR 스트리밍 JS)을 흉내 내되 내용은 합성이다.

/** JSON 객체를 X가 스트리밍하는 JS 문자열 리터럴 본문으로 만든다. */
export function jsBody(obj) {
  return JSON.stringify(obj)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/</g, "\\x3C");
}

export function wrapValue(obj, ref = 27) {
  return `$R[${ref}]={kind:"Result.Ok",value:"${jsBody(obj)}"}`;
}

/** TweetDetail 응답을 담은 최소 HTML. */
export function xHtml(payload) {
  return `<!doctype html><html><head><title>x</title></head><body><div id="react-root"></div>
<script>self.__next_f.push([1,"x"])</script>
<script>${wrapValue(payload)}</script>
</body></html>`;
}

export function photo(url, width = 1200, height = 800) {
  return { type: "photo", media_url_https: url, original_info: { width, height } };
}

export function video(url, { low = "https://video.example/low.mp4", durationMs = 12_000 } = {}) {
  return {
    type: "video",
    media_url_https: "https://pbs.example/thumb.jpg",
    original_info: { width: 1280, height: 720 },
    video_info: {
      duration_millis: durationMs,
      variants: [
        { content_type: "application/x-mpegURL", url: "https://video.example/playlist.m3u8" },
        { content_type: "video/mp4", bitrate: 832_000, url: low },
        { content_type: "video/mp4", bitrate: 2_176_000, url },
        { content_type: "video/mp4", bitrate: 10_000_000, url: "https://video.example/too-high.mp4" },
      ],
    },
  };
}

export function tweet({
  id,
  handle = "alice",
  name = "Alice",
  text = "",
  note = null,
  replyTo = null,
  media = [],
  quoted = null,
  articleTitle = null,
  createdAt = "2026-11-20T12:00:00.000Z",
  lang = "en",
}) {
  return {
    __typename: "Tweet",
    rest_id: String(id),
    core: {
      user_results: {
        result: {
          core: { screen_name: handle, name },
          avatar: { image_url: `https://pbs.example/${handle}.jpg` },
        },
      },
    },
    legacy: {
      full_text: text,
      lang,
      created_at: createdAt,
      in_reply_to_status_id_str: replyTo,
    },
    reply_to_results: replyTo ? { rest_id: String(replyTo) } : undefined,
    details: { created_at_ms: Date.parse(createdAt) },
    counts: { favorite_count: 10, reply_count: 2, retweet_count: 1 },
    views: { count: "1000" },
    media_entities2: media,
    note_tweet: note ? { note_tweet_results: { result: { text: note } } } : undefined,
    quoted_status_result: quoted ? { result: quoted } : undefined,
    article: articleTitle ? { article_results: { result: { title: articleTitle } } } : undefined,
  };
}

function entry(node) {
  return { content: { itemContent: { tweet_results: { result: node } } } };
}

export function timeline(nodes) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [{ type: "TimelineAddEntries", entries: nodes.map(entry) }],
      },
    },
  };
}

/** Article 트윗 페이지. articleDocument·highlights·ArticleByTweetId가 함께 있다. */
export function articleHtml({ blocks, codes = {}, article, tweetId = "100" }) {
  const contentKey = JSON.stringify(JSON.stringify(blocks));
  const highlightKeys = Object.entries(codes)
    .map(([index, { lang = "", code }]) => `${JSON.stringify(`${index}:${lang}${code}`)}:$R[90]=1`)
    .join(",");

  const articlePayload = {
    data: {
      tweet_result_by_rest_id: {
        result: {
          rest_id: String(tweetId),
          article: { article_results: { result: article } },
        },
      },
    },
  };

  return `<!doctype html><html><body>
<script>$R[1]={metadata:{focalTweetId:"${tweetId}"},articleDocument:$R[2]={contentKey:${contentKey}}}
highlights:{${highlightKeys}}
$R[3]=$R[2]</script>
<script>$R[4]={props:{name:"ArticleByTweetId"},${wrapValue(articlePayload, 5)}}</script>
</body></html>`;
}
