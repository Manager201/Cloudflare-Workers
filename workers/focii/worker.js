export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Telegram Multi-Utility Worker is Running!", { status: 200 });
    }

    try {
      const update = await request.json();

      // 1. Inline Search (@yourbot movie/series or @yourbot Show S01E02)
      if (update.inline_query) {
        await handleInlineQuery(update.inline_query, env);
      }

      // 2. Hook for future Group Forwarding / Message Editing features
      if (update.message || update.channel_post) {
        // await handleMessage(update.message || update.channel_post, env);
      }

      return new Response("OK", { status: 200 });
    } catch (err) {
      console.error("Worker Error:", err);
      return new Response("OK", { status: 200 });
    }
  }
};

const GENRE_EMOJIS = {
  Action: "🏃",
  Adventure: "🧭",
  Crime: "🎭",
  Drama: "🎬",
  Thriller: "🔪",
  Comedy: "😂",
  Horror: "👻",
  Romance: "❤️",
  "Sci-Fi": "🚀",
  Fantasy: "🧙",
  Mystery: "🕵️",
  Animation: "🎨",
  Documentary: "📽️",
  Biography: "📖"
};

const COUNTRY_FLAGS = {
  India: "🇮🇳",
  USA: "🇺🇸",
  "United States": "🇺🇸",
  UK: "🇬🇧",
  "United Kingdom": "🇬🇧",
  Japan: "🇯🇵",
  Korea: "🇰🇷",
  "South Korea": "🇰🇷",
  France: "🇫🇷",
  Germany: "🇩🇪",
  Spain: "🇪🇸",
  Canada: "🇨🇦"
};

