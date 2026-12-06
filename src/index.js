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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/auth") return authRedirect(env, url);
    if (url.pathname === "/callback") return authCallback(request, env, url);
    // Everything else: serve the static site.
    return env.ASSETS.fetch(request);
  },
};
