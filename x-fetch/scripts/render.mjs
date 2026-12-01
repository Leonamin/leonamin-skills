// bundle.json을 사람과 에이전트가 바로 읽는 Markdown으로 만든다.

const KIND_LABEL = {
  main: "본문",
  continuation: "이어쓰기",
  parent_context: "부모 글 (맥락)",
  quoted: "인용",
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

function duration(ms) {
  if (!ms) return null;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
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
      const dur = duration(m.durationMs);
      out.push(`- [${label}](${m.remoteUrl})${dur ? ` ${dur}` : ""}${m.poster ? ` · 포스터: ${m.poster.split(/[\\/]/).pop()}` : ""}`);
    }
  }
  return out;
}

export function renderMarkdown(bundle) {
  const lines = [];
  const who = bundle.author?.handle ? `@${bundle.author.handle}` : "(작성자 미상)";
  const name = bundle.author?.name && bundle.author.name !== bundle.author.handle ? ` · ${bundle.author.name}` : "";

  lines.push(`# ${who}${name}`);
  lines.push("");

  const metrics = [
    bundle.metrics?.likes != null ? `♥ ${num(bundle.metrics.likes)}` : null,
    bundle.metrics?.reposts != null ? `↻ ${num(bundle.metrics.reposts)}` : null,
    bundle.metrics?.replies != null ? `💬 ${num(bundle.metrics.replies)}` : null,
    bundle.metrics?.views != null ? `👁 ${num(bundle.metrics.views)}` : null,
  ].filter(Boolean);

  lines.push(
    [`\`${bundle.type}\``, date(bundle.postedAt), bundle.lang, ...metrics].filter(Boolean).join(" · "),
  );
  lines.push("");
  lines.push(bundle.url);

  if (bundle.flags?.repostedBy) {
    lines.push("");
    lines.push(`> @${bundle.flags.repostedBy}의 리포스트`);
  }
  if (bundle.warnings?.length) {
    lines.push("");
    lines.push(`> 경고: ${bundle.warnings.join(", ")}`);
  }

  for (const part of bundle.parts ?? []) {
    lines.push("");
    lines.push(`## ${KIND_LABEL[part.kind] ?? part.kind}`);
    lines.push("");
    const text = (part.text ?? "").trim();
    lines.push(text || "(본문 없음)");
    const media = mediaLines(part);
    if (media.length) {
      lines.push("");
      lines.push(...media);
    }
    if (part.sourceUrl && part.kind !== "main") {
      lines.push("");
      lines.push(`원문: ${part.sourceUrl}`);
    }
  }

  if ((bundle.media ?? []).some((m) => m.kind === "video" || m.kind === "gif")) {
    lines.push("");
    lines.push("---");
    lines.push("영상 프레임을 보려면 `x.mjs media <url> --frames 8`을 실행한다.");
  }

  return lines.join("\n") + "\n";
}
