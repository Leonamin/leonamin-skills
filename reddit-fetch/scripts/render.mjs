// bundle.json을 사람과 에이전트가 바로 읽는 Markdown으로 만든다.

const KIND_LABEL = {
  main: "본문",
  continuation: "작성자 이어쓰기",
  quoted: "인용/크로스포스트",
};

function num(n) {
  if (n == null) return null;
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}천`;
  return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")}만`;
}

function date(iso) {
  if (!iso) return "날짜 없음";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "날짜 없음";
  return d.toISOString().slice(0, 16).replace("T", " ");
}

function mediaLines(part) {
  const out = [];
  for (const m of part.media ?? []) {
    if (m.kind === "image") {
      const rel = m.contextFile ? m.contextFile.split(/[\\/]/).pop() : m.file ? m.file.split(/[\\/]/).pop() : null;
      out.push(rel ? `![이미지](${rel})` : `![이미지](${m.remoteUrl})`);
      if (m.file && m.contextFile) {
        const orig = m.file.split(/[\\/]/).pop();
        out.push(`- 원본: ${orig}${m.width && m.height ? ` (${m.width}×${m.height})` : ""}`);
      }
    } else {
      const label = m.kind === "gif" ? "GIF" : "영상";
      out.push(`- [${label}](${m.remoteUrl})${m.poster ? ` · 포스터: ${m.poster.split(/[\\/]/).pop()}` : ""}`);
    }
  }
  return out;
}

export function renderMarkdown(bundle) {
  const lines = [];
  lines.push(`# ${bundle.title ?? "(제목 없음)"}`);
  lines.push("");

  const meta = [
    bundle.author?.handle ? `@${bundle.author.handle}` : null,
    bundle.subreddit,
    date(bundle.postedAt),
    bundle.metrics?.likes != null ? `♥ ${num(bundle.metrics.likes)}` : null,
    bundle.metrics?.replies != null ? `💬 ${num(bundle.metrics.replies)}` : null,
  ].filter(Boolean);
  lines.push(`\`${bundle.type}\` · ${meta.join(" · ")}`);
  lines.push("");
  lines.push(bundle.url);

  if (bundle.warnings?.length) {
    lines.push("");
    lines.push(`> 경고: ${bundle.warnings.join(", ")}`);
  }

  for (const part of bundle.parts ?? []) {
    lines.push("");
    lines.push(`## ${KIND_LABEL[part.kind] ?? part.kind}`);
    lines.push("");
    lines.push((part.text ?? "").trim() || "(본문 없음)");
    const media = mediaLines(part);
    if (media.length) {
      lines.push("");
      lines.push(...media);
    }
  }

  const comments = bundle.comments ?? [];
  if (comments.length) {
    lines.push("");
    lines.push(`## 댓글 (${comments.length}개)`);
    for (const c of comments.slice(0, 12)) {
      lines.push("");
      const indent = "  ".repeat(Math.min(c.depth ?? 0, 3));
      const score = c.score != null ? ` (${c.score})` : "";
      lines.push(`${indent}**@${c.author ?? "?"}**${score}`);
      for (const line of (c.body ?? "").split("\n")) {
        lines.push(line ? `${indent}> ${line}` : `${indent}>`);
      }
    }
    if (comments.length > 12) {
      lines.push("");
      lines.push(`나머지 ${comments.length - 12}개는 bundle.json의 comments에 있다.`);
    }
  }

  if ((bundle.media ?? []).some((m) => m.kind === "video" || m.kind === "gif")) {
    lines.push("");
    lines.push("---");
    lines.push("영상 프레임을 보려면 `reddit.mjs media <url> --frames 8`을 실행한다.");
  }

  return lines.join("\n") + "\n";
}
