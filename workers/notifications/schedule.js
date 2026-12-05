// ============================================================
// Daily class schedule -> Telegram (one message, edited in place)
// ============================================================
import { CHAT_ID, getBlockedWords, BROWSER_UA, esc, PUSH_STALE_MIN } from "./utils.js";

// ---------- Settings (edit here) ----------
const SCHEDULE_THREAD_ID = 97;
const BATCH_ID = "698ec4d979fb4aa23c1fd2c3";
const SCHEDULE_API = `https://api.penpencil.co/v2/batches/${BATCH_ID}/weekly-schedules`;
const STATE_KEY = "sched:state"; // KV key, don't change after first run
const MAX_MSG_LEN = 3800;        // Telegram limit is 4096, keep a margin

// ---------- Icons (edit here) ----------
const ICON_ENDED = "🟢";
const ICON_LIVE = "🔴";
const ICON_UPCOMING = "🔵";
const ICON_RECORDED = "🎞";
const ICON_NOTES = "📄";
const ICON_DPP = "🎯";
const ICON_UNKNOWN = "📌";

// ============================================================
// Helpers
// ============================================================
// Today's date in IST as YYYY-MM-DD
function istDate() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

function istDateHeading(dateStr) {
  const d = new Date(dateStr + "T12:00:00+05:30");
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short",
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.weekday}, ${p.day} ${p.month}`;
}

function hhmm(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "??:??";
  return d
    .toLocaleTimeString("en-US", {
      timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true,
    })
    .replace(/\s/g, " "); // newer runtimes put a special narrow space before AM/PM
}

function timeLabel(d) {
  const a = hhmm(d.startTime);
  const b = d.endTime && d.endTime !== d.startTime ? hhmm(d.endTime) : null;
  return b ? `${a}–${b}` : a;
}

// "00:44:15" -> "44 min", "02:41:53" -> "2h 42m"
function durationLabel(str) {
  const m = String(str || "").match(/^(\d+):(\d+):(\d+)$/);
  if (!m) return null;
  const mins = Math.round(+m[1] * 60 + +m[2] + +m[3] / 60);
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins} min`;
}

// Each type keeps its data under a different key (videoDetails,
// notesDetails, dppQuizDetails ...). Find whichever one exists.
function detailsOf(item) {
  const k = Object.keys(item).find((x) => x.endsWith("Details"));
  return (k && item[k]) || item;
}

function fileUrl(att) {
  if (!att || !att.baseUrl || !att.key) return null;
  return encodeURI(att.baseUrl.replace(/\/+$/, "") + "/" + att.key.replace(/^\/+/, ""));
}

