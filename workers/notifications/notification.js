//Imports
import { tg, esc, formatIST, sleep, rand, BROWSER_UA, SOURCES, getBlockedWords, PUSH_STALE_MIN,
         MAX_SEND_PER_SOURCE, MAX_SEEN_IDS, MAX_ATTEMPTS, FAIL_RUNS_BEFORE_ALERT } from "./utils.js";

function isBlocked(item, words) {
  const text = `${item.heading || ""} ${item.announcement || ""}`.toLowerCase();
  return words.some((w) => {
    const word = String(w).trim().toLowerCase();
    return word && text.includes(word);
  });
}
 
function buildImageUrl(att) {
  if (!att || !att.baseUrl || !att.key) return null;
  return att.baseUrl.replace(/\/+$/, "") + "/" + att.key.replace(/^\/+/, "");
}
 
// The API wrapper format isn't known for sure, so find the array of
// announcements automatically (works for [..], {data:[..]}, {data:{data:[..]}} etc.)
function findItems(node, depth = 0) {
  if (node == null || depth > 4) return null;
  if (Array.isArray(node)) {
    if (node.length === 0) return node;
    if (node[0] && typeof node[0] === "object" && node[0]._id) return node;
    return null;
  }
  if (typeof node === "object") {
    for (const v of Object.values(node)) {
      const found = findItems(v, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function markAllRead(env, src, auth) {
  if (!src.readUrl) return;
  try {
    await sleep(rand(2000, 5000)); // small human-like pause
    const res = await fetch(src.readUrl, {
      method: "POST",
      headers: {
        Authorization: auth.header,
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/json",
        Origin: "https://www.pw.live",
        Referer: "https://www.pw.live/",
      },
      body: "{}",
    });
    const txt = await res.text().catch(() => "");
    console.log(`${src.label}: mark-as-read -> HTTP ${res.status} ${txt.slice(0, 80)}`);
  } catch (e) {
    console.log(`${src.label}: mark-as-read error: ${String(e)}`);
  }
}

async function sendAnnouncement(env, src, item) {
  const heading = item.heading || "Announcement";
  const body = item.announcement || "";
  const when = formatIST(item.scheduleTime);
  const imageUrl = buildImageUrl(item.attachment);
 
  const build = (maxBody) => {
    const b = body.length > maxBody ? body.slice(0, maxBody - 1) + "…" : body;
    return (
      `🔔 <b>${esc(src.label)}</b>\n\n` +
      `<b>${esc(heading)}</b>\n` +
      `${esc(b)}\n\n` +
      `🕒 ${esc(when)}`
    );
  };
 
  // 1) Try photo with caption (caption limit is 1024 chars)
  if (imageUrl) {
    const ok = await tg(env, "sendPhoto", {
      photo: imageUrl,
      caption: build(700),
      parse_mode: "HTML",
    });
    if (ok) return true;
  }
 
  // 2) Fallback: normal message, with the image link so Telegram shows a preview
  const text = build(3000) + (imageUrl ? `\n\n${esc(imageUrl)}` : "");
  return tg(env, "sendMessage", {
    text,
    parse_mode: "HTML",
    link_preview_options: imageUrl
      ? { is_disabled: false, url: imageUrl, show_above_text: true }
      : { is_disabled: true },
  });
}
 
// ============================================================
// Fetching the API (browser-like request, with polite retries)
// ============================================================
async function fetchAnnouncements(env, src, auth) {
  const rec = await env.STATE.get(`push:${src.key}`, "json");
  if (!rec) return { status: -1, items: null };                                          // nothing pushed yet
  if (Date.now() - rec.at > PUSH_STALE_MIN * 60000) return { status: -1, items: null };  // phone silent
  if (!rec.ok) return { status: rec.status, items: null };                               // PW said 401/403/...
  const items = findItems(rec.data);
  if (!items) console.log(`${src.label}: unexpected reply shape`);
  return { status: rec.status, items };
}
 
// ============================================================
// Main logic for one source
// ============================================================
async function processSource(env, src, auth) {
  const stateKey = `state:${src.key}`;
  const failKey = `fail:${src.key}`;
  const state = await env.STATE.get(stateKey, "json"); // null on first run
 
  const { status, items } = await fetchAnnouncements(env, src, auth);
 
  // ---------- Failed: only warn after several runs in a row ----------
  if (!items) {
    if (status === -1) return;
    const f = (await env.STATE.get(failKey, "json")) || { n: 0, alerted: false };
    if (f.alerted) return; // already warned, stay quiet until it recovers
    f.n += 1;
    console.log(`${src.label}: failed run ${f.n}/${FAIL_RUNS_BEFORE_ALERT}`);
 
    if (f.n >= FAIL_RUNS_BEFORE_ALERT) {
      const why =
        status === 401
          ? "the API says the token is not valid (HTTP 401). It has probably expired: open the PW website so the userscript sends the new token, or paste one into <code>PW_TOKEN</code>."
          : status === 403
          ? "the API keeps answering HTTP 403 even after retries. It may be a temporary block, or the token may be invalid. If it doesn't fix itself soon, open the PW website (token sync) or paste a fresh <code>PW_TOKEN</code>."
          : `the API keeps failing (last result: ${status ? "HTTP " + status : "no reply"}).`;
      await tg(env, "sendMessage", {
        text: `⚠️ <b>${esc(src.label)}</b>: ${f.n} runs in a row failed. ${why}`,
        parse_mode: "HTML",
      });
      f.alerted = true;
    }
    await env.STATE.put(failKey, JSON.stringify(f));
    return;
  }
 
  // ---------- Worked: clear any earlier failure ----------
  const prevFail = await env.STATE.get(failKey, "json");
  if (prevFail) {
    if (prevFail.alerted) {
      await tg(env, "sendMessage", {
        text: `✅ <b>${esc(src.label)}</b> is working again.`,
        parse_mode: "HTML",
      });
    }
    await env.STATE.delete(failKey);
  }
 
  // ---------- First run: remember what exists, don't send old stuff ----------
  if (!state) {
    const ids = items.map((i) => i._id).filter(Boolean);
    const times = items.map((i) => new Date(i.scheduleTime).getTime()).filter((t) => !isNaN(t));
    await env.STATE.put(
      stateKey,
      JSON.stringify({
        seen: ids.slice(0, MAX_SEEN_IDS),
        lastTime: times.length ? Math.max(...times) : null,
      })
    );
    await tg(env, "sendMessage", {
      text: `✅ <b>${esc(src.label)}</b> is now being watched. ${ids.length} existing announcements were skipped.`,
      parse_mode: "HTML",
    });
    return;
  }
 
  // ---------- Normal run: find new ones ----------
  const seen = new Set(state.seen || []);
  let lastTime = state.lastTime || 0;
  let changed = false;
 
  const fresh = items
    .filter((i) => i._id && !seen.has(i._id))
    .sort((a, b) => new Date(a.scheduleTime) - new Date(b.scheduleTime)) // oldest first
    .slice(0, MAX_SEND_PER_SOURCE);

  const words = await getBlockedWords(env);
  for (const item of fresh) {
    if (isBlocked(item, words)) {
      // Contains a blocked word: don't send, just remember it as seen
      seen.add(item._id);
      const bt = new Date(item.scheduleTime).getTime();
      if (!isNaN(bt) && bt > lastTime) lastTime = bt;
      changed = true;
      console.log(`${src.label}: skipped (blocked word) -> ${item.heading}`);
      continue;
    }
 
    const ok = await sendAnnouncement(env, src, item);
    if (!ok) break; // retry this one on the next run, nothing is lost
 
    seen.add(item._id);
    const t = new Date(item.scheduleTime).getTime();
    if (!isNaN(t) && t > lastTime) lastTime = t;
    changed = true;
    await sleep(1200); // stay under Telegram's group rate limit
  }
 
  if (changed) {
    await env.STATE.put(
      stateKey,
      JSON.stringify({
        seen: [...seen].slice(-MAX_SEEN_IDS),
        lastTime,
      })
    );
    // await markAllRead(env, src, auth);
  }
}
export async function runNotifications(env, auth) {
  for (let i = 0; i < SOURCES.length; i++) {
    try { await processSource(env, SOURCES[i], auth); }
    catch (e) { console.log(`${SOURCES[i].label} error:`, String(e)); }
    if (i < SOURCES.length - 1) await sleep(rand(2000, 5000));
  }
}
