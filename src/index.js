// Cloudflare Worker for GEN FORWARD.
// Static files in /public are served via the ASSETS binding.
// Handles:
//   - CMS GitHub login:        /auth, /callback        (secrets: GITHUB_OAUTH_CLIENT_ID/SECRET)
//   - Membership registration: POST /api/register      (D1 binding "DB")
//   - Review console:          /api/admin/*  + /review  (secret: ADMIN_PASSWORD)
//   - Members platform (app.genforward.net): /api/app/* + /app/*
//       secrets/vars: SESSION_SECRET (optional, falls back to ADMIN_PASSWORD),
//                     SUPERADMIN_EMAILS (comma-separated founder emails = permanent super admins)

const PROVIDER = "github";
const EMOJIS = ["❤️", "👍", "🎉", "🔥", "👏"];

/* ---------- small helpers ---------- */

function json(obj, status = 200, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(extraHeaders || {}) },
  });
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=+$/, "");
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function bytesToB64(bytes) { return btoa(String.fromCharCode(...bytes)); }
function b64ToBytes(b64) { const bin = atob(b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }

async function hashPassword(password, saltB64) {
  const salt = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return { salt: bytesToB64(salt), hash: bytesToB64(new Uint8Array(bits)) };
}
async function verifyPassword(password, saltB64, hashB64) {
  if (!saltB64 || !hashB64) return false;
  const { hash } = await hashPassword(password, saltB64);
  return timingSafeEqual(hash, hashB64);
}

/* ---------- schema ---------- */

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS members (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, " +
      "full_name TEXT, age_range TEXT, gender TEXT, location TEXT, " +
      "phone TEXT, email TEXT, occupation TEXT, social_link TEXT, " +
      "reason TEXT, skills TEXT, consent INTEGER, " +
      "status TEXT DEFAULT 'pending', tier TEXT, reviewed_at TEXT, " +
      "activation_token TEXT, activated_at TEXT, password_hash TEXT, password_salt TEXT, " +
      "role TEXT DEFAULT 'member', show_in_directory INTEGER DEFAULT 1, bio TEXT, can_review INTEGER DEFAULT 0, " +
      "social_platform TEXT, welcomed_at TEXT, tag TEXT, avatar_url TEXT, quote TEXT, rank TEXT, rank_weight INTEGER DEFAULT 0)"
  ).run();
  const alters = [
    "ALTER TABLE members ADD COLUMN social_link TEXT",
    "ALTER TABLE members ADD COLUMN status TEXT DEFAULT 'pending'",
    "ALTER TABLE members ADD COLUMN tier TEXT",
    "ALTER TABLE members ADD COLUMN reviewed_at TEXT",
    "ALTER TABLE members ADD COLUMN activation_token TEXT",
    "ALTER TABLE members ADD COLUMN activated_at TEXT",
    "ALTER TABLE members ADD COLUMN password_hash TEXT",
    "ALTER TABLE members ADD COLUMN password_salt TEXT",
    "ALTER TABLE members ADD COLUMN role TEXT DEFAULT 'member'",
    "ALTER TABLE members ADD COLUMN show_in_directory INTEGER DEFAULT 1",
    "ALTER TABLE members ADD COLUMN bio TEXT",
    "ALTER TABLE members ADD COLUMN can_review INTEGER DEFAULT 0",
    "ALTER TABLE members ADD COLUMN social_platform TEXT",
    "ALTER TABLE members ADD COLUMN welcomed_at TEXT",
    "ALTER TABLE members ADD COLUMN tag TEXT",
    "ALTER TABLE members ADD COLUMN avatar_url TEXT",
    "ALTER TABLE members ADD COLUMN quote TEXT",
    "ALTER TABLE members ADD COLUMN rank TEXT",
    "ALTER TABLE members ADD COLUMN rank_weight INTEGER DEFAULT 0",
    "ALTER TABLE announcements ADD COLUMN image_url TEXT",
  ];
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS announcements (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, author_id INTEGER, author_name TEXT, title TEXT, body TEXT, pinned INTEGER DEFAULT 0, image_url TEXT)"
  ).run();
  for (const a of alters) { try { await env.DB.prepare(a).run(); } catch (_) {} }
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS reactions (id INTEGER PRIMARY KEY AUTOINCREMENT, announcement_id INTEGER, member_id INTEGER, emoji TEXT, created_at TEXT)"
  ).run();
  // Phase 2: member feed (everyone can post), comments, reactions, reports.
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, author_id INTEGER, author_name TEXT, body TEXT, image_url TEXT, removed INTEGER DEFAULT 0, removed_by INTEGER)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS post_reactions (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, member_id INTEGER, emoji TEXT, created_at TEXT)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS post_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, member_id INTEGER, author_name TEXT, body TEXT, created_at TEXT, removed INTEGER DEFAULT 0)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS post_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, member_id INTEGER, reason TEXT, created_at TEXT)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, member_id INTEGER, name TEXT, photo TEXT, role TEXT, body TEXT)"
  ).run();
  schemaReady = true;
}

/* ---------- CMS GitHub OAuth (unchanged) ---------- */

function authRedirect(env, url) {
  if (!env.GITHUB_OAUTH_CLIENT_ID) return new Response("Missing GITHUB_OAUTH_CLIENT_ID", { status: 500 });
  const state = crypto.randomUUID();
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID);
  gh.searchParams.set("redirect_uri", `${url.origin}/callback`);
  gh.searchParams.set("scope", "repo,user");
  gh.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: { Location: gh.toString(), "Set-Cookie": `csrf_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600` },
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
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "csrf_state=; Path=/; Max-Age=0" } });
  };
  if (!code || !returnedState || !savedState || returnedState !== savedState) {
    return page(`authorization:${PROVIDER}:error:${JSON.stringify({ message: "Invalid state or missing code" })}`);
  }
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "genforward-cms" },
    body: JSON.stringify({ client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code, redirect_uri: `${url.origin}/callback` }),
  });
  const data = await tokenRes.json();
  if (data && data.access_token) return page(`authorization:${PROVIDER}:success:${JSON.stringify({ token: data.access_token, provider: PROVIDER })}`);
  return page(`authorization:${PROVIDER}:error:${JSON.stringify(data || { message: "No token" })}`);
}

/* ---------- membership registration ---------- */

