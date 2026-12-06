// Cloudflare Pages Function: /callback
// Finishes the GitHub OAuth flow: exchanges the code for a token and hands it
// back to the Decap CMS window using the Netlify/Decap postMessage protocol.
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const provider = "github";

  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");

  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)csrf_state=([^;]+)/);
  const savedState = m ? m[1] : null;

  function page(message) {
    const safe = JSON.stringify(message); // valid JS string literal
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
(function(){
  var msg = ${safe};
  function receive(e){
    window.opener.postMessage(msg, e.origin);
    window.removeEventListener("message", receive, false);
  }
  window.addEventListener("message", receive, false);
  if (window.opener) window.opener.postMessage("authorizing:${provider}", "*");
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
  }

  if (!code || !returnedState || !savedState || returnedState !== savedState) {
    return page(`authorization:${provider}:error:${JSON.stringify({ message: "Invalid state or missing code" })}`);
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "genforward-cms",
    },
    body: JSON.stringify({
      client_id: env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
      redirect_uri: `${url.origin}/callback`,
    }),
  });

  const data = await tokenRes.json();
  if (data && data.access_token) {
    return page(`authorization:${provider}:success:${JSON.stringify({ token: data.access_token, provider })}`);
  }
  return page(`authorization:${provider}:error:${JSON.stringify(data || { message: "No token" })}`);
}
