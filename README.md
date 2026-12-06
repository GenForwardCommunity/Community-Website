# GEN FORWARD — Community Website

The GEN FORWARD site (**genforward.net**). Static, brand-aligned, and **content-managed**: all copy
lives in `data/site.yml` and the team edits it through `/admin`, no code required.

Hosted free on **Cloudflare Pages**. The CMS editor logs in with **GitHub** (no Netlify, no watermark).

## Structure
- `index.html` — page shell (layout + hero artwork)
- `styles.css` — all styling. Brand: orange `#FF6B25`, purple `#6035C9`, lime `#C8F36A`, cream `#F8F5EF`, navy `#0B1F3A`; fonts Montserrat + Space Grotesk
- `app.js` — loads `data/site.yml` and renders the page from it
- `data/site.yml` — all editable content (single source of truth)
- `admin/` — Decap CMS (the `/admin` editor) and its field config
- `functions/` — Cloudflare Pages Functions `auth` + `callback`: the free GitHub-login broker for the CMS

## Edit content
Go to `/admin`, click **Login with GitHub**, make changes, and Publish. Edits commit to
`data/site.yml` and the site rebuilds automatically. Editors must have **write access to this repo**
(add them as repo collaborators).

## Preview locally
Content loads over HTTP, so run a local server (opening the file directly will not load the content):
```
python -m http.server 8000
```
then visit http://localhost:8000  (the `/admin` editor only works once deployed, since login needs the Pages Functions).

## Deploy (Cloudflare Pages, one-time)
1. **Create a GitHub OAuth App** (GitHub → Settings → Developer settings → OAuth Apps):
   - Homepage URL: `https://genforward.net`
   - Authorization callback URL: `https://genforward.net/callback`
   - Note the **Client ID** and generate a **Client secret**.
2. **Cloudflare Pages → Create a project → Connect to Git** → this repo, branch `main`.
   - Framework preset: none. Build command: empty. Build output directory: `/` (root).
3. In the Pages project → **Settings → Environment variables**, add:
   - `GITHUB_OAUTH_CLIENT_ID` = the OAuth app's Client ID
   - `GITHUB_OAUTH_CLIENT_SECRET` = the OAuth app's Client secret
4. **Custom domains → add `genforward.net`** (Cloudflare wires the DNS automatically since the domain is on Cloudflare). Remove the old Netlify DNS records.
5. Redeploy. Then `/admin` works with GitHub login, and the site is served free from Cloudflare with no watermark.
