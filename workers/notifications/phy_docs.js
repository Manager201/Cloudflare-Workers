// ============================================================
// Physics documents -> Telegram (thread 289)
//
// Reads what MacroDroid pushed to /push for three extra sources:
//   M  = MahaManthan Assignment    (notes / PDFs only)
//   SA = Sangharsh Assignment      (notes / PDFs only)
//   SD = Sangharsh Assignment Discussion (video solution + solution PDF)
//
// For every PDF or lecture it hasn't seen before, it sends one
// Telegram message. What was already sent is remembered in KV
// under "phy:seen:<source>".
//
// First run (nothing remembered yet):
//   SA -> sends the latest FIRST_RUN_LATEST PDFs, then remembers all
//   M, SD -> remembers everything silently, sends nothing
// ============================================================
import { sleep, MAX_SEEN_IDS, esc, formatIST, tg } from "./utils.js";

const PHY_THREAD_ID = 289;
const FIRST_RUN_LATEST = 2;      // old Sangharsh PDFs to send on the very first run
const MAX_MESSAGES_PER_RUN = 10; // safety limit per run; anything left goes out on the next run
const SEND_GAP_MS = 300;         // small pause between Telegram messages

const SOURCES = [
  { key: "M",  kind: "notes",     firstRun: 0 },
  { key: "SA", kind: "notes",     firstRun: FIRST_RUN_LATEST },
  { key: "SD", kind: "solutions", firstRun: 0 },
];

// ---------- Small helpers ----------
const toTime = (s) => {
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t;
};

// "Thermal Properties of matter : Sangharsh Assignment 03 || Physics by MR Sir"
//  -> "Thermal Properties of matter : Sangharsh Assignment 03"
function cleanTopic(raw) {
  return String(raw || "").split("||")[0].replace(/\s+/g, " ").trim();
}

