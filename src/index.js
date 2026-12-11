// Cloudflare Worker for GEN FORWARD.
// Static files in /public are served automatically via the ASSETS binding.
// This Worker handles:
//   - CMS GitHub login:        /auth, /callback   (secrets: GITHUB_OAUTH_CLIENT_ID/SECRET)
//   - Membership registration: POST /api/register (stores to D1 binding "DB")
//   - Membership review tool:  /api/admin/*       (secret: ADMIN_PASSWORD; page at /review)

const PROVIDER = "github";

function authRedirect(env, url) {
  if (!env.GITHUB_OAUTH_CLIENT_ID) {
    return new Response("Missing GITHUB_OAUTH_CLIENT_ID", { status: 500 });
  }
  const state = crypto.randomUUID();
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID);
  gh.searchParams.set("redirect_uri", `${url.origin}/callback`);
  gh.searchParams.set("scope", "repo,user");
  gh.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: {
      Location: gh.toString(),
      "Set-Cookie": `csrf_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
    },
  });
}

async function authCallback(request, env, url) {
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)csrf_state=([^;]+)/);
  const savedState = m ? m[1] : null;

  const page = (message) => {
    const safe = JSON.stringify(message);
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
(function(){
  var msg = ${safe};
  function receive(e){ window.opener.postMessage(msg, e.origin); window.removeEventListener("message", receive, false); }
  window.addEventListener("message", receive, false);
  if (window.opener) window.opener.postMessage("authorizing:${PROVIDER}", "*");
})();
</script>
<p>Completing sign-in. You can close this window.</p>
</body></html>`;
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "csrf_state=; Path=/; Max-Age=0",
      },
    });
  };

  if (!code || !returnedState || !savedState || returnedState !== savedState) {
    return page(`authorization:${PROVIDER}:error:${JSON.stringify({ message: "Invalid state or missing code" })}`);
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "genforward-cms" },
    body: JSON.stringify({
      client_id: env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
      redirect_uri: `${url.origin}/callback`,
    }),
  });
  const data = await tokenRes.json();
  if (data && data.access_token) {
    return page(`authorization:${PROVIDER}:success:${JSON.stringify({ token: data.access_token, provider: PROVIDER })}`);
  }
  return page(`authorization:${PROVIDER}:error:${JSON.stringify(data || { message: "No token" })}`);
}

function json(obj, status = 200, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(extraHeaders || {}) },
  });
}

// ---- membership storage ----

async function ensureSchema(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS members (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, " +
      "full_name TEXT, age_range TEXT, gender TEXT, location TEXT, " +
      "phone TEXT, email TEXT, occupation TEXT, social_link TEXT, " +
      "reason TEXT, skills TEXT, consent INTEGER, " +
      "status TEXT DEFAULT 'pending', tier TEXT, reviewed_at TEXT)"
  ).run();
}

async function handleRegister(request, env) {
  let data;
  try {
    data = await request.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid submission." }, 400);
  }

  const required = ["full_name", "age_range", "location", "phone", "email", "occupation", "reason", "skills"];
  for (const k of required) {
    if (!data[k] || !String(data[k]).trim()) return json({ ok: false, error: "Please fill all required fields." }, 400);
  }
  if (!data.consent) return json({ ok: false, error: "Consent is required to join." }, 400);

  if (env.DB) {
    try {
      await ensureSchema(env);
      await env.DB.prepare(
        "INSERT INTO members (created_at, full_name, age_range, gender, location, phone, email, occupation, social_link, reason, skills, consent, status) " +
          "VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending')"
      ).bind(
        new Date().toISOString(),
        data.full_name, data.age_range, data.gender || "", data.location,
        data.phone, data.email, data.occupation, data.social_link || "",
        data.reason, data.skills, 1
      ).run();
    } catch (_) {
      return json({ ok: false, error: "Could not save right now. Please try again." }, 500);
    }
    return json({ ok: true, stored: true });
  }

  // No database bound yet (review mode): accept the submission without storing it.
  return json({ ok: true, stored: false });
}

// ---- admin auth (password -> signed cookie, stateless) ----

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=+$/, "");
}

const SESSION_VALUE = "genf-admin-v1";

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

async function isAuthed(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)genf_admin=([^;]+)/);
  if (!m) return false;
  const expected = await sign(SESSION_VALUE, env.ADMIN_PASSWORD);
  return timingSafeEqual(decodeURIComponent(m[1]), expected);
}

async function adminLogin(request, env) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: "Review console is not configured yet." }, 503);
  let body;
  try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  if (!body || !timingSafeEqual(String(body.password || ""), env.ADMIN_PASSWORD)) {
    return json({ ok: false, error: "Wrong password." }, 401);
  }
  const token = await sign(SESSION_VALUE, env.ADMIN_PASSWORD);
  return json({ ok: true }, 200, {
    "Set-Cookie": `genf_admin=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=43200`,
  });
}

function adminLogout() {
  return json({ ok: true }, 200, { "Set-Cookie": "genf_admin=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" });
}

async function adminList(request, env) {
  if (!(await isAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: true, members: [], counts: { pending: 0, approved: 0, rejected: 0, all: 0 } });
  await ensureSchema(env);
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "pending";
  const valid = ["pending", "approved", "rejected", "all"];
  const want = valid.includes(status) ? status : "pending";

  const rows = want === "all"
    ? (await env.DB.prepare("SELECT * FROM members ORDER BY created_at DESC").all()).results
    : (await env.DB.prepare("SELECT * FROM members WHERE status = ? ORDER BY created_at DESC").bind(want).all()).results;

  const c = (await env.DB.prepare(
    "SELECT " +
      "SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending, " +
      "SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) AS approved, " +
      "SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) AS rejected, " +
      "COUNT(*) AS all_count FROM members"
  ).all()).results[0] || {};

  return json({
    ok: true,
    members: rows || [],
    counts: {
      pending: c.pending || 0, approved: c.approved || 0,
      rejected: c.rejected || 0, all: c.all_count || 0,
    },
  });
}

async function adminUpdate(request, env) {
  if (!(await isAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: false, error: "No database bound." }, 503);
  let body;
  try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body && body.id, 10);
  const action = body && body.action;
  if (!id || !["approve", "reject", "reset"].includes(action)) {
    return json({ ok: false, error: "Bad request." }, 400);
  }
  await ensureSchema(env);
  const status = action === "approve" ? "approved" : action === "reject" ? "rejected" : "pending";
  const tier = action === "approve" ? "General" : null;
  const reviewedAt = action === "reset" ? null : new Date().toISOString();
  await env.DB.prepare("UPDATE members SET status=?, tier=?, reviewed_at=? WHERE id=?")
    .bind(status, tier, reviewedAt, id).run();
  return json({ ok: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === "/auth") return authRedirect(env, url);
    if (p === "/callback") return authCallback(request, env, url);
    if (p === "/api/register" && request.method === "POST") return handleRegister(request, env);
    if (p === "/api/admin/login" && request.method === "POST") return adminLogin(request, env);
    if (p === "/api/admin/logout" && request.method === "POST") return adminLogout();
    if (p === "/api/admin/members" && request.method === "GET") return adminList(request, env);
    if (p === "/api/admin/update" && request.method === "POST") return adminUpdate(request, env);
    // Everything else: serve the static site.
    return env.ASSETS.fetch(request);
  },
};
