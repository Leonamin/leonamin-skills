# 검색

Reddit은 공식 JSON(`/<id>.json`, `/search.json`)을 제공하지만, 데이터센터 IP나 자동화 클라이언트에는 403·429를 자주 돌려준다. 그래서 두 단계로 시도한다.

| 단계 | 방법 | 준비 | 특징 |
| :--- | :--- | :--- | :--- |
| 1 | `www.reddit.com/search.json` | 없음 | 빠르고 구조화되어 있다. 자주 막힌다 |
| 2 | 저장 프로필 브라우저로 검색 페이지 | `reddit.mjs setup` | 챌린지를 통과한 프로필이 필요하다 |

1단계가 403·429면 2단계로 자동 전환한다. 둘 다 막히면 종료 코드 4다.

## 사용

```sh
node scripts/reddit.mjs search "claude code" --limit 20
node scripts/reddit.mjs search "rust async" --sub rust --sort top --time month
```

| 옵션 | 값 |
| :--- | :--- |
| `--sub` | 서브레딧 이름 (`r/` 접두사는 붙여도 된다). 주면 `restrict_sr=1` |
| `--sort` | `relevance`(기본), `top`, `new` |
| `--time` | `all`(기본), `year`, `month`, `week` |
| `--limit` | 결과 상한, 기본 25 |
| `--browser` | JSON을 건너뛰고 브라우저로 바로 |

출력은 `{id, url, title, author, subreddit, score, comments, createdAt, type}` 목록이다. 읽고 싶은 항목의 `url`을 `post`에 넣는다.

## 쿼리

Reddit 검색 문법을 그대로 쓴다.

| 문법 | 뜻 |
| :--- | :--- |
| `"정확한 구"` | 구문 검색 |
| `OR` | 둘 중 하나 (`cats OR dogs`) |
| `-단어` | 제외 |
| `subreddit:rust` | 서브레딧 한정 (전체 검색에서) |
| `author:이름` | 작성자 |
| `site:example.com` | 도메인 한정 |
| `nsfw:no` | 성인 글 제외 |

## 한도와 차단

- 브라우저 검색은 한 페이지만 읽는다. 더 필요하면 쿼리를 좁힌다.
- 연속 요청 사이에 간격을 둔다. Reddit은 짧은 시간에 반복하면 429를 준다.
- `old.reddit.com`은 이 환경에서 로그인 리다이렉트가 걸리므로 폴백으로 쓰지 않는다.
- 챌린지 화면(Prove your humanity)은 우회하지 않는다. `setup`으로 사람이 한 번 통과한다.

## 차단됐을 때

| 증상 | 대응 |
| :--- | :--- |
| 종료 코드 4, "챌린지 또는 429" | `reddit.mjs setup` |
| `setup` 후에도 계속 차단 | `doctor`로 상태 확인. 네트워크가 바뀌면 다시 시도 |
| 검색 결과 0건 | `--sub`, `--sort`, `--time`을 바꿔 본다 |

`setup`은 headed 브라우저를 열고, 통과 여부를 `shreddit-post` 개수로 확인한다. 쿠키는 프로필 폴더에만 남는다.
