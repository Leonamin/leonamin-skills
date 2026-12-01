// 로그인 프로필로 X 검색을 실행한다.
// 검색 페이지를 직접 파싱하지 않고, 브라우저가 받은 SearchTimeline GraphQL 응답을 가로챈다.
// 그래야 x-client-transaction-id 같은 서명 값을 우리가 만들지 않아도 되고,
// 결과가 게시글 읽기와 같은 노드 모양으로 들어온다.

import fs from "node:fs";
import path from "node:path";
import { openBrowser, defaultProfileDir } from "./browser.mjs";
import { collectFromInstructions } from "./parse.mjs";

export class AuthRequiredError extends Error {
  constructor(message) {
    super(message);
    this.code = 4;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs, stepMs = 250) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true;
    await sleep(stepMs);
  }
  return false;
}

async function hasAuthCookie(browser) {
  const { cookies } = await browser.cookieJar();
  return (cookies ?? []).some(
    (c) => c.name === "auth_token" && /(^|\.)(x|twitter)\.com$/.test(c.domain ?? ""),
  );
}

/**
 * 검색 결과를 노드 배열로 돌려준다.
 * @param {string} query
 * @param {{ limit?: number, sort?: "top"|"live", pages?: number, profileDir?: string, timeoutMs?: number }} opts
 */
export async function searchX(query, opts = {}) {
  const { limit = 20, sort = "top", pages = 1, profileDir = defaultProfileDir(), timeoutMs = 18_000 } = opts;

  // 프로필을 한 번도 쓰지 않았으면 브라우저를 띄우기 전에 알려 준다.
  if (!fs.existsSync(path.join(profileDir, "Default", "Cookies"))) {
    throw new AuthRequiredError(
      `로그인 프로필이 없습니다. \`x.mjs login\`으로 한 번 로그인하세요. (프로필: ${profileDir})`,
    );
  }

  const browser = await openBrowser({ headless: true, profileDir });

  try {
    if (!(await hasAuthCookie(browser))) {
      throw new AuthRequiredError(
        `로그인 프로필이 없습니다. \`x.mjs login\`으로 한 번 로그인하세요. (프로필: ${profileDir})`,
      );
    }

    const page = await browser.openPage("about:blank");
    const nodes = new Map();
    let inFlight = 0;
    let responses = 0;
    let lastError = null;

    browser.cdp.on("Network.responseReceived", async (msg) => {
      if (msg.sessionId !== page.sessionId) return;
      const { requestId, response } = msg.params;
      if (!/\/i\/api\/graphql\/[^/]+\/SearchTimeline/.test(response.url)) return;
      if (response.status === 401 || response.status === 403) {
        lastError = new AuthRequiredError(`검색이 거부되었습니다 (HTTP ${response.status}). 다시 로그인하세요.`);
        return;
      }
      inFlight += 1;
      responses += 1;
      try {
        const { body } = await page.send("Network.getResponseBody", { requestId });
        const json = JSON.parse(body);
        const timeline = json?.data?.search_by_raw_query?.search_timeline?.timeline;
        for (const [id, node] of collectFromInstructions(timeline?.instructions)) nodes.set(id, node);
      } catch (e) {
        lastError = e;
      } finally {
        inFlight -= 1;
      }
    });

    const params = new URLSearchParams({ q: query, src: "typed_query" });
    if (sort === "live") params.set("f", "live");

    await page.navigate(`https://x.com/search?${params}`);
    await waitUntil(() => nodes.size >= limit || (responses > 0 && inFlight === 0), timeoutMs);
    await sleep(600);

    for (let p = 1; p < pages; p++) {
      const before = nodes.size;
      for (let s = 0; s < 3; s++) {
        await page.send("Runtime.evaluate", {
          expression: "window.scrollTo(0, document.body.scrollHeight)",
        });
        await sleep(900);
      }
      await waitUntil(() => nodes.size > before || inFlight > 0, 8_000);
      await sleep(600);
    }

    if (nodes.size === 0) {
      const { result } = await page.send("Runtime.evaluate", {
        expression: "({url: location.href, text: (document.body && document.body.innerText || '').slice(0, 1200)})",
        returnByValue: true,
      });
      const state = result?.value ?? {};
      if (/login|i\/flow/i.test(state.url ?? "") || /sign in|log in|로그인/i.test(state.text ?? "")) {
        throw new AuthRequiredError("X가 로그인을 요구했습니다. `x.mjs login`으로 다시 로그인하세요.");
      }
      if (lastError) throw lastError;
      return { items: [], note: "검색 결과가 비어 있습니다." };
    }

    const items = [...nodes.values()]
      .filter((n) => n.text.trim() || n.media.length)
      .slice(0, limit)
      .map((n) => ({
        id: n.id,
        url: `https://x.com/${n.author ?? "i"}/status/${n.id}`,
        author: n.author,
        name: n.authorName,
        postedAt: n.createdAt,
        lang: n.lang,
        text: n.text.length > 280 ? `${n.text.slice(0, 280)}…` : n.text,
        media: n.media.map((m) => m.kind),
        article: n.articleTitle ?? null,
        metrics: n.metrics,
      }));

    return { items, scanned: nodes.size };
  } finally {
    await browser.close();
  }
}

/**
 * headed 브라우저를 열어 사용자가 직접 로그인하게 한다.
 * 인증 정보는 저장 프로필에만 남고, 이 스킬은 쿠키 값을 읽어 출력하지 않는다.
 */
export async function loginX({ profileDir = defaultProfileDir(), timeoutMs = 300_000 } = {}) {
  const browser = await openBrowser({ headless: false, profileDir });
  try {
    const page = await browser.openPage("about:blank");
    await page.navigate("https://x.com/login");

    const interactive = Boolean(process.stdin.isTTY);
    process.stderr.write(
      interactive
        ? "브라우저에서 로그인한 뒤 Enter를 누르세요...\n"
        : "브라우저에서 로그인하세요. 최대 5분 기다립니다...\n",
    );

    const entered = interactive
      ? new Promise((resolve) => {
          process.stdin.resume();
          process.stdin.once("data", () => {
            process.stdin.pause();
            resolve(true);
          });
        })
      : new Promise(() => {});

    const polled = (async () => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (await hasAuthCookie(browser)) return true;
        await sleep(1500);
      }
      return false;
    })();

    const first = await Promise.race([entered, polled]);
    const ok = first === true ? await hasAuthCookie(browser) : false;
    return { loggedIn: Boolean(ok), profileDir };
  } finally {
    await browser.close();
  }
}