function fileNameFor(topic, fallback) {
  const base =
    String(topic || "").replace(/\s*:\s*/g, " - ").replace(/[\\/?%*:|"<>]/g, "").trim() ||
    String(fallback || "").replace(/\.pdf$/i, "").trim() ||
    "document";
  return base + ".pdf";
}

// Direct PW watch link. Everything comes from the API response.
// doubtTime / learn2Earn / isPPJEnabled are kept exactly like the real link.
function watchLink(d, id) {
  const batch = d.batchId;
  const subject = d.batchSubjectId;
  const q = new URLSearchParams({
    batchSlug: batch,
    batchSubjectId: subject,
    subjectSlug: subject,
    topicSlug: "all",
    scheduleId: id,
    type: d.urlType || "penpencilvdo",
    isPPJEnabled: "true",
    doubtTime: "562",
    entryPoint: `BATCH_LECTURE_VIDEOS_${id}`,
    learn2Earn: "true",
    parentId: batch,
    vType: "BATCHES",
    childId: id,
  });
  return `https://www.pw.live/watch/?${q.toString()}`;
}

// ---------- Reading the API responses ----------

// All PDFs inside one schedule entry (data.homeworkIds[].attachmentIds[])
function pdfsOf(d) {
  const out = [];
  for (const hw of d.homeworkIds || []) {
    if (!hw || typeof hw !== "object") continue;
    if (hw.status && hw.status !== "Active") continue;
    for (const att of hw.attachmentIds || []) {
      if (!att || !att.key) continue;
      const topic = cleanTopic(hw.topic) || cleanTopic(att.name);
      out.push({
        id: String(att._id || hw._id),
        topic,
        url:
          String(att.baseUrl || "https://static.pw.live/").replace(/\/+$/, "") +
          "/" +
          String(att.key).replace(/^\/+/, ""),
        fileName: fileNameFor(topic, att.name),
        time: toTime(att.createdAt),
      });
    }
  }
  return out;
}

// Notes sources (M, SA): every PDF, oldest first
function collectPdfs(json) {
  const all = [];
  for (const item of json.data || []) {
    if (item && item.data) all.push(...pdfsOf(item.data));
  }
  const seen = new Set();
  return all
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .sort((a, b) => a.time - b.time);
}

// Solutions source (SD): every lecture that has a video, oldest first
function collectLectures(json) {
  const out = [];
  for (const item of json.data || []) {
    const d = item && item.data;
    if (!d || item.type !== "LECTURE") continue;
    const hasVideo = (d.videoDetails && d.videoDetails.videoUrl) || d.url;
    if (!hasVideo) continue; // video not ready yet, will be picked up on a later run
    const id = String(item._id || d._id);
    out.push({
      id,
      topic: cleanTopic(d.topic),
      duration: d.videoDetails && d.videoDetails.duration,
      link: watchLink(d, id),
      pdfs: pdfsOf(d),
      time: toTime(d.date),
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

// ---------- Sending (links only, one quick call per message) ----------
// Telegram builds the preview / download card from the PDF link itself,
// so nothing is downloaded or uploaded by the Worker.
const preview = (url) => ({ url, prefer_small_media: true });

async function sendNote(env, pdf) {
  const text =
    `📄 <b>New assignment</b>\n${esc(pdf.topic)}` +
    (pdf.time ? `\n🕒 ${esc(formatIST(new Date(pdf.time).toISOString()))}` : "") +
    `\n\n<a href="${esc(pdf.url)}">📎 Open PDF</a>`;
  return tg(env, "sendMessage", {
    message_thread_id: PHY_THREAD_ID,
    text,
    parse_mode: "HTML",
    link_preview_options: preview(pdf.url),
  });
}

async function sendSolution(env, lec) {
  let text =
    `🎥 <b>Solution video</b>\n${esc(lec.topic)}` +
    (lec.duration ? `\n⏱ ${esc(lec.duration)}` : "") +
    `\n\n<a href="${esc(lec.link)}">▶️ Watch on PW</a>`;
  for (const p of lec.pdfs) {
    text += `\n<a href="${esc(p.url)}">📎 Solution notes${lec.pdfs.length > 1 ? ": " + esc(p.topic) : ""}</a>`;
  }
  return tg(env, "sendMessage", {
    message_thread_id: PHY_THREAD_ID,
    text,
    parse_mode: "HTML",
    link_preview_options: lec.pdfs.length ? preview(lec.pdfs[0].url) : { is_disabled: true },
  });
}

// ---------- One source ----------
async function processSource(env, src, budget) {
  const rec = await env.STATE.get(`push:${src.key}`, "json");
  if (!rec || !rec.ok || !rec.data || !Array.isArray(rec.data.data)) return; // phone hasn't sent good data

  const items = src.kind === "solutions" ? collectLectures(rec.data) : collectPdfs(rec.data);
  const stateKey = `phy:seen:${src.key}`;
  const state = await env.STATE.get(stateKey, "json");
  const firstRun = !state;

  if (firstRun && items.length === 0) return; // odd empty answer, don't "learn" an empty list

  let seen;
  let queue;
  if (firstRun) {
    queue = src.firstRun > 0 ? items.slice(-src.firstRun) : []; // items are oldest first
    const queued = new Set(queue.map((i) => i.id));
    seen = items.filter((i) => !queued.has(i.id)).map((i) => i.id);
  } else {
    seen = Array.isArray(state.seen) ? state.seen : [];
    const known = new Set(seen);
    queue = items.filter((i) => !known.has(i.id));
  }

  const save = () => env.STATE.put(stateKey, JSON.stringify({ seen: seen.slice(-MAX_SEEN_IDS) }));

  // First run: remember the old ones right away. Anything still waiting to be sent is
  // simply "not seen yet", so a cancelled run can never cause duplicates or lose items.
  if (firstRun) await save();

  for (const it of queue) {
    if (budget.left <= 0) break;
    const ok = src.kind === "solutions" ? await sendSolution(env, it) : await sendNote(env, it);
    budget.left--;
    if (ok) {
      seen.push(it.id);
      await save(); // save after EVERY message
    }
    await sleep(SEND_GAP_MS);
  }
}

// ---------- Task entry (same shape as runNotifications / runSchedule) ----------
export async function runPhyDocs(env, auth) {
  const budget = { left: MAX_MESSAGES_PER_RUN };
  for (const src of SOURCES) {
    if (budget.left <= 0) break;
    try {
      await processSource(env, src, budget);
    } catch (e) {
      console.log(`phy_docs ${src.key} error:`, String(e));
    }
  }
}
