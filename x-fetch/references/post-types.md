# 게시글 종류

`bundle.type`은 하나만 고르고, 나머지 사실은 `bundle.flags`와 `bundle.warnings`에 남는다.
판별 순서: Article → 타래 → 장문 노트 → 리포스트 → 미디어만 → 일반.

| type | 판별 | bundle 모양 | 읽는 법 |
| :--- | :--- | :--- | :--- |
| `tweet` | 그 외 | `parts[0].kind = main` | 본문 그대로 |
| `note` | `note_tweet_results.result.text` | `main` 하나 | 280자 잘린 `full_text` 대신 전문이 들어 있다 |
| `thread` | 같은 작성자가 자기 글에 이어 붙인 사슬 | `main` + `continuation` 여러 개 | 시간순으로 붙어 있다. 사슬은 최대 30개 |
| `article` | `article_results.result.title` | `main.format = "markdown"` | 제목이 `# `로 시작하는 마크다운. 아래 참고 |
| `repost` | `legacy.retweeted_status_result` | 원글이 `main` | `flags.repostedBy`에 감싼 사람 |
| `media_only` | 본문이 비고 미디어만 | `main.text = ""` | `media/`를 직접 본다 |
| — | `BlurredMediaTombstone` 포함 | `warnings: age_restricted` | 로그인 없이는 본문이 없다 |

## 파트 구성 규칙

- **타래는 깊이가 아니라 소유권으로 자른다.** 원글 작성자가 자기 글에 이어 붙인 것만 `continuation`이다. 남이 단 댓글, 작성자가 남의 글에 단 댓글, 댓글의 댓글은 넣지 않는다.
- 원글이 답글이면 그 부모를 `parent_context`로 한 번 넣는다. 대화 맥락을 읽기 위해서다.
- 인용은 `quoted`로 마지막에 붙는다. 인용 글도 Article이면 본문을 따로 가져온다.
- 리포스트는 원글을 `main`으로 올리고 `flags.repostedBy`를 남긴다.

## Article

Article은 일반 트윗과 데이터 경로가 다르다.

- 목록·타임라인에서는 제목만 보인다. 본문은 **그 트윗의 게시글 페이지**에만 있으므로 스킬이 한 번 더 가져온다. 인용된 Article도 별도로 가져온다.
- 본문은 `content_state.blocks`의 블록 목록이다. 변환은 다음과 같다.

| 블록 | Markdown |
| :--- | :--- |
| `header-one`, `header-two` | `## ` |
| `header-three` | `### ` |
| `unordered-list-item` | `- ` |
| `ordered-list-item` | 번호 목록 |
| `atomic` + 코드 하이라이트 | 코드 블록 (언어 태그 포함) |
| `atomic` + MEDIA | `![](이미지)` |
| `atomic` + TWEET | `https://x.com/i/status/<id>` |

- 링크는 `entity_ranges`와 `entity_map`의 `LINK`로 `[글자](주소)`가 된다.
- Article 안의 이미지·영상은 본문 응답이 아니라 `ArticleByTweetId` 응답의 `media_entities`에만 있다. `main.media`에 합쳐진다.
- 제목만 있고 본문이 비면 `warnings: article_body_missing`이다. 빈 본문을 추측해 쓰지 않는다.

## 알아 둘 것

- `parent_context`는 작성자가 다를 때만 붙는다. 같은 작성자의 자기 답글은 `continuation`이다.
- 조회수(`views.count`)는 문자열로 오므로 숫자로 바꿔 저장한다.
- `lang`은 X가 붙인 값이다. 없으면 `null`이고, 번역은 이 스킬이 하지 않는다.
- 삭제·비공개는 종료 코드 3이다. 연령 제한인데 본문이 없으면 종료 코드 3과 `age_restricted` 경고가 함께 날 수 있다.