async function handleRegister(request, env) {
  let data;
  try { data = await request.json(); } catch (_) { return json({ ok: false, error: "Invalid submission." }, 400); }
  const required = ["full_name", "age_range", "location", "phone", "email", "occupation", "reason", "skills"];
  for (const k of required) if (!data[k] || !String(data[k]).trim()) return json({ ok: false, error: "Please fill all required fields." }, 400);
  if (!data.consent) return json({ ok: false, error: "Consent is required to join." }, 400);

  if (env.DB) {
    try {
      await ensureSchema(env);
      await env.DB.prepare(
        "INSERT INTO members (created_at, full_name, age_range, gender, location, phone, email, occupation, social_link, social_platform, reason, skills, consent, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending')"
      ).bind(
        new Date().toISOString(), data.full_name, data.age_range, data.gender || "", data.location,
        data.phone, data.email, data.occupation, data.social_link || "", String(data.social_platform || "").slice(0, 40),
        data.reason, data.skills, 1
      ).run();
    } catch (_) { return json({ ok: false, error: "Could not save right now. Please try again." }, 500); }
    return json({ ok: true, stored: true });
  }
  return json({ ok: true, stored: false });
}

/* ---------- review console auth (shared password) ---------- */

const ADMIN_SESSION = "genf-admin-v1";

async function isAdminAuthed(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)genf_admin=([^;]+)/);
  if (!m) return false;
  const expected = await sign(ADMIN_SESSION, env.ADMIN_PASSWORD);
  return timingSafeEqual(decodeURIComponent(m[1]), expected);
}

async function adminLogin(request, env) {
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: "Review console is not configured yet." }, 503);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  if (!body || !timingSafeEqual(String(body.password || ""), env.ADMIN_PASSWORD)) return json({ ok: false, error: "Wrong password." }, 401);
  const token = await sign(ADMIN_SESSION, env.ADMIN_PASSWORD);
  return json({ ok: true }, 200, { "Set-Cookie": `genf_admin=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=43200` });
}
function adminLogout() { return json({ ok: true }, 200, { "Set-Cookie": "genf_admin=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" }); }

async function adminList(request, env) {
  if (!(await isAdminAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: true, members: [], counts: { pending: 0, approved: 0, rejected: 0, all: 0 } });
  await ensureSchema(env);
  const url = new URL(request.url);
  const valid = ["pending", "approved", "rejected", "all"];
  const want = valid.includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "pending";
  const rows = want === "all"
    ? (await env.DB.prepare("SELECT * FROM members ORDER BY created_at DESC").all()).results
    : (await env.DB.prepare("SELECT * FROM members WHERE status = ? ORDER BY created_at DESC").bind(want).all()).results;
  const c = (await env.DB.prepare(
    "SELECT SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) AS approved, SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) AS rejected, COUNT(*) AS all_count FROM members"
  ).all()).results[0] || {};
  return json({ ok: true, members: rows || [], counts: { pending: c.pending || 0, approved: c.approved || 0, rejected: c.rejected || 0, all: c.all_count || 0 } });
}

async function adminUpdate(request, env) {
  if (!(await isAdminAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: false, error: "No database bound." }, 503);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body && body.id, 10);
  const action = body && body.action;
  if (!id || !["approve", "reject", "reset"].includes(action)) return json({ ok: false, error: "Bad request." }, 400);
  await ensureSchema(env);
  if (action === "approve") {
    const row = (await env.DB.prepare("SELECT activated_at, activation_token FROM members WHERE id=?").bind(id).all()).results[0];
    const token = row && row.activated_at ? (row.activation_token || null) : crypto.randomUUID();
    await env.DB.prepare("UPDATE members SET status='approved', tier='General', reviewed_at=?, activation_token=? WHERE id=?")
      .bind(new Date().toISOString(), token, id).run();
  } else {
    const status = action === "reject" ? "rejected" : "pending";
    const reviewedAt = action === "reset" ? null : new Date().toISOString();
    await env.DB.prepare("UPDATE members SET status=?, tier=?, reviewed_at=? WHERE id=?")
      .bind(status, action === "reject" ? null : null, reviewedAt, id).run();
  }
  return json({ ok: true });
}

/* ---------- welcome email (shared by review console + app) ---------- */

function escHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Builds the branded welcome email for an approved member.
function welcomeEmail(m, env) {
  const first = escHtml(String(m.full_name || "").trim().split(/\s+/)[0] || "there");
  const appBase = String(env.APP_BASE || "https://app.genforward.net").replace(/\/+$/, "");
  const siteBase = String(env.SITE_BASE || "https://genforward.net").replace(/\/+$/, "");
  const link = appBase + "/activate" + (m.activation_token ? "?token=" + encodeURIComponent(m.activation_token) : "");
  const logo = siteBase + "/genf-logo.webp";
  const subject = "You are in. Welcome to GEN FORWARD";
  const text =
    "Hi " + (m.full_name || "there").split(/\s+/)[0] + ",\n\n" +
    "You are in. Welcome to GEN FORWARD.\n\n" +
    "Activate your member account with your personal link:\n" + link + "\n\n" +
    "Inside you can meet other members and find collaborators, get first access to our events, " +
    "opportunities and partner openings, and share what you are building and what you need.\n\n" +
    "See you inside.\nGEN FORWARD. Connect. Grow. Shape tomorrow.";
  const html =
`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F8F5EF;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8F5EF;padding:28px 12px;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#0B1F3A;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid rgba(11,31,58,.12);">
<tr><td style="background:#0B1F3A;padding:22px 28px;" align="left">
<img src="${logo}" alt="GEN FORWARD" width="46" height="46" style="display:inline-block;vertical-align:middle;border:0;">
<span style="color:#F8F5EF;font-weight:800;font-size:18px;letter-spacing:.3px;vertical-align:middle;margin-left:10px;">GEN FORWARD</span>
</td></tr>
<tr><td style="padding:30px 28px 8px;">
<h1 style="margin:0 0 6px;font-size:24px;font-weight:800;color:#0B1F3A;">You are in, ${first}. 🧡</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#44505f;">Welcome to GEN FORWARD. Your membership has been approved to the <b style="color:#0B1F3A;">General tier</b>.</p>
</td></tr>
<tr><td align="center" style="padding:4px 28px 22px;">
<a href="${link}" style="display:inline-block;background:#FF6B25;color:#0B1F3A;font-weight:800;font-size:16px;text-decoration:none;padding:14px 30px;border-radius:12px;">Activate your account</a>
<p style="margin:12px 0 0;font-size:12px;color:#8a93a0;">Your personal link, just for you.</p>
</td></tr>
<tr><td style="padding:0 28px 26px;">
<p style="margin:0;font-size:15px;line-height:1.7;color:#44505f;">Inside you can:</p>
<ul style="margin:8px 0 0;padding-left:20px;font-size:15px;line-height:1.7;color:#44505f;">
<li>Meet other members and find collaborators</li>
<li>Get first access to our events, opportunities and partner openings</li>
<li>Share what you are building and what you need</li>
</ul>
</td></tr>
<tr><td style="background:#F8F5EF;padding:18px 28px;border-top:1px solid rgba(11,31,58,.1);">
<p style="margin:0;font-size:13px;color:#8a93a0;">GEN FORWARD · Connect. Grow. Shape tomorrow.<br><a href="${siteBase}" style="color:#6035C9;text-decoration:none;">genforward.net</a></p>
</td></tr>
</table></td></tr></table></body></html>`;
  return { to: m.email || "", subject, html, text };
}

