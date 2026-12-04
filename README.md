# GEN FORWARD — Community Website

The GEN FORWARD site (**genforward.net**). Static, brand-aligned, and **content-managed**: all copy
lives in `data/site.yml` and the team edits it through `/admin`, no code required.

## Structure
- `index.html` — page shell (layout + hero artwork)
- `styles.css` — all styling. Brand: orange `#FF6B25`, purple `#6035C9`, lime `#C8F36A`, cream `#F8F5EF`, navy `#0B1F3A`; fonts Montserrat + Space Grotesk
- `app.js` — loads `data/site.yml` and renders the page from it
- `data/site.yml` — all editable content (single source of truth)
- `admin/` — Decap CMS (the `/admin` editor) and its field config
- `netlify.toml` — Netlify hosting config

## Edit content
Go to `/admin`, sign in, make changes, and Publish. Edits commit to `data/site.yml` and the site
rebuilds automatically. No one needs to touch the code.

## Preview locally
Content loads over HTTP, so run a local server (opening the file directly will not load the content):
```
python -m http.server 8000
```
then visit http://localhost:8000

## Netlify setup (one-time, dashboard)
1. Connect this repo to Netlify (**Add new site → Import from Git**).
2. Point **genforward.net** at Netlify in Cloudflare DNS.
3. Enable **Identity** and **Git Gateway** in the Netlify site settings, then invite the team as Identity users.

Once that is done, `/admin` works for every invited teammate.
