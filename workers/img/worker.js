// Image preview link generator for WhatsApp (Cloudflare Worker)
//
//   /          -> form page: paste a direct image link, get a shareable link
//   /p?u=<img> -> preview page: has the og: tags WhatsApp reads, and shows the image
//
// Nothing is stored. The image link lives inside the generated URL.

const esc = (s) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const FORM_PAGE = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Image Preview Link</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px 16px; }
  h1 { font-size: 1.3rem; }
  input, button, a.btn { width: 100%; box-sizing: border-box; padding: 12px; margin-top: 10px;
    font-size: 1rem; border-radius: 8px; border: 1px solid #888; }
  button, a.btn { display: block; text-align: center; text-decoration: none; cursor: pointer;
    background: #1a73e8; color: #fff; border: none; }
  #result { display: none; margin-top: 20px; }
  #msg { margin-top: 10px; color: #d93025; min-height: 1.2em; }
</style>
</head>
<body>
  <h1>Image Preview Link</h1>
  <p>Paste a direct image link (one that opens as a picture).</p>
  <input id="u" type="url" placeholder="https://..." autocomplete="off">
  <button id="go">Generate</button>
  <div id="msg"></div>

  <div id="result">
    <input id="out" readonly>
    <button id="copy">Copy link</button>
    <a class="btn" id="wa" target="_blank" rel="noopener">Open in WhatsApp</a>
  </div>

<script>
  var input = document.getElementById("u");
  var out = document.getElementById("out");
  var msg = document.getElementById("msg");
  var result = document.getElementById("result");

  document.getElementById("go").onclick = function () {
    var v = input.value.trim();
    msg.textContent = "";
    if (v.toLowerCase().indexOf("http") !== 0) {
      result.style.display = "none";
      msg.textContent = "Paste a full link starting with http or https.";
      return;
    }
    var link = location.origin + "/p?u=" + encodeURIComponent(v);
    out.value = link;
    document.getElementById("wa").href = "https://wa.me/?text=" + encodeURIComponent(link);
    result.style.display = "block";
  };

  document.getElementById("copy").onclick = function () {
    var btn = this;
    function done() { btn.textContent = "Copied!"; setTimeout(function () { btn.textContent = "Copy link"; }, 1500); }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(out.value).then(done, function () { out.select(); });
    } else {
      out.select();
      document.execCommand("copy");
      done();
    }
  };
</script>
</body>
</html>`;

function previewPage(img, self) {
  const i = esc(img);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Photo</title>
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(self)}">
<meta property="og:image" content="${i}">
<meta property="og:image:secure_url" content="${i}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${i}">
<style>
  body { margin: 0; background: #000; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  img { max-width: 100%; max-height: 100vh; }
</style>
</head>
<body>
  <img src="${i}" alt="Photo">
</body>
</html>`;
}
function videoPreviewPage(video, thumb, self) {
  const v = esc(video);
  const t = esc(thumb);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Video</title>
<meta name="referrer" content="no-referrer">
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(self)}">
<meta property="og:image" content="${t}">
<meta property="og:image:secure_url" content="${t}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${t}">
<meta http-equiv="refresh" content="0;url=${v}">
<style>
  body { margin: 0; background: #000; color: #fff; font-family: system-ui, sans-serif;
    min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  a { color: #8ab4f8; }
</style>
</head>
<body>
  <p><a href="${v}" rel="noreferrer">Open video</a></p>
  <script>location.replace(${JSON.stringify(video).replace(/</g, "\\u003c")});</script>
</body>
</html>`;
}

function validHttp(raw) {
  try {
    const p = new URL(raw);
    return p.protocol === "http:" || p.protocol === "https:" ? p : null;
  } catch (e) {
    return null;
  }
}
export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/p") {
      const vRaw = url.searchParams.get("v");
      if (vRaw) {
        const video = validHttp(vRaw);
        if (!video) {
          return new Response("Invalid video link.", { status: 400 });
        }
        const thumb = validHttp(url.searchParams.get("t"));
        if (!thumb) {
          // no thumbnail: plain redirect, no preview tags
          return Response.redirect(video.href, 302);
        }
        return new Response(videoPreviewPage(video.href, thumb.href, url.href), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "public, max-age=3600",
            "referrer-policy": "no-referrer",
          },
        });
      }
      const raw = url.searchParams.get("u");
      let parsed;
      try {
        parsed = new URL(raw);
      } catch (e) {
        return new Response("Invalid or missing image link.", { status: 400 });
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return new Response("Only http/https links are allowed.", { status: 400 });
      }
      return new Response(previewPage(parsed.href, url.href), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
    }

    return new Response(FORM_PAGE, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
};
