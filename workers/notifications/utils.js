export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const CHAT_ID = "-1004448714710";
export const THREAD_ID = 15;
export const docSlug = (name) =>
  String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export const SOURCES = [
  {
    key: "A", // used for the KV storage key, don't change after first run
    label: "Real Test Dropper",
    url: "https://api.penpencil.co/batch-service/v2/announcement/type/69d73eaeb16c9da439cf5f41/list",
    readUrl: "https://api.penpencil.co/v1/announcement/type/69d73eaeb16c9da439cf5f41/announcement/read/all",
  },
  {
    key: "B",
    label: "Yakeen 2.0 2027",
    url: "https://api.penpencil.co/v1/batches/698ec4d979fb4aa23c1fd2c3/announcement/v2?page=1&limit=20",
    readUrl: "https://api.penpencil.co/v1/batches/698ec4d979fb4aa23c1fd2c3/announcement/read/all", 
  },
];

export const BLOCKED_WORDS = [];
// Blocked words: the list sent from MacroDroid (KV), or the built-in list until the first one arrives
export async function getBlockedWords(env) {
  const rec = await env.STATE.get("blocked:list", "json");
  return rec && Array.isArray(rec.words) && rec.words.length ? rec.words : BLOCKED_WORDS;
}

async function handleBlockedWords(request, env) {
  const text = await request.text();
  const words = [...new Set(
    text.split(/[\n,]+/).map((w) => w.trim()).filter((w) => w && w.length <= 100)
  )].slice(0, 500);

  // empty/blank variable: keep the old list, never un-block everything by accident
  if (!words.length) return jsonReply({ ok: true, ignored: "empty list, kept the old one" });

  const prev = await env.STATE.get("blocked:list", "json");
  const same = prev && JSON.stringify(prev.words) === JSON.stringify(words);
  if (!same) {
    await env.STATE.put("blocked:list", JSON.stringify({ words, updatedAt: Date.now() }));
  }
  return jsonReply({ ok: true, count: words.length, changed: !same });
}

// ---------- Settings ----------
export const MAX_SEND_PER_SOURCE = 10; // safety limit per run (free-plan subrequest limit)
export const MAX_SEEN_IDS = 300; // how many announcement IDs to remember in KV
export const START_JITTER_MAX_MS = 0; // random wait (0-20s) before each run
export const MAX_ATTEMPTS = 3; // tries per source per run (with random waits between)
export const FAIL_RUNS_BEFORE_ALERT = 3; // failed runs in a row before warning you (~30 min)
export const EXPIRY_WARN_HOURS = 24; // warn this many hours before the token expires
 
export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
 
export const rand = (min, max) => Math.floor(min + Math.random() * (max - min));
 
export const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
 
export function formatIST(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "Unknown time";
  return (
    d.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }) + " IST"
  );
}

export const jsonReply = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
 
export function safeEqual(a, b) {
  a = String(a ?? "");
  b = String(b ?? "");
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function tg(env, method, payload) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        message_thread_id: THREAD_ID,
        ...payload,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) console.log(`Telegram ${method} failed:`, JSON.stringify(data));
    return data.ok === true;
  } catch (e) {
    console.log(`Telegram ${method} error:`, String(e));
    return false;
  }
}

 
// Reads the expiry time (ms) from a JWT token. Returns null if it can't.
export function tokenExpiryMs(raw) {
  try {
    const token = String(raw || "").replace(/^Bearer\s+/i, "").trim();
    const part = token.split(".")[1];
    if (!part) return null;
    let b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    const exp = Number(payload.exp);
    if (!exp || isNaN(exp)) return null;
    return exp > 1e12 ? exp : exp * 1000; // seconds -> ms
  } catch {
    return null;
  }
}

// Which token to use: the one synced from the browser (KV) or PW_TOKEN.
// The one that expires later wins; if unknown, the synced one is preferred.
export async function getActiveAuth(env) {
  const kv = await env.STATE.get("webtoken", "json");
  const envHeader = env.PW_TOKEN || "";
  const envExp = envHeader ? tokenExpiryMs(envHeader) : null;
  const kvExp = kv && kv.token ? kv.expiresAt || tokenExpiryMs(kv.token) : null;
 
  let useKv = !!(kv && kv.token);
  if (useKv && envHeader && envExp && (!kvExp || envExp > kvExp)) useKv = false;
 
  if (useKv) return { header: kv.token, exp: kvExp, source: "browser" };
  return { header: envHeader, exp: envExp, source: "variable" };
}
 