async function handleInlineQuery(inlineQuery, env) {
  const rawQuery = (inlineQuery.query || "").trim();
  if (rawQuery.length < 2) return;

  // Detect optional Season & Episode pattern (e.g., "Breaking Bad S05E14" or "Loki 1x02")
  const epMatch = rawQuery.match(/^(.*?)\s+(?:s(\d{1,2})e(\d{1,3})|(\d{1,2})x(\d{1,3}))$/i);
  const searchQuery = epMatch ? epMatch[1].trim() : rawQuery;
  const seasonNum = epMatch ? parseInt(epMatch[2] || epMatch[4], 10) : null;
  const episodeNum = epMatch ? parseInt(epMatch[3] || epMatch[5], 10) : null;

  // 1. Cinemeta Search URLs (Replace the movieRes & seriesRes fetch lines with these)
  const [movieRes, seriesRes] = await Promise.all([
    seasonNum
      ? Promise.resolve(null)
      : fetch(`https://strem.io{encodeURIComponent(searchQuery)}.json`),
    fetch(`https://strem.io{encodeURIComponent(searchQuery)}.json`)
  ]);

  const movies = movieRes && movieRes.ok ? (await movieRes.json()).metas || [] : [];
  const series = seriesRes && seriesRes.ok ? (await seriesRes.json()).metas || [] : [];
  const combined = [...movies.slice(0, 4), ...series.slice(0, 4)];

  const results = (
    await Promise.all(
      combined.map(async (item, index) => {
        const imdbId = item.imdb_id || item.id;
        const isSeries = item.type === "series";
        let typeLabel = isSeries ? "Series" : "Movie";

        let details = {};
        let epMeta = null;

        // Fetch specific episode details if SxxExx was typed
        if (isSeries && seasonNum && episodeNum) {
          typeLabel = `Episode (S${String(seasonNum).padStart(2, "0")}E${String(episodeNum).padStart(2, "0")})`;
          const metaRes = await fetch(`https://strem.io{imdbId}.json`);
          if (metaRes.ok) {
            const fullMeta = await metaRes.json();
            epMeta = (fullMeta.meta?.videos || []).find(
              (v) => v.season === seasonNum && v.episode === episodeNum
            );
          }
          if (env.OMDB_API_KEY && imdbId?.startsWith("tt")) {
            const omdbEp = await fetch(
              `https://omdbapi.com{imdbId}&Season=${seasonNum}&Episode=${episodeNum}&plot=short&apikey=${env.OMDB_API_KEY}`
            );
            if (omdbEp.ok) details = await omdbEp.json();
          }
        } else if (env.OMDB_API_KEY && imdbId?.startsWith("tt")) {
          // Fetch full Movie/Series metadata from OMDb if key is set
            const omdbRes = await fetch(
              `https://omdbapi.com{imdbId}&plot=short&apikey=${env.OMDB_API_KEY}`
            );
          if (omdbRes.ok) details = await omdbRes.json();
        }

        const baseTitle = item.name || details.Title || "Unknown";
        const displayTitle =
          epMeta || (details.Title && seasonNum)
            ? `${baseTitle} - S${String(seasonNum).padStart(2, "0")}E${String(episodeNum).padStart(2, "0")}: ${details.Title || epMeta?.title || ""}`
            : details.Title || baseTitle;

        const year = (details.Year || item.releaseInfo || "").split("–")[0];
        const rating =
          details.imdbRating && details.imdbRating !== "N/A"
            ? details.imdbRating
            : item.imdbRating || "N/A";
        const votes =
          details.imdbVotes && details.imdbVotes !== "N/A"
            ? details.imdbVotes.replace(/,/g, "")
            : null;
        const runtime =
          details.Runtime && details.Runtime !== "N/A"
            ? formatRuntime(details.Runtime)
            : item.runtime || "";
        const released =
          details.Released && details.Released !== "N/A"
            ? formatDate(details.Released)
            : epMeta?.released
            ? formatDate(epMeta.released)
            : year;

        const countryRaw =
          details.Country && details.Country !== "N/A"
            ? details.Country.split(",")[0].trim()
            : "India";
        const flag = COUNTRY_FLAGS[countryRaw] || "🌍";

        const rawGenres = (details.Genre || (item.genres || []).join(", ") || "")
          .split(",")
          .map((g) => g.trim())
          .filter(Boolean);
        const genreLine = rawGenres
          .map((g) => `#${g.replace(/[^a-zA-Z0-9]/g, "")}${GENRE_EMOJIS[g] ? " " + GENRE_EMOJIS[g] : ""}`)
          .join(" ");

        const rawLangs = (details.Language || "")
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean);
        const langLine = rawLangs.length
          ? rawLangs.map((l) => `#${l.replace(/[^a-zA-Z0-9]/g, "")}`).join(" ")
          : "#Hindi";

        const plot =
          details.Plot && details.Plot !== "N/A"
            ? details.Plot
            : epMeta?.overview || item.description || "No plot available.";
        const director =
          details.Director && details.Director !== "N/A"
            ? details.Director.replace(/,/g, "")
            : "N/A";
        const writer =
          details.Writer && details.Writer !== "N/A"
            ? details.Writer.replace(/,/g, "")
            : "N/A";
        const actors =
          details.Actors && details.Actors !== "N/A"
            ? details.Actors.replace(/,/g, "")
            : (item.cast || []).join(" ");

        const poster =
          (details.Poster && details.Poster !== "N/A" ? details.Poster : epMeta?.thumbnail || item.poster) || "";

        const targetImdbId = details.imdbID || imdbId;

        const lines = [
          poster ? `<a href="${poster}">&#8205;</a>` : "",
          `<b>${typeLabel}:</b> <code>${escapeHtml(displayTitle)} [${year}]</code>`,
          `<i>Also Known As:</i> ${escapeHtml(baseTitle)}`,
          `<b>Rating ⭐️:</b> <b>${rating}</b> / 10`,
          votes || runtime
            ? `(${votes ? `${rating} based on ${votes} user ratings` : ""}) | | ${runtime} |`
            : "",
          `<b>Release Info:</b> ${released} (${countryRaw})`,
          genreLine ? `<b>Genre:</b> ${genreLine}` : "",
          `<b>Language:</b> ${langLine}`,
          `<b>Country of Origin:</b> ${flag} #${countryRaw.replace(/\s+/g, "")}`,
          `<b>Story Line:</b> ${escapeHtml(plot)}`,
          `<b>Directors</b> ${escapeHtml(director)}`,
          `<b>Writers</b> ${escapeHtml(writer)}`,
          `<b>Stars</b> ${escapeHtml(actors)}`,
          `\n<a href="https://imdb.com{targetImdbId}/">Read More ...</a>`
        ].filter(Boolean);

        return {
          type: "article",
          id: `${targetImdbId}_${index}_${seasonNum || 0}_${episodeNum || 0}`,
          title: `${displayTitle} [${year}]`,
          description: `${typeLabel} • ⭐ ${rating} • ${rawGenres.slice(0, 3).join(", ")}`,
          thumb_url: poster,
          input_message_content: {
            message_text: lines.join("\n"),
            parse_mode: "HTML",
            disable_web_page_preview: false
          }
        };
      })
    )
  ).filter(Boolean);

  await fetch(`https://telegram.org{env.BOT_TOKEN}/answerInlineQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      inline_query_id: inlineQuery.id,
      results,
      cache_time: 60
    })
  });
}

function formatRuntime(runtimeStr) {
  const mins = parseInt(runtimeStr, 10);
  if (isNaN(mins)) return runtimeStr;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}min` : `${m}min`;
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return `${d.getDate()} / ${d.getMonth() + 1} / ${d.getFullYear()}`;
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
