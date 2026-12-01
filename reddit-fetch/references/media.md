# 미디어 읽기

이미지와 영상은 **에이전트가 직접 본다.** 스크립트는 볼 수 있는 형태로 준비하는 일까지만 한다.

## 이미지

- `post`는 원본을 `media/NN.jpg`로 받고, 긴 변 1568px 축소본을 `media/NN-ctx.jpg`로 함께 만든다.
- 컨텍스트에는 `-ctx.jpg`를 쓴다. 세부 확인이 필요할 때만 원본을 연다.
- 갤러리는 모든 이미지를 받는다. 순서는 `bundle.media[].ordinal`과 파일 번호가 같다.
- Reddit 이미지 URL은 `preview.redd.it`와 `i.redd.it` 두 종류다. `preview`는 쿼리(`?width=...&s=...`)가 붙어 있고 HTML 엔티티(`&amp;`)가 섞여 오므로 파서가 푼다.
- 링크 글의 preview 썸네일은 본문 미디어가 아니므로 목록에서 뺀다.

축소본 크기는 `--ctx-edge 1568`로 바꾸고, `--ctx-edge 0`이면 만들지 않는다.

## 영상

Reddit 영상은 `v.redd.it`의 HLS(`HLSPlaylist.m3u8`)나 DASH 조각으로 온다. 음성 트랙이 따로 있어 파일 하나로 내려받기 어렵다. 그래서 **원본을 저장하지 않고 프레임만 뽑는다.**

```sh
node scripts/reddit.mjs media <url|id> --frames 8
node scripts/reddit.mjs media <url|id> --frames 12 --audio
```

- JSON 경로에서는 `secure_media.reddit_video.fallback_url`(보통 mp4)을 쓴다. ffmpeg이 바로 읽는다.
- DOM 경로에서는 `shreddit-player`의 `src`를 쓴다. HLS면 ffmpeg이 재생 목록을 따라간다.
- 프레임은 `reddit-media-<id>/video-1/frame-01.jpg` 순으로 저장된다.
- `--audio`는 오디오만 `audio.m4a`로 분리한다. 음성 인식은 하지 않는다.
- 길이를 모르면 2초 간격으로 뽑는다.

## 한도

| 항목 | 기본값 | 바꾸는 법 |
| :--- | :--- | :--- |
| 이미지 다운로드 상한 | 25MB | `--max-bytes` |
| 축소본 긴 변 | 1568px | `--ctx-edge` |
| 프레임 수 | 8 | `--frames` |
| 프레임 긴 변 | 1280px | 코드의 `maxEdge` |

상한을 넘으면 파일 없이 `warnings: media_too_large`를 남긴다. 원격 URL은 `bundle.media[].remoteUrl`에 있다.

## 도구

`ffmpeg`·`ffprobe`가 필요하다. 없으면 이미지 다운로드와 축소본은 되지만 영상 프레임은 실패한다. `doctor`로 확인하고, 경로가 다르면 `FFMPEG`·`FFPROBE`로 지정한다.

## GIF

`kind: gif`는 영상과 같게 처리한다. 움직임이 핵심이면 프레임을 2~3장만 뽑는다.
