# Membership registration + review console — setup

This wires the `/join` form to our own Cloudflare D1 database and turns on the review
console at **genforward.net/review**. Everything stays on genforward.net; no third party.

Until these steps are done, the site still works, the form just does not store yet
(it says "application is in" but nothing is saved), and `/review` shows "not configured".

Do these once, in order.

## 1. Create the database
In the repo folder, run:

```
npx wrangler d1 create genf-members
```

It prints a block like:

```
[[d1_databases]]
binding = "DB"
database_name = "genf-members"
database_id = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

Copy the **database_id**.

## 2. Add the binding to wrangler.jsonc
Open `wrangler.jsonc` and add this block inside the top-level object (paste your real id):

```jsonc
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "genf-members",
      "database_id": "PASTE-YOUR-DATABASE-ID-HERE"
    }
  ]
```

(If you send me the database_id, I can make this edit and open the PR for you.)

## 3. Set the review-console password (runtime secret)
In the Cloudflare dashboard: **Workers & Pages → genforward → Settings →
Variables and Secrets** → add a **Secret** (not a plaintext variable, not a Build variable):

- Name: `ADMIN_PASSWORD`
- Value: a strong shared password for the C&M team

This is the one password the review team types to open `/review`. Share it only with
Merit, Becca and Aisha (and change it any time by editing the secret).

## 4. Deploy
Push to `main` (Cloudflare rebuilds automatically), or in the dashboard hit **Retry deployment**.

The members table is created automatically the first time someone registers or the first
time the console loads, so there is nothing else to run.

## 5. Set the members-space invite link
In `public/review/index.html` near the top of the script there is:

```js
var COMMUNITY_LINK='[paste the members community invite link here]';
```

Put the real members space link there (for now, the WhatsApp Community invite link). It is
used to pre-fill the "Send welcome" email after you approve someone.

---

## How the team uses it
1. Applicant fills **genforward.net/join** (now includes a LinkedIn/social link).
2. Open **genforward.net/review**, enter the team password.
3. Each applicant shows under **Pending** with their details and a clickable social link.
4. **Approve to General** (moves them to Approved, General tier) or **Reject**.
5. On an approved applicant, hit **✉ Send welcome** — it opens an email to them, pre-filled
   with the welcome message and the community link, ready to send from your GEN-F inbox.

Data lives in our D1 database, readable only through the password-protected console. The
same data (skills, profession, social link) is what the future Employment and Innovation
Hubs will build on.

---

# Phase A — members platform (app.genforward.net)

The members app (activation, login, members home, announcements with reactions, directory,
profile, and admin role management) runs on the **same Worker and the same D1 database**.
It is served on the **app.** subdomain. Do these once, after the steps above.

## A1. Point app.genforward.net at the Worker
Cloudflare dashboard → **Workers & Pages → genforward → Settings → Domains & Routes → Add →
Custom domain** → enter `app.genforward.net`. Cloudflare creates the DNS record automatically.
(No purchase, it is a subdomain of a domain you already own.)

The Worker detects the `app.` hostname and serves the members app from `/app/*`, so:
- `app.genforward.net` → members sign-in / home
- `app.genforward.net/activate?token=…` → account activation

## A2. Set the super-admin founders (permanent)
Dashboard → genforward → Settings → **Variables and Secrets**. Add a **Variable** (plain is fine):
- Name: `SUPERADMIN_EMAILS`
- Value: your and Merit's member emails, comma-separated (the emails you will register with),
  e.g. `tobi@genforward.net, merit@genforward.net`

Anyone whose account email is on this list is always **Super Admin**, and no one can promote or
demote them from inside the app. Only you two can change this list, here.

## A3. Set the session signing secret (recommended)
Add a **Secret** named `SESSION_SECRET` (any long random string). It signs member login
sessions. If you skip it, the app reuses `ADMIN_PASSWORD` for signing, which works but means
changing the review-console password logs everyone out. A dedicated `SESSION_SECRET` avoids that.

## A4. Bootstrap the founders' accounts
1. You and Merit register at **genforward.net/join** with the same emails you put in
   `SUPERADMIN_EMAILS`.
2. Approve yourselves in **genforward.net/review**.
3. Open the welcome email (or the activation link) → set a password at
   `app.genforward.net/activate?token=…` → you are in, as Super Admin.
4. From the app's **Members** tab, promote the other founding members to **Admin** so they can
   post announcements and run the community.

## How members get in
On approval in the review console, each member gets a unique activation token. The welcome email
("✉ Send welcome") carries `app.genforward.net/activate?token=…` — a one-time link to set their
password and activate. After that they sign in at `app.genforward.net`.

## Roles
- **Member** — reads announcements, reacts, appears in the directory (opt-in), edits their profile.
- **Admin** — founding/core team: post, edit, delete announcements; view the member list.
- **Super Admin** — Tobi and Merit (set by `SUPERADMIN_EMAILS`): everything, plus promote/demote
  Admins. Super Admins cannot be changed from inside the app.

## What is intentionally NOT in Phase A
Real-time chat/messaging is **Phase B** (Cloudflare Durable Objects + WebSockets), together with
moderation and push notifications. Mobile apps are **Phase C** (PWA first, then Expo builds for the
Play Store and App Store). Phase A's API is already clean JSON, so the Expo app will reuse it.
