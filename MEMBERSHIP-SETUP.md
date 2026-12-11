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
