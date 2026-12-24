"""Save a public Threads embed with Python 3's standard library."""

import argparse
import re
import shutil
import sys
import tempfile
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen


class Post(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack = []
        self.text = []
        self.media = []

    def inside(self, name):
        return any(name in classes for classes in self.stack)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("div", "span"):
            self.stack.append((attrs.get("class") or "").split())
        # Replies can include the parent post, including its own attachments.
        if not self.inside("OuterContainerFull"):
            return
        if tag == "br" and self.inside("BodyTextContainer"):
            self.text.append("\n")
        if tag in ("img", "source", "video") and self.inside(
            "BodyContainerNoThreadLine"
        ):
            src = attrs.get("src")
            if src and (
                self.inside("SoloMediaContainer")
                or self.inside("MediaScrollContainerFull")
            ):
                self.media.append(src)

    def handle_endtag(self, tag):
        if tag in ("div", "span") and self.stack:
            self.stack.pop()

    def handle_data(self, data):
        if self.inside("OuterContainerFull") and self.inside("BodyTextContainer"):
            self.text.append(data)


def download(url, folder, index):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not (parsed.hostname or "").endswith(
        (".cdninstagram.com", ".fbcdn.net", ".threads.com")
    ):
        raise ValueError("알 수 없는 첨부 주소")
    with urlopen(url, timeout=60) as response:
        suffix = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
            "image/avif": ".avif",
            "image/gif": ".gif",
            "video/mp4": ".mp4",
        }.get(response.headers.get_content_type())
        if not suffix:
            raise ValueError("지원하지 않는 첨부 형식")
        target = folder / f"{index:02d}{suffix}"
        partial = target.with_suffix(".part")
        stream = partial.open("xb")
        try:
            with stream:
                shutil.copyfileobj(response, stream)
            size = partial.stat().st_size
            if not size or size != int(response.headers.get("Content-Length", size)):
                raise ValueError("불완전한 첨부 파일")
            partial.rename(target)
        finally:
            partial.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    url = urlsplit(args.url)
    match = re.fullmatch(r"/@[\w.]+/post/([\w-]+)/?", url.path, re.ASCII)
    if not match or not re.fullmatch(r"(www\.)?threads\.(com|net)", url.hostname or ""):
        parser.error(
            "https://www.threads.com/@사용자/post/게시글ID 형식의 링크가 필요합니다."
        )

    post = Post()
    with urlopen(
        f"https://www.threads.com{url.path.rstrip('/')}/embed", timeout=30
    ) as page:
        post.feed(page.read().decode("utf-8"))
    body = "".join(post.text).strip()
    if not body and not post.media:
        raise ValueError("공개 페이지에서 게시글을 찾지 못했습니다.")

    if args.out:
        folder = args.out.expanduser().resolve()
        folder.mkdir(parents=True, exist_ok=True)
        if any(folder.glob("[0-9][0-9]*.*")) or (folder / "body.txt").exists():
            folder = Path(tempfile.mkdtemp(prefix=match[1] + "-", dir=folder))
    else:
        folder = Path(tempfile.mkdtemp(prefix=f"threads-{match[1]}-"))
    print(folder, flush=True)
    with (folder / "body.txt").open("x", encoding="utf-8") as file:
        file.write(body + "\n")

    failed = False
    for index, src in enumerate(post.media, 1):
        try:
            download(src, folder, index)
        except (HTTPException, OSError, ValueError) as error:
            print(f"첨부 {index} 저장 실패 — {error}", file=sys.stderr)
            failed = True
    return int(failed)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (HTTPException, OSError, ValueError) as error:
        sys.exit(str(error))
