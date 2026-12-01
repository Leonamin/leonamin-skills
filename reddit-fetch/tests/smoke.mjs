// 실제 Reddit에 붙는 스모크 테스트. 기본 실행에서는 돌지 않는다.
//   REDDIT_FETCH_SMOKE=1 REDDIT_FETCH_SMOKE_URL=https://www.reddit.com/r/.../comments/.../ bash tests/run.sh
// 이 환경은 챌린지가 잦으므로 `reddit.mjs setup`을 먼저 통과해야 할 수 있다.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPost } from "../scripts/fetch.mjs";

const url = process.env.REDDIT_FETCH_SMOKE_URL;
if (!url) {
  console.error("REDDIT_FETCH_SMOKE_URL을 지정하세요.");
  process.exit(2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reddit-fetch-smoke-"));
const { bundle } = await loadPost(url, { outDir: dir, media: false });

assert.equal(bundle.schema, "sns.post/1");
assert.equal(bundle.platform, "reddit");
assert.ok(bundle.title);
assert.ok(bundle.parts.length >= 1);
assert.ok(fs.existsSync(path.join(dir, "bundle.json")));
assert.ok(fs.existsSync(path.join(dir, "body.md")));

console.log(`ok ${bundle.type} ${bundle.url} → ${dir}`);
