// ============================================================
// Generic documents -> Telegram
//
// Reads what MacroDroid pushed to /push with  X-Source: D.
// Every document section (test planner, syllabus planner, a new assignment
// section ...) is just another push with its own settings in the headers:
//
//   X-Name       section name (also its memory key, don't rename later)
//   X-Thread     Telegram thread number to post to (optional, default below)
//   X-First-Run  how many files to send the very first time:
//                  all = every file, 3 = latest 3, 0 = remember silently
//
// For every PDF it decides:
//   - never seen before                    -> "New document"
//   - same item but the file link (key)
//     changed (PW uploaded a new file)     -> "Document updated"
//   - same item, same key                  -> nothing
//
// What was already sent is remembered in KV under "doc:seen:<section>".
// Links only: Telegram builds the file card, nothing is uploaded.
// ============================================================
import { sleep, MAX_SEEN_IDS, esc, formatIST, tg } from "./utils.js";

const DEFAULT_THREAD_ID = 289;   // used when a section sends no X-Thread
const MAX_MESSAGES_PER_RUN = 10; // safety limit per run; anything left goes out on the next run
const SEND_GAP_MS = 300;         // small pause between Telegram messages

// ---------- Small helpers ----------
const toTime = (s) => {
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t;
};

// "Test Planner || Yakeen NEET 2.0 2027" -> "Test Planner"
function cleanTopic(raw) {
  return String(raw || "").split("||")[0].replace(/\s+/g, " ").trim();
}

// ---------- Reading the API response ----------
// All PDFs inside one entry (data.homeworkIds[].attachmentIds[]).
// id          = the homework item + position (stays the same when PW swaps the file)
// fingerprint = the attachment key (changes when PW uploads a new file)
function pdfsOf(d) {
  const out = [];
  for (const hw of d.homeworkIds || []) {
    if (!hw || typeof hw !== "object") continue;
    if (hw.status && hw.status !== "Active") continue;
    (hw.attachmentIds || []).forEach((att, i) => {
      if (!att || !att.key) return;
      out.push({
        id: `${hw._id || att._id}:${i}`,
        fingerprint: String(att.key),
        topic: cleanTopic(hw.topic) || cleanTopic(att.name) || "Document",
        url:
          String(att.baseUrl || "https://static.pw.live/").replace(/\/+$/, "") +
          "/" +
          String(att.key).replace(/^\/+/, ""),
        time: toTime(att.createdAt),
      });
    });
  }
  return out;
}

// Every PDF in the response, oldest first
function collect(json) {
  const all = [];
  for (const item of json.data || []) {
    if (item && item.data) all.push(...pdfsOf(item.data));
  }
  const seen = new Set();
  return all
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .sort((a, b) => a.time - b.time);
}

// ---------- Sending (link only, one quick call per message) ----------
async function sendDoc(env, name, thread, it) {
  const head = it.updated ? "🔄 <b>Document updated</b>" : "📄 <b>New document</b>";
  const text =
    `${head} · ${esc(name)}\n${esc(it.topic)}` +
    (it.time ? `\n🕒 ${esc(formatIST(new Date(it.time).toISOString()))}` : "") +
    `\n\n<a href="${esc(it.url)}">📎 Open PDF</a>`;
  return tg(env, "sendMessage", {
    message_thread_id: thread,
    text,
    parse_mode: "HTML",
    link_preview_options: { url: it.url, prefer_small_media: true },
  });
}

// ---------- One section ----------
async function processSection(env, slug, rec, budget) {
  if (!rec || !rec.ok || !rec.data || !Array.isArray(rec.data.data)) return; // phone hasn't sent good data

  const name = rec.name || slug;
  const thread = Number.isInteger(rec.thread) && rec.thread > 0 ? rec.thread : DEFAULT_THREAD_ID;
  const items = collect(rec.data);
  const stateKey = `doc:seen:${slug}`;
  const state = await env.STATE.get(stateKey, "json");
  const firstRun = !state;

  if (firstRun && items.length === 0) return; // odd empty answer, don't "learn" an empty list

  let known; // id -> fingerprint of what was already handled
  let queue;
  if (firstRun) {
    const f = String(rec.first ?? "0").trim().toLowerCase();
    const n = f === "all" ? items.length : Math.max(0, parseInt(f, 10) || 0);
    queue = n > 0 ? items.slice(-n) : []; // items are oldest first
    const queued = new Set(queue.map((i) => i.id));
    known = {};
    for (const it of items) if (!queued.has(it.id)) known[it.id] = it.fingerprint;
  } else {
    known = state.known && typeof state.known === "object" ? state.known : {};
    queue = items
      .filter((it) => known[it.id] !== it.fingerprint)
      .map((it) => ({ ...it, updated: it.id in known }));
  }

  const save = async () => {
    const keys = Object.keys(known);
    if (keys.length > MAX_SEEN_IDS) {
      for (const k of keys.slice(0, keys.length - MAX_SEEN_IDS)) delete known[k];
    }
    await env.STATE.put(stateKey, JSON.stringify({ known }));
  };

  // First run: remember the old ones right away. Anything still waiting to be sent is
  // simply "not known yet", so a cancelled run can never cause duplicates or lose items.
  if (firstRun) await save();

  for (const it of queue) {
    if (budget.left <= 0) break;
    const ok = await sendDoc(env, name, thread, it);
    budget.left--;
    if (ok) {
      known[it.id] = it.fingerprint;
      await save(); // save after EVERY message
    }
    await sleep(SEND_GAP_MS);
  }
}

// ---------- Task entry (same shape as runPhyDocs) ----------
export async function runDocs(env, auth) {
  const budget = { left: MAX_MESSAGES_PER_RUN };
  const prefix = "push:D:";
  const list = await env.STATE.list({ prefix });
  for (const k of list.keys) {
    if (budget.left <= 0) break;
    const slug = k.name.slice(prefix.length);
    try {
      const rec = await env.STATE.get(k.name, "json");
      await processSection(env, slug, rec, budget);
    } catch (e) {
      console.log(`docs ${slug} error:`, String(e));
    }
  }
}
