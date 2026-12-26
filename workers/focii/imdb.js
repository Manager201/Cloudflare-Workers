// imdb.js: IMDb search, details, message layout and error reporting.
// Variables: BOT_TOKEN, ALLOWED_USER_IDS (required), OMDB_API_KEY, HEADER_TEXT, HEADER_URL (optional)

const CINEMETA = "https://v3-cinemeta.strem.io";
const OMDB = "https://www.omdbapi.com/";
const TIMEOUT_MS = 6000;

const GENRE_EMOJIS = {
  Action: "🏃", Adventure: "🧭", Crime: "🎭", Drama: "🎬", Thriller: "🔪",
  Comedy: "😂", Horror: "👻", Romance: "❤️", "Sci-Fi": "🚀", Fantasy: "🧙",
  Mystery: "🕵️", Animation: "🎨", Documentary: "📽️", Biography: "📖"
};

const COUNTRY_FLAGS = {
  India: "🇮🇳", USA: "🇺🇸", "United States": "🇺🇸", UK: "🇬🇧", "United Kingdom": "🇬🇧",
  Japan: "🇯🇵", Korea: "🇰🇷", "South Korea": "🇰🇷", France: "🇫🇷", Germany: "🇩🇪",
  Spain: "🇪🇸", Canada: "🇨🇦"
};

/* ---------- Main ---------- */

export async function handleInlineQuery(inlineQuery, env) {
  // Only the listed users may search. No movie API is called for anyone else.
  const userId = String(inlineQuery.from.id);
  if (!list(env.ALLOWED_USER_IDS).includes(userId)) {
    return answer(env, inlineQuery.id, [notice("private", "🔒 Private bot", `Your user ID: ${userId}`)]);
  }

  const rawQuery = (inlineQuery.query || "").trim();
  if (rawQuery.length < 2) {
    return answer(env, inlineQuery.id, [
      notice("hint", "Type a movie or series name", "Example: Loki S01E02")
    ]);
  }

  // "Name S05E14" or "Name 5x14"
  const m = rawQuery.match(/^(.*?)\s+(?:s(\d{1,2})\s*e(\d{1,3})|(\d{1,2})x(\d{1,3}))$/i);
  const query = m ? m[1].trim() : rawQuery;
  const episode = m ? { s: Number(m[2] || m[4]), e: Number(m[3] || m[5]) } : null;

  const problems = new Set(); // things that went wrong during this search

  const types = episode ? ["series"] : ["movie", "series"];
  const found = await Promise.all(types.map(async (type) => {
    const data = await getJson(
      `${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(query)}.json`,
      `Cinemeta ${type} search`, problems
    );
    return (data?.metas || []).slice(0, 4).map((item) => ({ ...item, type }));
  }));

  const built = await Promise.all(found.flat().map(async (item) => {
    try {
      return await buildResult(item, episode, env, problems);
    } catch (err) {
      problems.add(`Could not format "${item.name}": ${err.message}`);
      return null;
    }
  }));
  const results = built.filter(Boolean);

  const problemText = [...problems].join("\n");
  if (problemText) await reportError(env, `Search "${rawQuery}"`, problemText);

  if (!results.length) {
    results.push(problemText
      ? notice("error", "⚠️ Search failed", problemText)
      : notice("empty", "❌ No result found", `Nothing found for "${rawQuery}". Check the spelling${episode ? " and episode number" : ""}.`));
  } else if (problemText) {
    results.push(notice("warn", "⚠️ Some details may be missing", problemText));
  }

  await answer(env, inlineQuery.id, results, problemText ? 0 : 60);
}

/* ---------- One result ---------- */

