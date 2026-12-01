// Reddit 테스트 픽스처. 실제 응답 구조를 따르되 내용은 합성이다.

export function comment({ author = "bob", body = "a comment", depth = 0, score = 5, replies = [] }) {
  return {
    kind: "t1",
    data: {
      author,
      body,
      depth,
      score,
      stickied: false,
      replies: replies.length ? { data: { children: replies } } : "",
    },
  };
}

export function post({
  id = "abc123",
  title = "A post",
  author = "alice",
  selftext = "",
  url = `https://www.reddit.com/r/test/comments/${id}/a_post/`,
  isSelf = true,
  isGallery = false,
  mediaMetadata = null,
  videoUrl = null,
  crosspost = null,
  poll = null,
  score = 120,
  numComments = 8,
  postHint = null,
  subreddit = "r/test",
  createdUtc = 1_760_000_000,
}) {
  return {
    kind: "t3",
    data: {
      id,
      title,
      author,
      selftext,
      url,
      is_self: isSelf,
      is_gallery: isGallery,
      media_metadata: mediaMetadata,
      secure_media: videoUrl ? { reddit_video: { fallback_url: videoUrl, width: 1280, height: 720 } } : null,
      crosspost_parent_list: crosspost ? [crosspost] : null,
      poll_data: poll,
      score,
      num_comments: numComments,
      permalink: `/r/test/comments/${id}/a_post/`,
      subreddit_name_prefixed: subreddit,
      created_utc: createdUtc,
      post_hint: postHint,
      preview: mediaMetadata
        ? null
        : { images: [{ source: { url: "https://preview.redd.it/thumb.jpg?width=640&amp;s=abc", width: 640, height: 360 } }] },
    },
  };
}

/** Reddit의 `/<id>.json` 응답 모양. */
export function jsonPost(postChild, comments = []) {
  return [
    { kind: "Listing", data: { children: [postChild] } },
    { kind: "Listing", data: { children: comments } },
  ];
}

export function domExtract({
  id = "abc123",
  title = "A post",
  author = "alice",
  body = "",
  permalink = `/r/test/comments/${id}/a_post/`,
  contentHref = null,
  postType = "text",
  score = 120,
  commentCount = 8,
  images = [],
  videos = [],
  comments = [],
} = {}) {
  return {
    ok: true,
    post: {
      id: `t3_${id}`,
      title,
      author,
      subreddit: "r/test",
      score,
      commentCount,
      createdAt: "2026-10-25T04:39:02.499000+0000",
      permalink,
      contentHref,
      postType,
      body,
    },
    images,
    videos,
    comments,
  };
}
