// YouTube 共用工具：網址解析、oEmbed 查詢、iframe API 載入完成回呼

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

// 從各種 YouTube 網址（或直接貼的 ID）取出 11 字元影片 ID；失敗回傳 null
function parseYouTubeId(input) {
  const text = String(input || "").trim();
  if (YT_ID_RE.test(text)) return text;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : "https://" + text);
  } catch (e) {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id = null;

  if (host === "youtu.be") {
    id = url.pathname.split("/")[1];
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v");
    } else {
      const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/);
      if (match) id = match[1];
    }
  }

  return id && YT_ID_RE.test(id) ? id : null;
}

// 查詢 oEmbed：{ status: "ok" | "notfound" | "noembed" | "unknown", title }
async function fetchOEmbed(id) {
  const videoUrl = "https://www.youtube.com/watch?v=" + id;
  const url = "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(videoUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.ok) {
      const data = await res.json();
      return { status: "ok", title: typeof data.title === "string" ? data.title : "" };
    }
    if (res.status === 401 || res.status === 403) return { status: "noembed", title: "" };
    if (res.status === 400 || res.status === 404) return { status: "notfound", title: "" };
    return { status: "unknown", title: "" };
  } catch (e) {
    return { status: "unknown", title: "" };
  } finally {
    clearTimeout(timer);
  }
}

// 整理顯示用標題：拿掉【KTV】(伴奏版) HD、Official MV 之類的標記；整理後變空就用原標題
const TAG_WORDS = /ktv|karaoke|卡拉|伴奏|伴唱|導唱|消音|純音樂|instrumental|字幕|歌詞|lyrics?|official|官方|高畫質|高音質|完整版|hd|4k|1080p|720p|mv|music video/i;

function cleanTitle(raw) {
  const original = String(raw || "").trim();
  const cleaned = original
    // 括號內含標記字就整段拿掉
    .replace(/[【\[(（「『〖]([^】\])）」』〗]*)[】\])）」』〗]/g, (all, inner) => (TAG_WORDS.test(inner) ? " " : all))
    // 括號外的常見標記
    .replace(/\b(official\s+)?(music\s+video|mv|lyric\s+video|audio)\b/gi, " ")
    .replace(/(官方)?(高畫質|高音質)?\s*(ktv|卡拉\s*ok|伴奏|伴唱|導唱)\s*(版本|版)?/gi, " ")
    .replace(/\b(hd|4k|1080p|720p)\b|高畫質|高音質/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-|｜/／:：~]+|[\s\-|｜/／:：~]+$/g, "")
    .trim();
  return cleaned || original;
}

// iframe API 只會呼叫一次全域 onYouTubeIframeAPIReady，這裡分派給所有需要的人
const YT_LOAD_TIMEOUT_MS = 15000;
const ytReadyQueue = [];
const ytFailQueue = [];
let ytApiReady = false;
let ytApiFailed = false;

function whenYouTubeReady(fn) {
  if (ytApiReady) fn();
  else ytReadyQueue.push(fn);
}

function whenYouTubeFailed(fn) {
  if (ytApiFailed) fn();
  else ytFailQueue.push(fn);
}

// 由 iframe_api 的 <script onerror> 或逾時呼叫
function markYouTubeFailed() {
  if (ytApiReady || ytApiFailed) return;
  ytApiFailed = true;
  ytFailQueue.splice(0).forEach((fn) => fn());
}

setTimeout(markYouTubeFailed, YT_LOAD_TIMEOUT_MS);

window.onYouTubeIframeAPIReady = function () {
  ytApiReady = true;
  ytApiFailed = false; // 慢但終究載入成功
  ytReadyQueue.splice(0).forEach((fn) => fn());
};
