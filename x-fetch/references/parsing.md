# 파서 유지보수

## 왜 로그인 없이 읽히는가

X는 게시글 페이지를 서버에서 렌더링하면서, 그 안에 `TweetDetail` GraphQL 응답을 **자바스크립트 코드 조각**으로 흘려 넣는다. 로그아웃 상태에서도 원글·부모 맥락·작성자 이어쓰기·인용이 이 응답에 함께 들어 있다. 우리는 그 조각만 꺼내 쓴다.

```
$R[27]={kind:"Result.Ok",value:"{\"data\":{\"threaded_conversation_with_injections_v2\":…}}"}
```

- `value:"` 뒤가 JS 문자열 리터럴이다. 중괄호·따옴표는 `\"`로 이스케이프되어 있다.
- X는 `<`를 `\x3C`로 내보낸다. JSON에는 `\x` 이스케이프가 없으므로 `\u00XX`로 바꿔 파싱한다.
- 여러 개의 `value:"`가 있으므로 `threaded_conversation_with_injections_v2`가 있는 응답을 고르고, 없으면 마지막 것을 쓴다.

## 노드 경로

| 값 | 경로 |
| :--- | :--- |
| 트윗 ID | `rest_id` |
| 작성자 | `core.user_results.result.core.screen_name` |
| 본문 | `note_tweet.note_tweet_results.result.text` → `legacy.full_text` |
| 작성 시각 | `details.created_at_ms` → `legacy.created_at` |
| 언어 | `legacy.lang` → `details.lang` |
| 답글 대상 | `reply_to_results.rest_id` → `legacy.in_reply_to_status_id_str` |
| 미디어 | `media_entities2` → `legacy.extended_entities.media` |
| 지표 | `counts.favorite_count` / `reply_count` / `retweet_count`, `views.count` |
| 인용 | `quoted_status_result.result` → `quoted_tweet_results.result` |
| 리포스트 원글 | `legacy.retweeted_status_result.result` |
| Article 제목 | `article.article_results.result.title` |

타임라인 항목은 두 모양이 섞여 온다.

```
entry.content.itemContent.tweet_results.result          (단일 항목)
entry.content.items[].item.content.itemContent.…         (모듈)
```

두 모양을 모두 방문해야 한다. 인용 글은 노드 옆에 붙어 오지만, 새 형식에서는 `data.tweet_result_by_rest_id` 쪽에만 있을 수 있으므로 양쪽을 확인한다.

## Article

세 조각이 서로 다른 곳에 있다.

| 조각 | 위치 |
| :--- | :--- |
| 블록·제목 | 게시글 페이지의 `articleDocument:$R[n]={contentKey:"…"}` |
| 코드 블록 | 같은 페이지의 `highlights:{ "<블록번호>:<언어><코드>":$R[…] }` |
| 링크·미디어·임베드 | `name:"ArticleByTweetId"` 응답의 `content_state.entity_map` |
| Article 미디어 목록 | 같은 응답의 `media_entities` |

- `contentKey`는 **두 번 감싼 JSON**이다. `JSON.parse`를 두 번 해야 블록 배열이 나온다.
- 블록은 `[id, type, text]` 3원소 배열이다.
- `entity_ranges`는 블록 텍스트 안의 오프셋이다. 뒤에서부터 치환해야 앞 오프셋이 밀리지 않는다.
- `atomic` 블록은 텍스트 대신 코드·미디어·트윗 임베드가 들어간다.

## 폴백과 경고

1. SSR 페이로드가 없으면 `cdn.syndication.twimg.com/tweet-result`로 원글 하나만 가져온다. 이때 `warnings: partial_syndication`이 붙고 타래·Article은 없다.
2. `BlurredMediaTombstone`이 보이면 연령 제한이다. `warnings: age_restricted`를 남긴다. 현재 이 스킬은 로그인 경로로 재시도하지 않는다.
3. 404·410은 삭제·비공개로 보고 종료 코드 3으로 끝낸다.

## X가 바뀌면

증상은 보통 셋 중 하나다: 페이로드를 못 찾음, 노드가 하나도 없음, 본문이 비어 있음.

1. 실패한 실행의 `page.html`을 연다.
2. `value:"`가 아직 있는지, `threaded_conversation_with_injections_v2` 키가 남아 있는지 본다.
3. 키가 바뀌었으면 위 표의 경로를 고친다. 필드 하나가 옮겨 간 정도면 `toNode`만 손보면 된다.
4. 픽스처를 갱신하고 `bash tests/run.sh`를 돌린다. 실제 응답을 픽스처로 쓸 때는 작성자·본문·미디어 URL을 익명화한다.

## 이 구현의 차이

Leonamin/bakje의 X 어댑터를 읽기용으로 옮기면서 세 가지를 바꿨다.

- 인용 탐색이 `entry.content.itemContent` 모양도 포함하도록 넓혔다.
- 리포스트는 원글을 펼쳐 읽고 `flags.repostedBy`에 감싼 사람을 남긴다.
- 영상 변형 상한을 2.5Mbps에서 5Mbps로 올렸다(아카이빙의 30MB 저장 한도가 없으므로).
