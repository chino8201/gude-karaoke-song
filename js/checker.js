// 點歌前的預覽試播：用靜音的小播放器實際載入影片，確認能不能嵌入播放
// check(id) 回傳 Promise<{ result: "ok" | "blocked" | "notfound" | "unknown" | "cancelled", title }>

const Checker = (function () {
  const TIMEOUT_MS = 15000;

  let player = null;
  let pending = null;
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  function init(elementId) {
    whenYouTubeReady(function () {
      player = new YT.Player(elementId, {
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: function () {
            player.mute();
            markReady();
          },
          onStateChange: function (e) {
            if (e.data === YT.PlayerState.PLAYING && isPendingVideo()) finish("ok");
          },
          onError: function (e) {
            finish(errorResult(e.data));
          },
        },
      });
    });
  }

  function errorResult(code) {
    if (code === 101 || code === 150) return "blocked";
    if (code === 2 || code === 100) return "notfound";
    return "unknown";
  }

  // 避免上一支影片晚到的 PLAYING 事件被當成這一支的結果
  function isPendingVideo() {
    if (!pending) return false;
    try {
      return player.getVideoUrl().indexOf(pending.id) !== -1;
    } catch (e) {
      return true;
    }
  }

  function videoTitle() {
    try {
      const data = player.getVideoData && player.getVideoData();
      return (data && data.title) || "";
    } catch (e) {
      return "";
    }
  }

  function finish(result) {
    if (!pending) return;
    const job = pending;
    pending = null;
    clearTimeout(job.timer);

    const title = result === "ok" ? videoTitle() : "";
    if (result !== "cancelled") safePause();
    job.resolve({ result: result, title: title });
  }

  function safePause() {
    try {
      if (player) player.pauseVideo();
    } catch (e) { /* 播放器還沒準備好，忽略 */ }
  }

  function check(id) {
    cancel();
    return new Promise(function (resolve) {
      const job = { id: id, resolve: resolve };
      job.timer = setTimeout(function () {
        if (pending === job) finish("unknown");
      }, TIMEOUT_MS);
      pending = job;

      ready.then(function () {
        if (pending !== job) return;
        player.mute();
        player.loadVideoById(id);
      });
    });
  }

  // 作廢進行中的檢查並停下預覽
  function cancel() {
    finish("cancelled");
    safePause();
  }

  return { init: init, check: check, cancel: cancel };
})();
