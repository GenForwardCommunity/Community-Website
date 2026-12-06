# GEN FORWARD — Community Website

The GEN FORWARD site (**genforward.net**). Static, brand-aligned, and **content-managed**: all copy
lives in `public/data/site.yml` and the team edits it through `/admin`, no code required.

Hosted free on **Cloudflare (Workers with static assets)**. The CMS editor logs in with **GitHub**
(no Netlify, no watermark).

## Structure
- `public/` — the static site Cloudflare serves
  - `index.html`, `styles.css`, `app.js`, `og-image.png`
  - `data/site.yml` — all editable content (single source of truth)
  - `admin/` — Decap CMS (`/admin`) and its field config
- `src/index.js` — the Worker. Serves `public/` and handles the GitHub login endpoints `/auth` and `/callback`
- `wrangler.jsonc` — Cloudflare config (name, static assets binding)

## Edit content
Go to `/admin`, click **Login with GitHub**, make changes, Publish. Edits commit to
`public/data/site.yml` and the site redeploys automatically. Editors need **write access to this repo**
(add them as collaborators).

## Preview locally
```
npx wrangler dev
```
(serves the site and the /auth /callback routes). A plain `python -m http.server public` also shows the
site, but the CMS login needs the Worker.

## Deploy (Cloudflare, one-time)
1. **GitHub OAuth App** (GenForwardCommunity → Settings → Developer settings → OAuth Apps):
   Homepage `https://genforward.net`, Callback `https://genforward.net/callback`. Copy the Client ID and a Client secret.
2. **Cloudflare → Workers & Pages → Create application → From Git repository** → this repo (GenForwardCommunity/Community-Website), branch `main`. With `wrangler.jsonc` present it deploys the Worker + static assets automatically.
3. In the Worker → **Settings → Variables and Secrets**, add:
   - `GITHUB_OAUTH_CLIENT_ID`
   - `GITHUB_OAUTH_CLIENT_SECRET`
   Then redeploy.
4. Worker → **Domains & Routes → add `genforward.net`** (and `www` if wanted). Remove the old Netlify DNS records.
5. Add content editors as **repo collaborators**, then delete the Netlify project.
