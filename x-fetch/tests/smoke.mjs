// 실제 X에 붙는 스모크 테스트. 기본 실행에서는 돌지 않는다.
//   X_FETCH_SMOKE=1 X_FETCH_SMOKE_URL=https://x.com/<user>/status/<id> bash tests/run.sh
// 삭제될 수 있으므로 고정 URL을 저장소에 두지 않는다.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPost } from "../scripts/fetch.mjs";

const url = process.env.X_FETCH_SMOKE_URL;
if (!url) {
  console.error("X_FETCH_SMOKE_URL을 지정하세요.");
  process.exit(2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-fetch-smoke-"));
const { bundle } = await loadPost(url, { outDir: dir, media: false });

assert.equal(bundle.schema, "sns.post/1");
assert.equal(bundle.platform, "x");
assert.ok(bundle.parts.length >= 1);
assert.ok(bundle.parts[0].text.length > 0);
assert.ok(fs.existsSync(path.join(dir, "bundle.json")));
assert.ok(fs.existsSync(path.join(dir, "body.md")));

console.log(`ok ${bundle.type} ${bundle.url} → ${dir}`);
