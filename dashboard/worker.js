// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04

const encoder = new TextEncoder();
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action https://github.com",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "此接口支持读取。" }, 405, { Allow: "GET, HEAD" });
    }
    if (url.pathname === "/api/health") return json({ status: "ok" });
    if (url.pathname === "/api/dashboard") {
      try {
        const row = await env.DB.prepare("SELECT payload, synced_at FROM dashboard_snapshot WHERE repository = ?")
          .bind(env.REPOSITORY).first();
        if (!row) return json({ error: "项目数据正在准备，请稍后刷新。" }, 503);
        // Publish the explicitly selected fields; raw GitHub responses stay outside storage.
        return json({ ...JSON.parse(row.payload), syncedAt: row.synced_at }, 200, { "Cache-Control": "public, max-age=60" });
      } catch {
        return json({ error: "项目数据暂时加载失败，请稍后刷新。" }, 503);
      }
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "接口不存在。" }, 404);
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [name, value] of Object.entries(securityHeaders)) response.headers.set(name, value);
    return response;
  },
  async scheduled(_event, env) {
    if (!env.GITHUB_APP_CONFIG) return;
    await syncRepository(env);
  },
};

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...securityHeaders, "Cache-Control": "no-store", ...headers } });
}

export async function github(path, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "User-Agent": "voice-checkin-progress" },
  });
  if (!response.ok) throw new Error(`GitHub request failed (${response.status})`);
  return response.json();
}

async function listAll(path, token) {
  const entries = [];
  let page = 1;
  while (true) {
    const separator = path.includes("?") ? "&" : "?";
    const batch = await github(`${path}${separator}per_page=100&page=${page}`, token);
    entries.push(...batch);
    if (batch.length < 100) return entries;
    page += 1;
  }
}

export async function collectSnapshot(repository, token) {
  const base = `/repos/${repository}`;
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - 7);
  since.setUTCHours(0, 0, 0, 0);
  const [repo, commits, issues, pulls, milestones] = await Promise.all([
    github(base, token),
    listAll(`${base}/commits?since=${encodeURIComponent(since.toISOString())}`, token),
    listAll(`${base}/issues?state=all`, token),
    listAll(`${base}/pulls?state=all`, token),
    listAll(`${base}/milestones?state=all`, token),
  ]);
  return publicSnapshot(repository, { repo, commits, issues, pulls, milestones });
}

export function publicSnapshot(repository, { repo, commits, issues, pulls, milestones }) {
  const repoUrl = `https://github.com/${repository}`;
  const progress = issues.filter(issue => !issue.pull_request && issue.labels.some(label => label.name === "progress")
    && ["OWNER", "COLLABORATOR", "MEMBER"].includes(issue.author_association));
  const progressIds = new Set(progress.map(issue => issue.number));
  const tasks = issues.filter(issue => !issue.pull_request && !progressIds.has(issue.number));
  return {
    repository: { name: repository.split("/")[1], fullName: repository, description: repo.description || "", url: repoUrl, branch: repo.default_branch },
    commits: commits.map(commit => ({ sha: commit.sha.slice(0, 7), title: commit.commit.message.split("\n")[0], date: commit.commit.committer.date,
      author: commit.author?.login || "项目成员", url: `${repoUrl}/commit/${commit.sha}` })),
    tasks: tasks.map(issue => ({ number: issue.number, title: issue.title, state: issue.state, date: issue.updated_at,
      url: `${repoUrl}/issues/${issue.number}`, labels: issue.labels.map(label => label.name) })),
    pullRequests: pulls.map(pull => ({ number: pull.number, title: pull.title, state: pull.merged_at ? "merged" : pull.state,
      url: `${repoUrl}/pull/${pull.number}`, date: pull.updated_at })),
    milestones: milestones.map(milestone => ({ title: milestone.title, open: milestone.open_issues, closed: milestone.closed_issues,
      state: milestone.state, url: `${repoUrl}/milestone/${milestone.number}` })),
    updates: progress.map(issue => ({ number: issue.number, title: issue.title, text: issue.body || "", author: issue.user.login,
      date: issue.updated_at, url: `${repoUrl}/issues/${issue.number}` })),
  };
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function installationToken(repository, config) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))}.${base64url(encoder.encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(config.appId) })))}`;
  const der = Uint8Array.from(atob(config.privateKey.replace(/-----[^-]+-----|\s/g, "")), character => character.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  const jwt = `${unsigned}.${base64url(signature)}`;
  const installation = await github(`/repos/${repository}/installation`, jwt);
  const response = await fetch(`https://api.github.com/app/installations/${installation.id}/access_tokens`, {
    method: "POST",
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${jwt}`, "User-Agent": "voice-checkin-progress", "Content-Type": "application/json" },
    body: JSON.stringify({ repositories: [repository.split("/")[1]], permissions: { contents: "read", issues: "read", pull_requests: "read" } }),
  });
  if (!response.ok) throw new Error(`GitHub installation authorization failed (${response.status})`);
  return (await response.json()).token;
}

export async function saveSnapshot(env, snapshot) {
  await env.DB.prepare("INSERT INTO dashboard_snapshot (repository, payload, synced_at) VALUES (?, ?, ?) ON CONFLICT(repository) DO UPDATE SET payload = excluded.payload, synced_at = excluded.synced_at")
    .bind(env.REPOSITORY, JSON.stringify(snapshot), new Date().toISOString()).run();
}

export async function syncRepository(env) {
  const token = await installationToken(env.REPOSITORY, JSON.parse(env.GITHUB_APP_CONFIG));
  await saveSnapshot(env, await collectSnapshot(env.REPOSITORY, token));
}
