---
name: reddit-fetch
description: Reddit 게시글을 서브레딧·키워드로 검색하거나 링크·ID로 읽어 본문·이미지·영상·댓글 맥락을 확인할 때 사용한다.
---

# Reddit 게시글 읽기

**Reddit은 같은 IP에 챌린지를 자주 낸다. 한 번 통과한 브라우저 프로필을 재사용하고, 게시글 하나를 제대로 읽는 데 집중한다. 대량 수집 도구가 아니다.**

게시글 하나를 읽으면 임시 폴더에 다음이 생긴다.

```
bundle.json   정규화된 게시글 + 댓글 (파트·미디어·경고)
body.md       바로 읽는 Markdown
media/        이미지 원본과 컨텍스트용 축소본, 영상 포스터
```

## 네 가지 작업

| 하려는 일 | 명령 | 결과 |
| :--- | :--- | :--- |
| 검색 | `reddit.mjs search "<쿼리>" [--sub SUB]` | URL·제목·서브레딧 목록 |
| 읽기 | `reddit.mjs post <url\|id>` | `bundle.json` + `body.md` |
| 이미지 읽기 | `reddit.mjs post <url\|id>` 후 `media/*.jpg` | 파일 경로 |
| 영상 읽기 | `reddit.mjs media <url\|id> --frames 8` | 프레임 이미지 |

스크립트 경로는 이 스킬 폴더 기준 `scripts/reddit.mjs`다.

## 처음 한 번

```sh
node scripts/reddit.mjs doctor   # Chromium·ffmpeg·Reddit 접근 상태
node scripts/reddit.mjs setup    # 차단됐다면 headed 브라우저에서 챌린지 통과
```

`setup`은 쿠키 값을 출력하지 않는다. 통과 결과는 프로필 폴더에만 남는다. 계정 로그인은 필요 없다.

## 읽기 순서

1. `post`를 실행하고 **`body.md`를 먼저 읽는다.** 제목·본문·상위 댓글이 한 파일에 있다.
2. 구조가 필요하면 `bundle.json`을 연다. `type`, `parts`, `comments`, `warnings`가 들어 있다.
3. 이미지는 `media/`의 `-ctx.jpg`(긴 변 1568px)를 **직접 열어 본다.** 경로만 받고 텍스트로 요약하지 않는다.
4. 영상은 포스터가 없으면 `media --frames`로 프레임을 뽑는다.

## 게시글 구조

| type | 뜻 | 읽는 법 |
| :--- | :--- | :--- |
| `self` | 텍스트 글 | `main` 본문 |
| `link` | 링크 글 | 본문 끝에 외부 URL이 붙는다 |
| `image` | 이미지 글 | `media/`를 직접 본다 |
| `gallery` | 여러 장 갤러리 | 모든 이미지를 본다 |
| `video` | 영상 글 | 포스터 또는 프레임 |
| `crosspost` | 다른 글을 인용 | 원글이 `quoted` 파트로 붙는다 |
| `poll` | 투표 | 선택지와 득표가 본문에 들어간다 |

`parts`는 `main`(원글), `continuation`(작성자가 자기 글에 남긴 최상위 댓글), `quoted`(크로스포스트 원문)다.

**댓글은 두 곳에 나뉜다.**

- 작성자 본인의 최상위 댓글은 글의 이어쓰기이므로 `parts[].continuation`으로 올린다.
- 다른 사람의 댓글은 `bundle.comments`에 `depth`, `score`, `isOP`와 함께 담는다. 상위 30개, 깊이 3까지다. 고정 댓글(Moderator)은 뺀다.

세부 규칙은 [references/post-types.md](references/post-types.md)를 읽는다.

## 검색

`--sub`을 주면 그 서브레딧 안에서만 찾는다(`restrict_sr`). 정렬은 `relevance`·`top`·`new`, 기간은 `all`·`year`·`month`·`week`다.

공식 JSON이 403·429가 되면 브라우저로 자동 전환한다. 그래도 차단되면 종료 코드 4로 끝나고 `setup`을 안내한다. 브라우저 검색은 한 페이지만 읽으므로 더 필요하면 `--limit`을 올리거나 검색어를 좁힌다. 쿼리 문법과 한도는 [references/search.md](references/search.md)를 읽는다.

## 미디어

- 갤러리는 모든 이미지를 내려받는다. 순서는 `bundle.media[].ordinal`을 따른다.
- 링크 글의 preview 썸네일은 본문 미디어로 세지 않는다.
- 영상 원본은 내려받지 않는다. Reddit 영상은 HLS이므로 ffmpeg이 URL에서 바로 프레임을 뽑는다.
- 기본 상한은 25MB다. 넘으면 `warnings`에 `media_too_large`가 남고 파일은 없다.
- 해상도·프레임 수·오디오 옵션은 [references/media.md](references/media.md)를 읽는다.

## 실패와 경고

| 경고 | 뜻 | 대응 |
| :--- | :--- | :--- |
| `comments_truncated` | 댓글을 상한만큼만 담음 | "상위 댓글만 봤다"고 말한다 |
| `media_too_large` / `media_failed` | 미디어를 못 받음 | 원격 URL만 전달한다 |

차단은 경고가 아니라 종료 코드 4다. `setup`을 안내하고, 챌린지를 우회하려 하지 않는다. 삭제된 글은 종료 코드 3이다.

## 지킬 것

- **원문에 없는 내용을 채우지 않는다.** 잘린 댓글·빠진 미디어는 그대로 말한다.
- **이미지·영상을 텍스트 요약으로 대체하지 않는다.** 볼 수 있으면 직접 본다.
- **대량 수집을 하지 않는다.** 검색은 한두 번, 연속 요청 사이에 간격을 둔다.
- **차단을 우회하지 않는다.** 프록시·계정 돌리기를 하지 않고 `setup`으로 사람이 한 번 통과한다.

## 검증

```sh
bash tests/run.sh
```
