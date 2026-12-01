#!/usr/bin/env bash
# 오프라인 픽스처 테스트. 네트워크 스모크 테스트는 REDDIT_FETCH_SMOKE=1 일 때만 돈다.
set -euo pipefail
cd "$(dirname "$0")/.."
node --test tests/*.test.mjs
if [[ "${REDDIT_FETCH_SMOKE:-0}" == "1" ]]; then
  node tests/smoke.mjs
fi
