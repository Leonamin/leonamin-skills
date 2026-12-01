# 파서 유지보수

## 두 입력

| 입력 | 언제 | 모양 |
| :--- | :--- | :--- |
| 공식 JSON | `/<id>.json`이 열릴 때 | `[게시글 Listing, 댓글 Listing]` |
| 브라우저 DOM | JSON이 403·429일 때 | `shreddit-post` / `shreddit-comment` 속성 |

두 경로 모두 `parse.mjs`에서 같은 정규화 객체를 만든 뒤 `buildPost`가 파트를 조립한다. 한쪽만 고치면 나머지 경로가 어긋나므로 테스트를 함께 본다.

## JSON 경로

- 게시글: `json[0].data.children[0].data`
- 댓글: `json[1].data.children[]`, 답글은 `data.replies.data.children`으로 재귀
- 갤러리: `media_metadata`의 각 항목 `s.u`(또는 `s.gif`)
- 영상: `secure_media.reddit_video.fallback_url`
- 크로스포스트: `crosspost_parent_list[0]`
- 투표: `poll_data.options[].{text,vote_count}`
- 미리보기: `preview.images[0].source.url` — **이미지 글일 때만** 본문 미디어로 센다

`created_utc`는 초 단위 유닉스 시간이다. 밀리초로 착각하지 않는다.

## DOM 경로

`REDDIT_EXTRACTOR`가 페이지 안에서 한 번에 뽑는다.

| 값 | 속성·선택자 |
| :--- | :--- |
| 게시글 | `shreddit-post` |
| ID | `id`(`t3_` 접두사 제거) |
| 제목 | `post-title` |
| 작성자 | `author` |
| 서브레딧 | `subreddit-prefixed-name` |
| 점수·댓글 수 | `score`, `comment-count` |
| 시각 | `created-timestamp` |
| 종류 | `post-type` |
| 링크 | `content-href` |
| 본문 | `[slot="text-body"]`의 블록 요소 |
| 이미지 | `[slot="post-media-container"] img`, `shreddit-gallery-carousel img` |
| 영상 | `shreddit-player`의 `src` |
| 댓글 | `shreddit-comment`의 `thingid`·`author`·`depth`·`score`·`stickied` |

본문은 `innerText`를 통째로 쓰면 문단이 뭉개진다. `pre, p, li, h1~h4, blockquote`를 골라 빈 줄로 잇는다. `<pre>` 안의 들여쓰기는 내용이므로 건드리지 않는다.

## 챌린지

DOM 경로가 실패하는 대표적인 이유는 `shreddit-post`가 없고 본문에 다음 문구가 있는 경우다.

```
Prove your humanity
whoa there, blocked, unusual traffic
```

이때는 파싱을 계속하지 않고 종료 코드 4로 끝낸다. 챌린지는 사람이 headed 브라우저에서 통과해야 하고, 그 결과가 프로필 쿠키로 저장된다. 자동 우회는 하지 않는다.

## X가 바뀌면

Reddit UI가 바뀌면 증상은 보통 셋이다: 게시글을 못 찾음, 본문이 빔, 댓글 수가 0.

1. `post --browser`로 실행해 어느 단계에서 끊기는지 본다.
2. 추출기 문자열에서 해당 셀렉터·속성을 고친다. DOM 속성 이름은 개발자 도구에서 `shreddit-post`를 열어 확인한다.
3. 테스트 픽스처(`tests/fixtures/build.mjs`)의 `domExtract`를 함께 고친다.
4. JSON 경로는 Reddit API 문서의 필드명을 따른다.

## bakje 구현과의 차이

원본 어댑터는 게시글과 작성자 댓글만 남기고 나머지 댓글을 버렸다. 읽기용으로 옮기면서 다음을 바꿨다.

- 다른 사람의 댓글을 `depth`·`score`와 함께 `bundle.comments`에 남긴다.
- `post-type`을 우선해 링크 글의 썸네일 오분류를 막는다.
- 링크 글의 preview 썸네일을 미디어에서 뺀다.
- JSON 경로를 추가했다(원본은 DOM만 썼다).
