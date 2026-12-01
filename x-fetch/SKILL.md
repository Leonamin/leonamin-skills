---
name: x-fetch
description: X(트위터) 게시글을 검색하거나 링크·ID로 읽어 본문·타래·인용·Article·이미지·영상을 확인할 때 사용한다. Article은 블록·코드·미디어를 마크다운으로 복원한다.
---

# X 게시글 읽기

**읽기는 로그인 없이, 검색만 로그인 프로필로 한다. 한 게시글을 제대로 읽는 것이 목적이고, 대량 수집 도구가 아니다.**

게시글 하나를 읽으면 임시 폴더에 다음이 생긴다.

```
bundle.json   정규화된 게시글 (파트·미디어·경고)
body.md       바로 읽는 Markdown
media/        이미지 원본과 컨텍스트용 축소본, 영상 포스터
page.html     파싱 직전 원본 (다시 파싱할 때)
```

## 네 가지 작업

| 하려는 일 | 명령 | 결과 |
| :--- | :--- | :--- |
| 검색 | `x.mjs search "<쿼리>" --limit 20` | URL·작성자·요약 목록 |
| 읽기 | `x.mjs post <url\|id>` | `bundle.json` + `body.md` |
| 이미지 읽기 | `x.mjs post <url\|id>` 후 `media/*.jpg` | 파일 경로 |
| 영상 읽기 | `x.mjs media <url\|id> --frames 8` | 프레임 이미지 |

스크립트 경로는 이 스킬 폴더 기준 `scripts/x.mjs`다.

## 처음 한 번

```sh
node scripts/x.mjs doctor        # Chromium·ffmpeg·로그인 상태
node scripts/x.mjs login         # 검색할 때만. headed 브라우저에서 직접 로그인
```

`login`은 쿠키 값을 출력하지 않는다. 로그인 상태는 프로필 폴더에만 남는다.

## 읽기 순서

1. `post`를 실행하고 **`body.md`를 먼저 읽는다.** 대부분의 질문은 여기서 끝난다.
2. 구조가 필요하면 `bundle.json`을 연다. `type`, `parts[].kind`, `warnings`가 들어 있다.
3. 이미지는 `media/`의 `-ctx.jpg`(긴 변 1568px)를 **직접 열어 본다.** 파일 경로만 받고 텍스트로 요약하지 않는다.
4. 영상은 포스터 한 장만 기본으로 만들어진다. 내용을 봐야 하면 `media --frames`로 프레임을 뽑는다.

파트 종류는 `main`(원글), `continuation`(작성자 이어쓰기), `parent_context`(원글이 답글일 때 부모), `quoted`(인용)다. 남의 댓글은 넣지 않는다. 게시글 종류와 판별은 [references/post-types.md](references/post-types.md)를 읽는다.

## 검색

로그인 프로필이 없으면 검색은 실패하고 읽기만 가능하다. 그때는 다음 순서로 대신한다.

1. 사용하는 에이전트의 웹 검색으로 `site:x.com <쿼리>`를 찾아 URL을 모은다.
2. 모은 URL을 `post`로 읽는다.

컴퓨터 사용 도구가 있으면 이미 로그인된 브라우저로 검색해 URL만 모아도 된다. 이때도 게시글 읽기는 `post`로 한다. 검색 쿼리 문법·정렬·페이지네이션·레이트리밋은 [references/search.md](references/search.md)를 읽는다.

## 미디어

- 이미지는 원본과 축소본을 함께 만든다. 컨텍스트에는 축소본을 쓴다.
- 영상 원본은 내려받지 않는다. 포스터와 프레임만 URL에서 바로 뽑는다.
- 기본 상한은 25MB다. 넘으면 `warnings`에 `media_too_large`가 남고 파일은 없다.
- 해상도·프레임 수·오디오 옵션은 [references/media.md](references/media.md)를 읽는다.

## 실패와 경고

`bundle.warnings`가 비어 있지 않으면 그대로 보고한다.

| 경고 | 뜻 | 대응 |
| :--- | :--- | :--- |
| `partial_syndication` | SSR 페이로드가 없어 단일 게시글 뷰만 얻음 | 타래·Article이 잘렸다고 말한다 |
| `article_body_missing` | Article 제목만 있고 본문이 없음 | 본문을 추측하지 않는다 |
| `age_restricted` | 연령 제한 | 로그인 프로필로도 읽히지 않으면 그렇다고 보고한다 |
| `media_too_large` / `media_failed` | 미디어를 못 받음 | 원격 URL만 전달한다 |

삭제·비공개 게시글은 오류로 끝난다(종료 코드 3). 없는 내용을 지어내지 않는다.

## 지킬 것

- **원문에 없는 내용을 채우지 않는다.** 잘린 본문·빠진 미디어는 그대로 말한다.
- **이미지·영상을 텍스트 요약으로 대체하지 않는다.** 볼 수 있으면 직접 본다.
- **대량 수집을 하지 않는다.** 검색은 1~2페이지, 연속 요청 사이에 간격을 둔다.
- **로그인 정보를 옮기지 않는다.** 쿠키·프로필을 출력하거나 저장소에 복사하지 않는다.

## 검증

```sh
bash tests/run.sh
```