function normalizeToken(raw) {
  let t = String(raw ?? "").trim();
  if (t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  t = t.replace(/^Bearer\s+/i, "").trim();
  return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(t) && t.length < 4000 ? t : null;
}

export async function checkTokenExpiry(env, auth) {
  const exp = auth && auth.exp;
  if (!exp) return; // token has no readable expiry, nothing to warn about
 
  const left = exp - Date.now();
  const note = (await env.STATE.get("expwarn", "json")) || {};
  const sameToken = note.exp === exp;
  let changed = !sameToken;
  const next = sameToken ? note : { exp, soon: false, expired: false };
 
  if (left <= 0) {
    if (!next.expired) {
      await tg(env, "sendMessage", {
        text: `⚠️ <b>PW token has expired</b> (${esc(formatIST(new Date(exp).toISOString()))}). Open the PW website once (the userscript will send the new token), or paste it into <code>PW_TOKEN</code>.`,
        parse_mode: "HTML",
      });
      next.expired = true;
      changed = true;
    }
  } else if (left <= EXPIRY_WARN_HOURS * 3600 * 1000 && !next.soon) {
    const hrs = Math.max(1, Math.round(left / 3600000));
    await tg(env, "sendMessage", {
      text: `⏳ <b>PW token expires in about ${hrs} hour${hrs === 1 ? "" : "s"}</b> (${esc(formatIST(new Date(exp).toISOString()))}). Open the PW website before then so the userscript can send the new token (or paste one into <code>PW_TOKEN</code>).`,
      parse_mode: "HTML",
    });
    next.soon = true;
    changed = true;
  }
 
  if (changed) await env.STATE.put("expwarn", JSON.stringify(next));
}

export async function handleTokenUpdate(request, env) {
  if (!env.TOKEN_KEY) return new Response("Not found", { status: 404 });
  if (!safeEqual(request.headers.get("X-Key"), env.TOKEN_KEY)) {
    return jsonReply({ ok: false, error: "forbidden" }, 403);
  }
 
  const body = await request.json().catch(() => null);
  const token = normalizeToken(body && body.token);
  if (!token) return jsonReply({ ok: false, error: "token format not valid" }, 400);
 
  // Expiry: from the token itself, otherwise from what the script sent
  let exp = tokenExpiryMs(token);
  if (!exp && body && Number(body.expiresAt) > 1e12) exp = Number(body.expiresAt);
  if (exp && exp <= Date.now()) return jsonReply({ ok: false, error: "token already expired" }, 400);
 
  const header = "Bearer " + token;
  const prev = await env.STATE.get("webtoken", "json");
  if (prev && prev.token === header) return jsonReply({ ok: true, unchanged: true });
 
  // Test it once on the real API so a wrong/garbage token can't replace a good one
  let verified = false;
  try {
    const res = await fetch(SOURCES[0].url, {
      headers: {
        Authorization: header,
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        Origin: "https://www.pw.live",
        Referer: "https://www.pw.live/",
      },
    });
    if (res.status === 401) return jsonReply({ ok: false, error: "API says token is invalid (401)" }, 401);
    verified = res.ok;
  } catch (e) {
    console.log("token verify error:", String(e));
  }
 
  await env.STATE.put(
    "webtoken",
    JSON.stringify({ token: header, expiresAt: exp, updatedAt: Date.now() })
  );
 
  await tg(env, "sendMessage", {
    text:
      `🔑 <b>PW token updated</b> from the browser` +
      (exp ? `\nValid until ${esc(formatIST(new Date(exp).toISOString()))}` : "") +
      (verified ? "" : `\n(could not test it right now, will be used anyway)`),
    parse_mode: "HTML",
  });
  console.log("webtoken updated, verified:", verified);
  return jsonReply({ ok: true, verified, expiresAt: exp });
}
// ---------- Phone push (MacroDroid) ----------
export const PUSH_STALE_MIN = 30; // older than this = "phone not reporting"

export async function handlePush(request, env) {
  if (!env.PUSH_KEY) return new Response("Not found", { status: 404 });
  if (!safeEqual(request.headers.get("X-Key"), env.PUSH_KEY)) {
    return jsonReply({ ok: false, error: "forbidden" }, 403);
  }
  const source = request.headers.get("X-Source");
  if (source === "W") return handleBlockedWords(request, env);

  let storeKey = `push:${source}`;
  let meta = {};
  if (source === "D") {
    const name = (request.headers.get("X-Name") || "").trim().slice(0, 60);
    const slug = docSlug(name);
    if (!slug) return jsonReply({ ok: false, error: "X-Name missing or has no letters/numbers" }, 400);
    storeKey = `push:D:${slug}`;
    meta = {
      name,
      thread: Number(request.headers.get("X-Thread")) || null,
      first: (request.headers.get("X-First-Run") || "0").trim().toLowerCase(),
    };
  } else if (!["A", "B", "S", "M", "SA", "SD"].includes(source)) {
    return jsonReply({ ok: false, error: "bad source" }, 400);
  }

  const text = await request.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  const status = Number(request.headers.get("X-Status")) || (data !== null ? 200 : 0);
  const ok = status >= 200 && status < 300 && data !== null;

  await env.STATE.put(
    storeKey,
    JSON.stringify({ at: Date.now(), status, ok, data: ok ? data : null, ...meta })
  );
  console.log(`push ${source}: HTTP ${status}, ${text.length} chars, valid JSON: ${data !== null}`);
  return jsonReply({ ok: true, chars: text.length, valid: data !== null });
}
// Alerts once if the phone stops sending, and once when it comes back
export async function checkPhone(env) {
  const recs = await Promise.all(["A", "B", "S"].map((k) => env.STATE.get(`push:${k}`, "json")));
  const last = Math.max(0, ...recs.map((r) => (r && r.at) || 0));
  if (!last) return; // nothing received yet

  const late = Date.now() - last > PUSH_STALE_MIN * 60000;
  const st = (await env.STATE.get("push:watch", "json")) || { alerted: false };

  if (late && !st.alerted) {
    await tg(env, "sendMessage", {
      text: `📵 <b>Phone is not reporting</b>\nLast data: ${esc(formatIST(new Date(last).toISOString()))}. Check that MacroDroid is running and the phone is online.`,
      parse_mode: "HTML",
    });
    await env.STATE.put("push:watch", JSON.stringify({ alerted: true }));
  } else if (!late && st.alerted) {
    await tg(env, "sendMessage", { text: "✅ <b>Phone is reporting again.</b>", parse_mode: "HTML" });
    await env.STATE.put("push:watch", JSON.stringify({ alerted: false }));
  }
}