const attr = (s) => esc(s).replace(/"/g, "&quot;");

// Quiz link (same pattern for BATCH_QUIZ and DPP_QUIZ_MODE)
const BATCH_NAME = "Yakeen 2.0 2027";
function quizUrl(item, ex, mode) {
  const sid = item._id || detailsOf(item)._id;
  if (!ex.dppId || !sid) return null;
  return `https://www.pw.live/practice-v2/dpp/${ex.dppId}` +
    `?type=Start&source=${mode}&scheduleId=${sid}` +
    `&batchName=${encodeURIComponent(BATCH_NAME)}&batchId=${BATCH_ID}&attemptMode=${mode}`;
}

// Blocked words: checks topic, subject (has the teacher name), and notes titles
function isBlocked(item, words) {
  const d = detailsOf(item);
  const hw = (d.homeworkIds || []).map((h) => h.topic || "").join(" ");
  const text = `${d.topic || ""} ${d.subjectId?.name || ""} ${hw}`.toLowerCase();
  return words.some((w) => {
    const word = String(w).trim().toLowerCase();
    return word && text.includes(word);
  });
}
// ============================================================
// Building the message
// ============================================================
function pickIcon(item, d) {
  if (item.type === "NOTES") return ICON_NOTES;
  if (item.type === "DPP_QUIZ") return ICON_DPP;
  if (item.type !== "LECTURE" && item.type !== "BULK_SCHEDULE") return ICON_UNKNOWN;
  if (d.tag === "Ended") return ICON_ENDED;
  if (d.tag === "Live") return ICON_LIVE;
  return ICON_UPCOMING;
}
// Builds the pw.live watch link, or returns null if nothing is watchable yet
function watchUrl(item, d) {
  const id = item._id || d._id;
  let type = null;

  if (d.urlType === "awsVideo" || d.urlType === "penpencilvdo") {
    type = d.urlType;                       // live stream / uploaded recording
  } else if (d.videoDetails?.videoUrl) {
    type = "penpencilvdo";                  // recording is uploaded but urlType still says vimeo
  }

  // Live class that hasn't started: no link yet
  if (d.lectureType === "LIVE" && d.tag === "Upcoming") type = null;

  if (!type || !id || !d.batchSubjectId || !d.subjectId?._id) return null;

  const p = new URLSearchParams({
    batchSlug: BATCH_ID,
    batchSubjectId: d.batchSubjectId,
    subjectSlug: d.subjectId._id,
    topicSlug: "all",
    scheduleId: id,
    type,
    entryPoint: `SCHEDULED_CLASS_VIDEOS_${id}`,
    parentId: BATCH_ID,
    vType: "BATCHES",
    childId: id,
  });
  if (type === "awsVideo") p.set("learn2Earn", "true");

  return "https://www.pw.live/watch/?" + p.toString();
}
function buildBlock(item) {
  const d = detailsOf(item);
  const topic = String(d.topic || "").trim();
  const lines = [
        `${pickIcon(item, d)} ${esc(timeLabel(d))} · <b>${esc(d.subjectId?.name || "")}</b>`,
    esc(topic),
  ];

  // Lecture info line
  if (item.type === "LECTURE" || item.type === "BULK_SCHEDULE") {
    const url = watchUrl(item, d);
    const dur = durationLabel(d.videoDetails?.duration);
    if (url) {
      lines.push(`▶️ <a href="${attr(url)}">Watch</a>` + (dur ? ` · ${dur}` : ""));
    } else if (d.lectureType === "LIVE") {
      lines.push(`Live class · ${d.tag}`);
    } else {
      lines.push(`${ICON_RECORDED} Recorded` + (dur ? ` · ${dur}` : ""));
    }
  }
  // Quizzes / DPPs
  for (const ex of d.exerciseIds || []) {
    const qs = ex.totalQuestions ? ` · ${ex.totalQuestions} Qs` : "";
    const b = quizUrl(item, ex, "BATCH_QUIZ");
    const q = quizUrl(item, ex, "DPP_QUIZ_MODE");
    const links = b && q
      ? ` · <a href="${attr(b)}">BATCH QUIZ</a> <a href="${attr(q)}">DPP QUIZ</a>`
      : "";
    lines.push(`${ICON_DPP} ${esc(ex.title || "Quiz")}${qs}${links}`);
  }

  // Notes with working links
  for (const hw of d.homeworkIds || []) {
    const atts = hw.attachmentIds || [];
    atts.forEach((att, i) => {
      const url = fileUrl(att);
      if (!url) return;
      let label = hw.note && hw.note !== "Others" ? hw.note : hw.topic || att.name || "File";
      if (atts.length > 1) label += ` (${i + 1})`;
      lines.push(`${ICON_NOTES} <a href="${attr(url)}">${esc(label)}</a>`);
    });
  }

  if (/no\s*dpp/i.test(topic)) lines[lines.length - 1] += " · No DPP";

  return lines.join("\n");
}

// Split into several messages only if the day is too long for one
function buildChunks(dateStr, items) {
  const header = `📚 <b>${esc(istDateHeading(dateStr))}</b>`;
  const chunks = [];
  let cur = header;

  for (const item of items) {
    let block = buildBlock(item);
    if (block.length > MAX_MSG_LEN) block = block.slice(0, MAX_MSG_LEN - 1) + "…";
        block = `<blockquote>${block}</blockquote>`;
    if (cur.length + 1 + block.length > MAX_MSG_LEN) {
      chunks.push(cur);
      cur = block;
    } else {
      cur += "\n" + block;
    }
  }
  chunks.push(cur);
  return chunks;
}

// ============================================================
// Telegram + API
// ============================================================
async function tgCall(env, method, payload) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) console.log(`schedule: Telegram ${method} failed:`, JSON.stringify(data));
    return data;
  } catch (e) {
    console.log(`schedule: Telegram ${method} error:`, String(e));
    return { ok: false, description: String(e) };
  }
}

async function fetchDay(env, dateStr) {
  const rec = await env.STATE.get("push:S", "json");
  if (!rec || !rec.ok) return null;
  if (Date.now() - rec.at > PUSH_STALE_MIN * 60000) return null;
  const pushedDate = new Date(rec.at + 330 * 60000).toISOString().slice(0, 10);
  if (pushedDate !== dateStr) return null; // data is from another day
  return Array.isArray(rec.data?.data) ? rec.data.data : null;
}

async function sendNew(env, text) {
  const r = await tgCall(env, "sendMessage", {
    message_thread_id: SCHEDULE_THREAD_ID,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
  return r.ok ? r.result.message_id : null;
}
async function deleteMsg(env, id) {
  const r = await tgCall(env, "deleteMessage", { message_id: id });
  if (!r.ok) console.log("schedule: delete failed:", r.description);
}

// ============================================================
// Main
// ============================================================
export async function runSchedule(env, auth) {
  const words = await getBlockedWords(env);
  const today = istDate();
  const all = await fetchDay(env, today);
  if (!all) return; // runs again in 10 min, notification.js already warns about token problems

  const items = all
    .filter((i) => !isBlocked(i, words))
    .sort((a, b) => new Date(detailsOf(a).startTime) - new Date(detailsOf(b).startTime));
  if (!items.length) return;

  const chunks = buildChunks(today, items);

  // New IST day -> start fresh
  let state = await env.STATE.get(STATE_KEY, "json");
  if (!state || state.date !== today) state = { date: today, msgs: [] };

  // Anything different from what was last sent?
  const anyChange =
    chunks.length !== state.msgs.length ||
    chunks.some((t, i) => state.msgs[i]?.text !== t);
  if (!anyChange) return;

  // Send the new message(s) first, delete the old ones only if that worked
  const old = state.msgs;
  const fresh = [];
  for (const text of chunks) {
    const id = await sendNew(env, text);
    if (!id) break;
    fresh.push({ id, text });
  }

  if (fresh.length < chunks.length) {
    // Something failed: remove what was sent, keep the old message, retry in 10 min
    for (const m of fresh) await deleteMsg(env, m.id);
    return;
  }

  for (const m of old) await deleteMsg(env, m.id);
  state.msgs = fresh;
  await env.STATE.put(STATE_KEY, JSON.stringify(state));
}
