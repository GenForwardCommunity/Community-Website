// Cloudflare Worker for GEN FORWARD.
// Static files in /public are served automatically via the ASSETS binding.
// This Worker only handles the CMS GitHub login endpoints: /auth and /callback.
// Requires secrets: GITHUB_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_SECRET.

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

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

// Membership registration: /api/register (POST). Stores to the D1 binding "DB" when present.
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
      await env.DB.prepare(
        "CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, full_name TEXT, age_range TEXT, gender TEXT, location TEXT, phone TEXT, email TEXT, occupation TEXT, reason TEXT, skills TEXT, consent INTEGER)"
      ).run();
      await env.DB.prepare(
        "INSERT INTO members (created_at, full_name, age_range, gender, location, phone, email, occupation, reason, skills, consent) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(
        new Date().toISOString(),
        data.full_name, data.age_range, data.gender || "", data.location,
        data.phone, data.email, data.occupation, data.reason, data.skills, 1
      ).run();
    } catch (_) {
      return json({ ok: false, error: "Could not save right now. Please try again." }, 500);
    }
    return json({ ok: true, stored: true });
  }

  // No database bound yet (review mode): accept the submission without storing it.
  return json({ ok: true, stored: false });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/auth") return authRedirect(env, url);
    if (url.pathname === "/callback") return authCallback(request, env, url);
    if (url.pathname === "/api/register" && request.method === "POST") return handleRegister(request, env);
    // Everything else: serve the static site.
    return env.ASSETS.fetch(request);
  },
};