async function buildResult(item, episode, env, problems) {
  const imdbId = item.imdb_id || item.id;

  const full = await getJson(`${CINEMETA}/meta/${item.type}/${imdbId}.json`, "Cinemeta details", problems);
  const meta = { ...item, ...(full?.meta || {}) };

  let ep = null;
  if (episode) {
    ep = (meta.videos || []).find(
      (v) => v.season === episode.s && (v.episode ?? v.number) === episode.e
    );
    if (!ep) return null; // this series does not have that episode
  }

  let omdb = {};
  if (env.OMDB_API_KEY && imdbId?.startsWith("tt")) {
    const epParams = episode ? `&Season=${episode.s}&Episode=${episode.e}` : "";
    const data = await getJson(
      `${OMDB}?i=${imdbId}${epParams}&plot=short&apikey=${env.OMDB_API_KEY}`,
      "OMDb", problems
    );
    if (data?.Response === "False") {
      // "Error getting data." = OMDb has nothing for this title, so no warning
      if (data.Error !== "Error getting data.") problems.add(`OMDb: ${data.Error}`);
    } else if (data) omdb = data;
  }

  // Skip empty entries (no poster and no year)
  if (!valid(omdb.Poster) && !meta.poster && !valid(omdb.Year) && !meta.releaseInfo && !meta.year) return null;

  const name = meta.name || "Unknown";
  const code = episode ? `S${pad(episode.s)}E${pad(episode.e)}` : "";
  const epTitle = episode ? valid(omdb.Title) || ep.title || ep.name || "" : "";
  const title = episode ? `${name} - ${code}${epTitle ? `: ${epTitle}` : ""}` : valid(omdb.Title) || name;
  const label = episode ? "Episode" : item.type === "series" ? "Series" : "Movie";

  const year = String(valid(omdb.Year) || meta.releaseInfo || meta.year || "").split(/[–-]/)[0];
  // For an episode, never show the whole series rating as the episode rating
  const rating = valid(omdb.imdbRating) || (episode ? valid(ep.rating) : valid(meta.imdbRating));
  const votes = valid(omdb.imdbVotes)?.replace(/,/g, "");
  const runtime = formatRuntime(valid(omdb.Runtime) || meta.runtime);
  const released = formatDate(valid(omdb.Released) || (episode ? ep.released : meta.released)) || year;
  const countries = list(valid(omdb.Country) || meta.country);
  const country = countries[0];
  const genres = list(valid(omdb.Genre) || meta.genres || meta.genre);
  const languages = list(valid(omdb.Language));
  const plot = valid(omdb.Plot) || (episode ? ep.overview || ep.description : meta.description);
  const directors = list(valid(omdb.Director) || meta.director);
  const writers = list(valid(omdb.Writer) || meta.writer);
  const stars = list(valid(omdb.Actors) || meta.cast);
  const poster = valid(omdb.Poster) || ep?.thumbnail || meta.poster;
  const targetId = valid(omdb.imdbID) || imdbId;
  const url = `https://www.imdb.com/title/${targetId}/`;

  let ratingLine = "";
  if (rating && votes) ratingLine = `(<code>${rating} based on ${votes} user ratings</code>) |`;
  if (runtime) ratingLine += `${ratingLine ? " " : ""}| <code>${runtime}</code> |`;

  const header = env.HEADER_TEXT
    ? env.HEADER_URL
      ? `<b><a href="${escapeHtml(env.HEADER_URL)}">${escapeHtml(env.HEADER_TEXT)}</a></b>`
      : `<b>${escapeHtml(env.HEADER_TEXT)}</b>`
    : "";

  const lines = [
    header,
    `<b>${label}:</b> <a href="${url}">${escapeHtml(title)}</a> [${year || "N/A"}]`,
    `<i>Also Known As:</i> ${escapeHtml(name)}`,
    rating && `<b>Rating ⭐️:</b> <i>${rating} / 10</i>`,
    ratingLine,
    released && `<b>Release Info:</b> ${released}${country ? ` (${escapeHtml(country)})` : ""}`,
    genres.length && `<b>Genre:</b> ${genres.map((g) => `${hashtag(g)}${GENRE_EMOJIS[g] ? " " + GENRE_EMOJIS[g] : ""}`).join(" ")}`,
    languages.length && `<b>Language:</b> ${languages.map(hashtag).join(" ")}`,
    country && `<b>Country of Origin:</b> ${COUNTRY_FLAGS[country] || "🌍"} ${hashtag(country)}`,
    plot && `<b>Story Line:</b> ${escapeHtml(plot.slice(0, 900))}`,
    directors.length && `<b>Directors</b>  ${people(directors)}`,
    writers.length && `<b>Writers</b>  ${people(writers)}`,
    stars.length && `<b>Stars</b>  ${people(stars)}`,
    `\n<a href="${url}">Read More ...</a>`
  ].filter(Boolean);

  return {
    type: "article",
    id: `${targetId}_${item.type}_${episode?.s || 0}_${episode?.e || 0}`,
    title: `${title} [${year || "N/A"}]`,
    description: [label, rating && `⭐ ${rating}`, genres.slice(0, 3).join(", ")].filter(Boolean).join(" • "),
    ...(poster && { thumbnail_url: poster }),
    input_message_content: {
      message_text: lines.join("\n"),
      parse_mode: "HTML",
      // Big poster below the text
      link_preview_options: poster
        ? { url: poster, prefer_large_media: true, show_above_text: false }
        : { is_disabled: true }
    }
  };
}

/* ---------- Network and errors ---------- */

// Fetch JSON. On failure, note the reason and return null.
async function getJson(url, source, problems) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 3600, "300-599": 0 } }
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      problems.add(`${source}: HTTP ${res.status}${data?.Error ? ` (${data.Error})` : ""}`);
      return null;
    }
    if (!data) problems.add(`${source}: reply was not valid JSON`);
    return data;
  } catch (err) {
    problems.add(`${source}: ${err.name === "TimeoutError" ? "no response (timeout)" : "could not connect"}`);
    console.error(source, err.message);
    return null;
  }
}

export async function telegram(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    const err = new Error(`Telegram ${method}: ${data.description || `HTTP ${res.status}`}`);
    err.retryAfter = data.parameters?.retry_after;
    throw err;
  }
  return data.result;
}

async function answer(env, queryId, results, cacheTime = 0) {
  try {
    await telegram(env, "answerInlineQuery", { inline_query_id: queryId, results, cache_time: cacheTime, is_personal: true });
  } catch (err) {
    await reportError(env, "Could not send results", err);
  }
}

// Writes to the Cloudflare log only
export async function reportError(env, where, error) {
  console.error(where, String(error?.message || error));
}

function notice(id, title, text) {
  return {
    type: "article",
    id,
    title,
    description: text.slice(0, 200),
    input_message_content: { message_text: `${title}\n${text}`.slice(0, 4000) }
  };
}

/* ---------- Small helpers ---------- */

const pad = (n) => String(n).padStart(2, "0");
const valid = (v) => (v && v !== "N/A" && v !== "0" ? v : null);
const list = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => x.trim()).filter(Boolean);
const hashtag = (v) => `#${v.replace(/[^\p{L}\p{N}]/gu, "")}`;
const people = (names) => names
  .map((n) => `<a href="https://www.imdb.com/find/?q=${encodeURIComponent(n)}&amp;s=nm">${escapeHtml(n)}</a>`)
  .join(" ");

function formatRuntime(value) {
  const mins = parseInt(value, 10);
  if (!mins) return "";
  const h = Math.floor(mins / 60);
  return h ? `${h}h ${mins % 60}min` : `${mins}min`;
}

function formatDate(value) {
  const d = new Date(value || "");
  return isNaN(d) ? "" : `${d.getDate()} / ${d.getMonth() + 1} / ${d.getFullYear()}`;
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