async function sendViaResend(env, msg) {
  if (!env.RESEND_API_KEY) {
    return { ok: false, status: 503, error: "Email sending is not set up yet. Add the RESEND_API_KEY secret in Cloudflare to enable automatic sending." };
  }
  if (!msg.to) return { ok: false, status: 400, error: "This member has no email address on file." };
  const from = env.MAIL_FROM || "GEN FORWARD <hello@genforward.net>";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
    });
    if (r.ok) return { ok: true };
    let detail = "";
    try { const j = await r.json(); detail = (j && (j.message || j.name)) || ""; } catch (_) {}
    return { ok: false, status: 502, error: "Email service rejected the send" + (detail ? ": " + detail : " (check the domain is verified in Resend).") };
  } catch (_) {
    return { ok: false, status: 502, error: "Could not reach the email service. Please try again." };
  }
}

async function loadMemberById(env, id) {
  const n = parseInt(id, 10);
  if (!n) return null;
  return (await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(n).all()).results[0] || null;
}

// Preview + send, shared logic once the caller has authorized.
async function doWelcomePreview(env, id) {
  await ensureSchema(env);
  const m = await loadMemberById(env, id);
  if (!m) return json({ ok: false, error: "Applicant not found." }, 404);
  const e = welcomeEmail(m, env);
  return json({ ok: true, to: e.to, subject: e.subject, html: e.html });
}
async function doWelcomeSend(env, id) {
  await ensureSchema(env);
  const m = await loadMemberById(env, id);
  if (!m) return json({ ok: false, error: "Applicant not found." }, 404);
  if (m.status !== "approved") return json({ ok: false, error: "Approve the applicant before sending the welcome." }, 400);
  if (!m.activation_token) return json({ ok: false, error: "No activation link yet. Move to pending and approve again." }, 400);
  const res = await sendViaResend(env, welcomeEmail(m, env));
  if (!res.ok) return json({ ok: false, error: res.error }, res.status || 502);
  try { await env.DB.prepare("UPDATE members SET welcomed_at=? WHERE id=?").bind(new Date().toISOString(), m.id).run(); } catch (_) {}
  return json({ ok: true });
}

