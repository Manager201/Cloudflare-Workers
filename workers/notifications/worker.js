// ============================================================
// Announcement -> Telegram notifier (Cloudflare Worker)
//
// Needs (set in the Cloudflare dashboard):
//   Secrets/Variables : PW_TOKEN   (full Authorization header value)
//                       BOT_TOKEN  (Telegram bot token)
//                       TOKEN_KEY  (for the browser token-sync script)
//                       RUN_KEY    (optional, only for manual test URL)
//   KV binding        : STATE      (variable name must be exactly STATE)
//   Cron trigger      : */10 * * * *
// ============================================================

// ---------- Imports ----------
import { sleep, rand, START_JITTER_MAX_MS, getActiveAuth, handlePush, checkPhone, handleTokenUpdate } from "./utils.js";
import { runNotifications } from "./notification.js";
import { runSchedule } from "./schedule.js";
import { runPhyDocs } from "./phy_docs.js";
import { runDocs } from "./docs.js";

// ============================================================
// Task list: add new features here (one line each)
// ============================================================
const TASKS = [
  runNotifications,
  runSchedule,
  runNotifications,
  runSchedule,
  runPhyDocs,
  runDocs
];

// ============================================================
// Runner
// ============================================================
async function run(env, manual = false) {
  if (!manual) await sleep(rand(0, START_JITTER_MAX_MS)); // so timing isn't perfectly regular

  const auth = await getActiveAuth(env);

  for (const task of TASKS) {
    try {
      await task(env, auth);
    } catch (e) {
      console.log(`${task.name} error:`, String(e));
    }
  }
  try { await checkPhone(env); } catch (e) { console.log("phone check error:", String(e)); }
}

// ============================================================
// Entry point
// ============================================================
export default {
  // Runs automatically from the Cron Trigger
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkPhone(env));   // watchdog only, see below
  },

  async fetch(request, env, ctx) {    // note: ctx added
    const url = new URL(request.url);

    if (url.pathname === "/push" && request.method === "POST") {
      const res = await handlePush(request, env);
      if (res.ok && request.headers.get("X-Source") === "S") {
        ctx.waitUntil(run(env, true));   // S is last, so all three are saved
      }
      return res;
    }
    if (url.pathname === "/update-token" && request.method === "POST") {
      return handleTokenUpdate(request, env);
    }

    if (env.RUN_KEY && url.searchParams.get("key") === env.RUN_KEY) {
      await run(env, true);
      return new Response("Done");
    }
    return new Response("Not found", { status: 404 });
  },
};
