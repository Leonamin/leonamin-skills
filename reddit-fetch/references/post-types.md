# 게시글 종류와 댓글

`bundle.type`은 Reddit이 준 `post-type`을 우선한다. DOM에는 링크 글에도 preview 썸네일 `<img>`가 있어서, 미디어 개수만으로 판별하면 링크 글이 이미지 글로 잘못 분류된다.

| type | 판별 | bundle 모양 | 읽는 법 |
| :--- | :--- | :--- | :--- |
| `self` | `post_hint` 없음 + `is_self` | `main.text` = selftext | 본문 그대로 |
| `link` | `is_self=false`, 외부 URL | `main.text` 끝에 외부 URL | 링크를 함께 읽는다. preview 썸네일은 미디어에서 뺀다 |
| `image` | `post_hint=image` 또는 이미지 URL | `media/` | 직접 본다 |
| `gallery` | `is_gallery` | `media/`에 여러 장 | **모두** 본다 |
| `video` | `secure_media.reddit_video` 또는 player | 포스터/프레임 | 프레임으로 확인 |
| `crosspost` | `crosspost_parent_list` | `quoted` 파트 | 원문 제목·본문이 붙는다 |
| `poll` | `poll_data` | `main.text`에 선택지 | 득표수는 스냅샷 시점 값이다 |

## 댓글

**작성자 소유권으로 나눈다.**

- 작성자 본인의 **최상위 댓글**(depth 0)은 글의 이어쓰기다. `parts[].continuation`으로 올린다. 최대 10개.
- 다른 사람의 댓글은 `bundle.comments`에 남긴다. 최대 30개, 깊이 3까지.
- 작성자가 남의 댓글에 단 답글은 대화 맥락이므로 댓글로만 둔다.
- `stickied`(모더레이터 고정 댓글)는 뺀다.
- `[deleted]`·`[removed]`는 본문이 비어 있어 자연히 빠진다. 빠졌다는 사실을 목록에 넣지 않는다.

댓글 항목은 `{author, depth, score, isOP, stickied, body}`다. `depth`는 0부터 시작하고 들여쓰기로 렌더된다.

## 삭제와 잠금

- 게시글 자체가 삭제·비공개면 `shreddit-post`가 없거나 JSON이 비어 있다. 종료 코드 3으로 끝난다.
- 댓글만 잠긴 글은 본문과 일부 댓글만 온다. `comments_truncated`가 붙는다.
- 투표 득표수는 수집 시점 값이다. 현재 값이라고 단정하지 않는다.