async function adminWelcomePreview(request, env) {
  if (!(await isAdminAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: false, error: "No database bound." }, 503);
  return doWelcomePreview(env, new URL(request.url).searchParams.get("id"));
}
async function adminSendWelcome(request, env) {
  if (!(await isAdminAuthed(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: false, error: "No database bound." }, 503);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  return doWelcomeSend(env, body && body.id);
}

/* ---------- members platform (app.genforward.net) ---------- */

function superEmails(env) {
  return (env.SUPERADMIN_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
}
function effectiveRole(row, env) {
  if (row && row.email && superEmails(env).includes(String(row.email).toLowerCase())) return "superadmin";
  return (row && row.role) || "member";
}
function isStaff(role) { return role === "admin" || role === "superadmin"; }

function sessionSecret(env) { return env.SESSION_SECRET || env.ADMIN_PASSWORD || null; }

async function setMemberCookie(id, env) {
  const sig = await sign("m:" + id, sessionSecret(env));
  return `genf_member=${encodeURIComponent(id + "." + sig)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;
}

async function currentMember(request, env) {
  const sk = sessionSecret(env);
  if (!sk || !env.DB) return null;
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)genf_member=([^;]+)/);
  if (!m) return null;
  const raw = decodeURIComponent(m[1]);
  const dot = raw.lastIndexOf(".");
  if (dot < 0) return null;
  const id = raw.slice(0, dot), sig = raw.slice(dot + 1);
  const expected = await sign("m:" + id, sk);
  if (!timingSafeEqual(sig, expected)) return null;
  await ensureSchema(env);
  const row = (await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(parseInt(id, 10)).all()).results[0];
  // Access is tied to an approved + activated account. Moving a member back to
  // pending or rejecting them revokes their access immediately (even mid-session).
  if (!row || !row.activated_at || row.status !== "approved") return null;
  row.effective_role = effectiveRole(row, env);
  return row;
}

function publicMember(m) {
  const role = m.effective_role || m.role || "member";
  return {
    id: m.id, full_name: m.full_name, email: m.email, role: role,
    tier: m.tier, occupation: m.occupation, location: m.location, skills: m.skills,
    social_link: m.social_link, bio: m.bio || "", age_range: m.age_range,
    show_in_directory: !!m.show_in_directory, tag: m.tag || "",
    avatar_url: m.avatar_url || "", quote: m.quote || "",
    can_review: !!m.can_review, is_reviewer: role === "superadmin" || !!m.can_review,
  };
}

async function appActivateInfo(request, env) {
  if (!env.DB || !sessionSecret(env)) return json({ ok: false, error: "Platform not configured yet." }, 503);
  await ensureSchema(env);
  const token = new URL(request.url).searchParams.get("token") || "";
  if (!token) return json({ ok: false, error: "Missing link." }, 400);
  const row = (await env.DB.prepare("SELECT full_name, email, activated_at FROM members WHERE activation_token=? AND status='approved'").bind(token).all()).results[0];
  if (!row || row.activated_at) return json({ ok: false, error: "This link is invalid or already used." }, 404);
  return json({ ok: true, full_name: row.full_name, email: row.email });
}

async function appActivate(request, env) {
  if (!env.DB || !sessionSecret(env)) return json({ ok: false, error: "Platform not configured yet." }, 503);
  await ensureSchema(env);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const token = String(body.token || "");
  const password = String(body.password || "");
  if (password.length < 8) return json({ ok: false, error: "Use a password of at least 8 characters." }, 400);
  const row = (await env.DB.prepare("SELECT * FROM members WHERE activation_token=? AND status='approved'").bind(token).all()).results[0];
  if (!row || row.activated_at) return json({ ok: false, error: "This link is invalid or already used." }, 404);
  const { salt, hash } = await hashPassword(password);
  await env.DB.prepare("UPDATE members SET password_hash=?, password_salt=?, activated_at=?, activation_token=NULL WHERE id=?")
    .bind(hash, salt, new Date().toISOString(), row.id).run();
  return json({ ok: true }, 200, { "Set-Cookie": await setMemberCookie(row.id, env) });
}

async function appLogin(request, env) {
  if (!env.DB || !sessionSecret(env)) return json({ ok: false, error: "Platform not configured yet." }, 503);
  await ensureSchema(env);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const email = String(body.email || "").trim();
  const password = String(body.password || "");
  const row = (await env.DB.prepare("SELECT * FROM members WHERE lower(email)=lower(?) AND activated_at IS NOT NULL").bind(email).all()).results[0];
  if (!row || !(await verifyPassword(password, row.password_salt, row.password_hash))) {
    return json({ ok: false, error: "Wrong email or password." }, 401);
  }
  if (row.status !== "approved") {
    return json({ ok: false, error: "This account is not active. Please contact the Community & Membership team." }, 403);
  }
  return json({ ok: true }, 200, { "Set-Cookie": await setMemberCookie(row.id, env) });
}

function appLogout() { return json({ ok: true }, 200, { "Set-Cookie": "genf_member=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" }); }

async function appMe(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  return json({ ok: true, me: publicMember(me) });
}

async function appUpdateProfile(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const bio = String(body.bio || "").slice(0, 600);
  const social = String(body.social_link || "").slice(0, 300);
  const show = body.show_in_directory ? 1 : 0;
  const quote = String(body.quote || "").slice(0, 200);
  const avatar = String(body.avatar_url || "").slice(0, 300);
  const skills = String(body.skills || "").slice(0, 600);
  // Full name is editable; keep the existing name if a blank value comes in.
  const name = String(body.full_name || "").trim().slice(0, 80) || me.full_name;
  // Everyone can set name, photo, bio, skills, quote, social, directory opt-in. The
  // community tag (e.g. "Brand & Comms Lead") can be set only by staff.
  await env.DB.prepare("UPDATE members SET full_name=?, bio=?, social_link=?, show_in_directory=?, quote=?, avatar_url=?, skills=? WHERE id=?")
    .bind(name, bio, social, show, quote, avatar, skills, me.id).run();
  if (isStaff(me.effective_role) && body.tag !== undefined) {
    await env.DB.prepare("UPDATE members SET tag=? WHERE id=?").bind(String(body.tag || "").slice(0, 60), me.id).run();
  }
  return json({ ok: true });
}

async function appDirectory(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  const rows = (await env.DB.prepare(
    "SELECT id, full_name, email, role, occupation, location, skills, social_link, bio, tag, avatar_url, quote FROM members WHERE activated_at IS NOT NULL AND status='approved'"
  ).all()).results || [];
  const rank = { superadmin: 0, admin: 1, member: 2 };
  const members = rows.map((r) => ({
    id: r.id, full_name: r.full_name, role: effectiveRole(r, env), occupation: r.occupation,
    location: r.location, skills: r.skills, social_link: r.social_link, bio: r.bio || "", tag: r.tag || "",
    avatar_url: r.avatar_url || "", quote: r.quote || "",
  }));
  // Order: super admins, then admins, then members; alphabetical within each.
  members.sort((a, b) => {
    const d = (rank[a.role] ?? 3) - (rank[b.role] ?? 3);
    return d !== 0 ? d : (a.full_name || "").localeCompare(b.full_name || "");
  });
  return json({ ok: true, members });
}

async function reactionSummary(env, ids, meId) {
  if (!ids.length) return {};
  const placeholders = ids.map(() => "?").join(",");
  const rows = (await env.DB.prepare(`SELECT announcement_id, emoji, member_id FROM reactions WHERE announcement_id IN (${placeholders})`).bind(...ids).all()).results || [];
  const map = {};
  ids.forEach((id) => { map[id] = { counts: {}, mine: {} }; });
  rows.forEach((r) => {
    const b = map[r.announcement_id]; if (!b) return;
    b.counts[r.emoji] = (b.counts[r.emoji] || 0) + 1;
    if (r.member_id === meId) b.mine[r.emoji] = true;
  });
  return map;
}

async function appAnnouncements(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  const rows = (await env.DB.prepare(
    "SELECT a.*, m.tag AS author_tag, m.role AS author_role, m.email AS author_email, m.avatar_url AS author_photo FROM announcements a LEFT JOIN members m ON m.id = a.author_id ORDER BY a.pinned DESC, a.created_at DESC"
  ).all()).results || [];
  const summary = await reactionSummary(env, rows.map((r) => r.id), me.id);
  const list = rows.map((r) => ({
    id: r.id, created_at: r.created_at, author_name: r.author_name, title: r.title, body: r.body,
    image_url: r.image_url || "", author_tag: r.author_tag || "", author_photo: r.author_photo || "",
    author_role: effectiveRole({ email: r.author_email, role: r.author_role }, env),
    pinned: !!r.pinned, reactions: (summary[r.id] && summary[r.id].counts) || {}, mine: (summary[r.id] && summary[r.id].mine) || {},
  }));
  return json({ ok: true, announcements: list, emojis: EMOJIS, role: me.effective_role });
}

async function appPostAnnouncement(request, env) {
  const me = await currentMember(request, env);
  if (!me || !isStaff(me.effective_role)) return json({ ok: false, error: "forbidden" }, 403);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.id, 10);
  const title = String(body.title || "").trim().slice(0, 140);
  const text = String(body.body || "").trim().slice(0, 4000);
  const pinned = body.pinned ? 1 : 0;
  const imageUrl = String(body.image_url || "").slice(0, 300);
  if (body.action === "delete") {
    if (!id) return json({ ok: false, error: "Bad request." }, 400);
    await env.DB.prepare("DELETE FROM announcements WHERE id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM reactions WHERE announcement_id=?").bind(id).run();
    return json({ ok: true });
  }
  if (!title || !text) return json({ ok: false, error: "A title and a message are both needed." }, 400);
  if (id) {
    await env.DB.prepare("UPDATE announcements SET title=?, body=?, pinned=?, image_url=? WHERE id=?").bind(title, text, pinned, imageUrl, id).run();
  } else {
    await env.DB.prepare("INSERT INTO announcements (created_at, author_id, author_name, title, body, pinned, image_url) VALUES (?,?,?,?,?,?,?)")
      .bind(new Date().toISOString(), me.id, me.full_name, title, text, pinned, imageUrl).run();
  }
  return json({ ok: true });
}

// Image upload (any member: profile photos; staff: announcement images). Stored in the MEDIA R2 bucket.
async function appUpload(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.MEDIA) return json({ ok: false, error: "Image upload is not set up yet. Add the R2 bucket binding MEDIA in Cloudflare." }, 503);
  const ct = request.headers.get("Content-Type") || "";
  if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(ct)) return json({ ok: false, error: "Please upload a PNG, JPG, WEBP or GIF image." }, 400);
  const buf = await request.arrayBuffer();
  if (buf.byteLength > 6 * 1024 * 1024) return json({ ok: false, error: "Image is too large (max 6 MB). It should already be resized." }, 413);
  const ext = ct.split("/")[1].replace("jpeg", "jpg");
  const key = "ann/" + crypto.randomUUID() + "." + ext;
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: ct } });
  return json({ ok: true, url: "/api/app/media/" + key });
}

async function appMedia(request, env, p) {
  if (!env.MEDIA) return new Response("Not found", { status: 404 });
  const key = p.replace(/^\/api\/app\/media\//, "");
  if (!key || key.indexOf("..") >= 0) return new Response("Not found", { status: 404 });
  const obj = await env.MEDIA.get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  headers.set("Content-Type", (obj.httpMetadata && obj.httpMetadata.contentType) || "application/octet-stream");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
  return new Response(obj.body, { headers });
}

async function appReact(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const aid = parseInt(body.announcement_id, 10);
  const emoji = String(body.emoji || "");
  if (!aid || !EMOJIS.includes(emoji)) return json({ ok: false, error: "Bad request." }, 400);
  const existing = (await env.DB.prepare("SELECT id FROM reactions WHERE announcement_id=? AND member_id=? AND emoji=?").bind(aid, me.id, emoji).all()).results[0];
  if (existing) await env.DB.prepare("DELETE FROM reactions WHERE id=?").bind(existing.id).run();
  else await env.DB.prepare("INSERT INTO reactions (announcement_id, member_id, emoji, created_at) VALUES (?,?,?,?)").bind(aid, me.id, emoji, new Date().toISOString()).run();
  const summary = await reactionSummary(env, [aid], me.id);
  return json({ ok: true, reactions: (summary[aid] && summary[aid].counts) || {}, mine: (summary[aid] && summary[aid].mine) || {} });
}

/* ---------- member feed (Phase 2A): everyone can post ---------- */

function roleBoost(role) { return role === "superadmin" ? 40 : role === "admin" ? 20 : 0; }

// Transparent "Top" ranking: role boost (founders/admins reach further) + engagement + recency.
// Nothing is hidden — "Latest" shows everything newest-first.
async function appPosts(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  const staff = isStaff(me.effective_role);
  let sort = new URL(request.url).searchParams.get("sort");
  if (sort === "reported" && !staff) sort = "top";
  if (!["top", "latest", "reported"].includes(sort)) sort = "top";

  const rows = (await env.DB.prepare(
    "SELECT p.*, m.avatar_url AS author_photo, m.tag AS author_tag, m.role AS author_role, m.email AS author_email " +
    "FROM posts p LEFT JOIN members m ON m.id = p.author_id WHERE p.removed = 0 ORDER BY p.created_at DESC LIMIT 300"
  ).all()).results || [];
  if (!rows.length) return json({ ok: true, posts: [], sort, emojis: EMOJIS });

  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => "?").join(",");
  const rx = (await env.DB.prepare(`SELECT post_id, emoji, member_id FROM post_reactions WHERE post_id IN (${ph})`).bind(...ids).all()).results || [];
  const rmap = {}; ids.forEach((id) => rmap[id] = { counts: {}, mine: {} });
  rx.forEach((r) => { const b = rmap[r.post_id]; if (!b) return; b.counts[r.emoji] = (b.counts[r.emoji] || 0) + 1; if (r.member_id === me.id) b.mine[r.emoji] = true; });
  const cc = (await env.DB.prepare(`SELECT post_id, COUNT(*) AS n FROM post_comments WHERE removed = 0 AND post_id IN (${ph}) GROUP BY post_id`).bind(...ids).all()).results || [];
  const cmap = {}; cc.forEach((r) => cmap[r.post_id] = r.n);
  const rp = (await env.DB.prepare(`SELECT post_id, COUNT(*) AS n FROM post_reports WHERE post_id IN (${ph}) GROUP BY post_id`).bind(...ids).all()).results || [];
  const pmap = {}; rp.forEach((r) => pmap[r.post_id] = r.n);

  const now = Date.now();
  let list = rows.map((r) => {
    const arole = effectiveRole({ email: r.author_email, role: r.author_role }, env);
    const rc = rmap[r.id] || { counts: {}, mine: {} };
    const reactionsTotal = Object.keys(rc.counts).reduce((a, k) => a + rc.counts[k], 0);
    const comments = cmap[r.id] || 0;
    const reports = pmap[r.id] || 0;
    const hours = Math.max(0, (now - new Date(r.created_at).getTime()) / 3600000);
    const score = roleBoost(arole) + reactionsTotal * 3 + comments * 5 + 50 / (1 + hours / 18);
    return {
      id: r.id, created_at: r.created_at, author_id: r.author_id, author_name: r.author_name,
      author_photo: r.author_photo || "", author_tag: r.author_tag || "", author_role: arole,
      body: r.body, image_url: r.image_url || "", reactions: rc.counts, mine: rc.mine,
      comment_count: comments, report_count: staff ? reports : 0,
      can_remove: staff || r.author_id === me.id, _score: score, _rep: reports > 0,
    };
  });
  if (sort === "latest") list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  else if (sort === "reported") list = list.filter((p) => p._rep).sort((a, b) => b.report_count - a.report_count || new Date(b.created_at) - new Date(a.created_at));
  else list.sort((a, b) => b._score - a._score);
  list.forEach((p) => { delete p._score; delete p._rep; });
  return json({ ok: true, posts: list, sort, emojis: EMOJIS });
}

async function appCreatePost(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const text = String(body.body || "").trim().slice(0, 4000);
  const image = String(body.image_url || "").slice(0, 300);
  if (!text && !image) return json({ ok: false, error: "Write something or add an image." }, 400);
  await env.DB.prepare("INSERT INTO posts (created_at, author_id, author_name, body, image_url, removed) VALUES (?,?,?,?,?,0)")
    .bind(new Date().toISOString(), me.id, me.full_name, text, image).run();
  return json({ ok: true });
}

async function appDeletePost(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.id, 10); if (!id) return json({ ok: false, error: "Bad request." }, 400);
  const row = (await env.DB.prepare("SELECT author_id FROM posts WHERE id=?").bind(id).all()).results[0];
  if (!row) return json({ ok: true });
  if (row.author_id !== me.id && !isStaff(me.effective_role)) return json({ ok: false, error: "forbidden" }, 403);
  await env.DB.prepare("UPDATE posts SET removed=1, removed_by=? WHERE id=?").bind(me.id, id).run();
  return json({ ok: true });
}

async function appPostReact(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const pid = parseInt(body.post_id, 10); const emoji = String(body.emoji || "");
  if (!pid || !EMOJIS.includes(emoji)) return json({ ok: false, error: "Bad request." }, 400);
  const ex = (await env.DB.prepare("SELECT id FROM post_reactions WHERE post_id=? AND member_id=? AND emoji=?").bind(pid, me.id, emoji).all()).results[0];
  if (ex) await env.DB.prepare("DELETE FROM post_reactions WHERE id=?").bind(ex.id).run();
  else await env.DB.prepare("INSERT INTO post_reactions (post_id, member_id, emoji, created_at) VALUES (?,?,?,?)").bind(pid, me.id, emoji, new Date().toISOString()).run();
  const rx = (await env.DB.prepare("SELECT emoji, member_id FROM post_reactions WHERE post_id=?").bind(pid).all()).results || [];
  const counts = {}, mine = {}; rx.forEach((r) => { counts[r.emoji] = (counts[r.emoji] || 0) + 1; if (r.member_id === me.id) mine[r.emoji] = true; });
  return json({ ok: true, reactions: counts, mine });
}

async function appPostComments(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  const pid = parseInt(new URL(request.url).searchParams.get("post_id"), 10);
  if (!pid) return json({ ok: false, error: "Bad request." }, 400);
  const staff = isStaff(me.effective_role);
  const rows = (await env.DB.prepare(
    "SELECT c.*, m.avatar_url AS author_photo, m.tag AS author_tag, m.role AS author_role, m.email AS author_email " +
    "FROM post_comments c LEFT JOIN members m ON m.id = c.member_id WHERE c.post_id=? AND c.removed=0 ORDER BY c.created_at ASC"
  ).bind(pid).all()).results || [];
  const comments = rows.map((r) => ({
    id: r.id, created_at: r.created_at, author_name: r.author_name, author_photo: r.author_photo || "",
    author_tag: r.author_tag || "", author_role: effectiveRole({ email: r.author_email, role: r.author_role }, env),
    body: r.body, can_remove: staff || r.member_id === me.id,
  }));
  return json({ ok: true, comments });
}

async function appAddComment(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const pid = parseInt(body.post_id, 10); const text = String(body.body || "").trim().slice(0, 2000);
  if (!pid || !text) return json({ ok: false, error: "Write a comment." }, 400);
  const post = (await env.DB.prepare("SELECT id FROM posts WHERE id=? AND removed=0").bind(pid).all()).results[0];
  if (!post) return json({ ok: false, error: "Post not found." }, 404);
  await env.DB.prepare("INSERT INTO post_comments (post_id, member_id, author_name, body, created_at, removed) VALUES (?,?,?,?,?,0)")
    .bind(pid, me.id, me.full_name, text, new Date().toISOString()).run();
  return json({ ok: true });
}

async function appDeleteComment(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.id, 10); if (!id) return json({ ok: false, error: "Bad request." }, 400);
  const row = (await env.DB.prepare("SELECT member_id FROM post_comments WHERE id=?").bind(id).all()).results[0];
  if (!row) return json({ ok: true });
  if (row.member_id !== me.id && !isStaff(me.effective_role)) return json({ ok: false, error: "forbidden" }, 403);
  await env.DB.prepare("UPDATE post_comments SET removed=1 WHERE id=?").bind(id).run();
  return json({ ok: true });
}

async function appReportPost(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const pid = parseInt(body.post_id, 10); if (!pid) return json({ ok: false, error: "Bad request." }, 400);
  const reason = String(body.reason || "").slice(0, 300);
  const ex = (await env.DB.prepare("SELECT id FROM post_reports WHERE post_id=? AND member_id=?").bind(pid, me.id).all()).results[0];
  if (!ex) await env.DB.prepare("INSERT INTO post_reports (post_id, member_id, reason, created_at) VALUES (?,?,?,?)").bind(pid, me.id, reason, new Date().toISOString()).run();
  return json({ ok: true });
}

// Manage is a super-admin console for ADMIN accounts only: lists admins +
// super admins (not the full membership). Members are promoted from People.
async function appMembersAdmin(request, env) {
  const me = await currentMember(request, env);
  if (!me || me.effective_role !== "superadmin") return json({ ok: false, error: "forbidden" }, 403);
  const rows = (await env.DB.prepare("SELECT id, full_name, email, role, occupation, can_review, tag, avatar_url FROM members WHERE activated_at IS NOT NULL AND status='approved' ORDER BY full_name ASC").all()).results || [];
  const members = rows
    .map((r) => ({ id: r.id, full_name: r.full_name, email: r.email, role: effectiveRole(r, env), occupation: r.occupation, can_review: !!r.can_review, tag: r.tag || "", avatar_url: r.avatar_url || "" }))
    .filter((m) => m.role === "admin" || m.role === "superadmin")
    .sort((a, b) => (a.role === "superadmin" ? 0 : 1) - (b.role === "superadmin" ? 0 : 1) || a.full_name.localeCompare(b.full_name));
  return json({ ok: true, members, me_role: me.effective_role });
}

// Community chat (one shared room), stored in D1 and polled by clients.
function chatRowToMsg(r) {
  return { id: r.id, mid: r.member_id, name: r.name || "Member", photo: r.photo || "", role: r.role || "member", text: r.body || "", ts: r.created_at };
}

// GET messages. With ?after=<id> returns only newer rows (for polling);
// otherwise returns the most recent 60 in chronological order.
async function appChatMessages(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  const url = new URL(request.url);
  const after = parseInt(url.searchParams.get("after"), 10);
  let rows;
  if (after > 0) {
    rows = (await env.DB.prepare("SELECT * FROM chat_messages WHERE id > ? ORDER BY id ASC LIMIT 200").bind(after).all()).results || [];
  } else {
    rows = (await env.DB.prepare("SELECT * FROM chat_messages ORDER BY id DESC LIMIT 60").all()).results || [];
    rows = rows.reverse();
  }
  return json({ ok: true, messages: rows.map(chatRowToMsg) });
}

async function appChatSend(request, env) {
  const me = await currentMember(request, env);
  if (!me) return json({ ok: false, error: "unauthorized" }, 401);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const text = String(body && body.text || "").replace(/\s+$/, "").slice(0, 2000);
  if (!text.trim()) return json({ ok: false, error: "Empty message." }, 400);
  const now = new Date().toISOString();
  const res = await env.DB.prepare(
    "INSERT INTO chat_messages (created_at, member_id, name, photo, role, body) VALUES (?,?,?,?,?,?)"
  ).bind(now, me.id, me.full_name || "Member", me.avatar_url || "", me.effective_role || "member", text).run();
  const id = res.meta && res.meta.last_row_id;
  return json({ ok: true, message: { id, mid: me.id, name: me.full_name || "Member", photo: me.avatar_url || "", role: me.effective_role || "member", text, ts: now } });
}

// Grant/revoke "can review applicants" (super admin only).
async function appReviewAccess(request, env) {
  const me = await currentMember(request, env);
  if (!me || me.effective_role !== "superadmin") return json({ ok: false, error: "Only super admins can grant review access." }, 403);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.member_id, 10);
  if (!id) return json({ ok: false, error: "Bad request." }, 400);
  await env.DB.prepare("UPDATE members SET can_review=? WHERE id=?").bind(body.can_review ? 1 : 0, id).run();
  return json({ ok: true });
}

function canReview(me) { return me && (me.effective_role === "superadmin" || !!me.can_review); }

// Applicant review inside the app (reviewers = super admins + members granted can_review).
async function appApplicants(request, env) {
  const me = await currentMember(request, env);
  if (!canReview(me)) return json({ ok: false, error: "forbidden" }, 403);
  const url = new URL(request.url);
  const valid = ["pending", "approved", "rejected", "all"];
  const want = valid.includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "pending";
  const rows = want === "all"
    ? (await env.DB.prepare("SELECT * FROM members ORDER BY created_at DESC").all()).results
    : (await env.DB.prepare("SELECT * FROM members WHERE status = ? ORDER BY created_at DESC").bind(want).all()).results;
  const c = (await env.DB.prepare(
    "SELECT SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) AS approved, SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) AS rejected, COUNT(*) AS all_count FROM members"
  ).all()).results[0] || {};
  const members = (rows || []).map((r) => ({
    id: r.id, created_at: r.created_at, full_name: r.full_name, age_range: r.age_range, gender: r.gender,
    location: r.location, phone: r.phone, email: r.email, occupation: r.occupation,
    social_link: r.social_link, social_platform: r.social_platform || "",
    reason: r.reason, skills: r.skills, status: r.status, tier: r.tier, activation_token: r.activation_token,
    activated_at: r.activated_at, welcomed_at: r.welcomed_at,
  }));
  return json({ ok: true, members, counts: { pending: c.pending || 0, approved: c.approved || 0, rejected: c.rejected || 0, all: c.all_count || 0 } });
}

async function appApplicantUpdate(request, env) {
  const me = await currentMember(request, env);
  if (!canReview(me)) return json({ ok: false, error: "forbidden" }, 403);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.id, 10);
  const action = body.action;
  if (!id || !["approve", "reject", "reset"].includes(action)) return json({ ok: false, error: "Bad request." }, 400);
  if (action === "approve") {
    const row = (await env.DB.prepare("SELECT activated_at, activation_token FROM members WHERE id=?").bind(id).all()).results[0];
    const token = row && row.activated_at ? (row.activation_token || null) : crypto.randomUUID();
    await env.DB.prepare("UPDATE members SET status='approved', tier='General', reviewed_at=?, activation_token=? WHERE id=?").bind(new Date().toISOString(), token, id).run();
  } else {
    const status = action === "reject" ? "rejected" : "pending";
    const reviewedAt = action === "reset" ? null : new Date().toISOString();
    await env.DB.prepare("UPDATE members SET status=?, reviewed_at=? WHERE id=?").bind(status, reviewedAt, id).run();
  }
  return json({ ok: true });
}

async function appWelcomePreview(request, env) {
  const me = await currentMember(request, env);
  if (!canReview(me)) return json({ ok: false, error: "forbidden" }, 403);
  return doWelcomePreview(env, new URL(request.url).searchParams.get("id"));
}
async function appSendWelcome(request, env) {
  const me = await currentMember(request, env);
  if (!canReview(me)) return json({ ok: false, error: "forbidden" }, 403);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  return doWelcomeSend(env, body && body.id);
}

async function appSetRole(request, env) {
  const me = await currentMember(request, env);
  if (!me || me.effective_role !== "superadmin") return json({ ok: false, error: "Only super admins can change roles." }, 403);
  let body; try { body = await request.json(); } catch (_) { return json({ ok: false, error: "Bad request." }, 400); }
  const id = parseInt(body.member_id, 10);
  const role = body.role;
  if (!id || !["member", "admin"].includes(role)) return json({ ok: false, error: "Bad request." }, 400);
  const target = (await env.DB.prepare("SELECT email FROM members WHERE id=?").bind(id).all()).results[0];
  if (!target) return json({ ok: false, error: "Not found." }, 404);
  if (superEmails(env).includes(String(target.email).toLowerCase())) {
    return json({ ok: false, error: "Super admins are set by the founders and cannot be changed here." }, 403);
  }
  // Demoting an admin to member also drops any review access (reviewers are admins).
  if (role === "member") {
    await env.DB.prepare("UPDATE members SET role=?, can_review=0 WHERE id=?").bind(role, id).run();
  } else {
    await env.DB.prepare("UPDATE members SET role=? WHERE id=?").bind(role, id).run();
  }
  return json({ ok: true });
}

/* ---------- router ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    const method = request.method;

    // CMS
    if (p === "/auth") return authRedirect(env, url);
    if (p === "/callback") return authCallback(request, env, url);
    // Registration
    if (p === "/api/register" && method === "POST") return handleRegister(request, env);
    // Review console
    if (p === "/api/admin/login" && method === "POST") return adminLogin(request, env);
    if (p === "/api/admin/logout" && method === "POST") return adminLogout();
    if (p === "/api/admin/members" && method === "GET") return adminList(request, env);
    if (p === "/api/admin/update" && method === "POST") return adminUpdate(request, env);
    if (p === "/api/admin/welcome-preview" && method === "GET") return adminWelcomePreview(request, env);
    if (p === "/api/admin/send-welcome" && method === "POST") return adminSendWelcome(request, env);
    // Members platform API
    if (p === "/api/app/activate" && method === "GET") return appActivateInfo(request, env);
    if (p === "/api/app/activate" && method === "POST") return appActivate(request, env);
    if (p === "/api/app/login" && method === "POST") return appLogin(request, env);
    if (p === "/api/app/logout" && method === "POST") return appLogout();
    if (p === "/api/app/me" && method === "GET") return appMe(request, env);
    if (p === "/api/app/profile" && method === "POST") return appUpdateProfile(request, env);
    if (p === "/api/app/directory" && method === "GET") return appDirectory(request, env);
    if (p === "/api/app/announcements" && method === "GET") return appAnnouncements(request, env);
    if (p === "/api/app/announcements" && method === "POST") return appPostAnnouncement(request, env);
    if (p === "/api/app/upload" && method === "POST") return appUpload(request, env);
    if (p.startsWith("/api/app/media/") && method === "GET") return appMedia(request, env, p);
    // Member feed
    if (p === "/api/app/posts" && method === "GET") return appPosts(request, env);
    if (p === "/api/app/posts" && method === "POST") return appCreatePost(request, env);
    if (p === "/api/app/post-delete" && method === "POST") return appDeletePost(request, env);
    if (p === "/api/app/post-react" && method === "POST") return appPostReact(request, env);
    if (p === "/api/app/post-comments" && method === "GET") return appPostComments(request, env);
    if (p === "/api/app/post-comment" && method === "POST") return appAddComment(request, env);
    if (p === "/api/app/post-comment-delete" && method === "POST") return appDeleteComment(request, env);
    if (p === "/api/app/post-report" && method === "POST") return appReportPost(request, env);
    if (p === "/api/app/react" && method === "POST") return appReact(request, env);
    if (p === "/api/app/members-admin" && method === "GET") return appMembersAdmin(request, env);
    if (p === "/api/app/role" && method === "POST") return appSetRole(request, env);
    if (p === "/api/app/review-access" && method === "POST") return appReviewAccess(request, env);
    if (p === "/api/app/chat/messages" && method === "GET") return appChatMessages(request, env);
    if (p === "/api/app/chat/send" && method === "POST") return appChatSend(request, env);
    if (p === "/api/app/applicants" && method === "GET") return appApplicants(request, env);
    if (p === "/api/app/applicants/update" && method === "POST") return appApplicantUpdate(request, env);
    if (p === "/api/app/welcome-preview" && method === "GET") return appWelcomePreview(request, env);
    if (p === "/api/app/send-welcome" && method === "POST") return appSendWelcome(request, env);

    // app.genforward.net serves the members app from /app/*.
    // Redirect non-API, non-/app paths to the /app-prefixed path, then serve
    // straight from assets (passing the original request so it resolves against
    // Cloudflare's trailing-slash handling instead of double-prefixing).
    if (url.hostname.startsWith("app.") && !p.startsWith("/api/")) {
      if (p === "/app" || p.startsWith("/app/")) return env.ASSETS.fetch(request);
      // Root-level static files (logo, favicon, css, js) resolve straight from assets
      // so references like /genf-logo.webp work on the app subdomain too.
      if (/\.[a-zA-Z0-9]+$/.test(p)) return env.ASSETS.fetch(request);
      const to = new URL(url);
      to.pathname = p === "/" ? "/app/" : "/app" + p;
      return Response.redirect(to.toString(), 302);
    }

    return env.ASSETS.fetch(request);
  },
};

// ---- Community chat room (Durable Object, SQLite-backed, hibernatable WS) ----
export class ChatRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/ws")) {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0], server = pair[1];
      server.serializeAttachment({
        mid: request.headers.get("x-m-id") || "",
        name: request.headers.get("x-m-name") || "Member",
        photo: request.headers.get("x-m-photo") || "",
        role: request.headers.get("x-m-role") || "member",
      });
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname.endsWith("/history")) {
      const messages = (await this.state.storage.get("messages")) || [];
      return new Response(JSON.stringify({ ok: true, messages }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws, raw) {
    let data;
    try { data = JSON.parse(raw); } catch (_) { return; }
    const text = String(data && data.text || "").replace(/\s+$/, "").slice(0, 2000);
    if (!text.trim()) return;
    const att = ws.deserializeAttachment() || {};
    const msg = {
      id: crypto.randomUUID(),
      mid: att.mid || "",
      name: att.name || "Member",
      photo: att.photo || "",
      role: att.role || "member",
      text,
      ts: new Date().toISOString(),
    };
    let messages = (await this.state.storage.get("messages")) || [];
    messages.push(msg);
    if (messages.length > 200) messages = messages.slice(-200);
    await this.state.storage.put("messages", messages);
    const out = JSON.stringify({ type: "msg", msg });
    for (const sock of this.state.getWebSockets()) {
      try { sock.send(out); } catch (_) { /* ignore dead socket */ }
    }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch (_) { /* already closed */ }
  }

  async webSocketError() { /* no-op */ }
}
