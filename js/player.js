// 主播放器控制。事件透過 init 傳入的 handlers 通知 app：
// onReady()、onStateChange(state)、onEnded()、onError(code)

const Player = (function () {
  let player = null;
  let ready = false;
  let handlers = {};

  function init(elementId, eventHandlers) {
    handlers = eventHandlers || {};
    whenYouTubeReady(function () {
      player = new YT.Player(elementId, {
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: function () {
            ready = true;
            emit("onReady");
          },
          onStateChange: function (e) {
            emit("onStateChange", e.data);
            if (e.data === YT.PlayerState.ENDED) emit("onEnded");
          },
          onError: function (e) {
            emit("onError", e.data);
          },
        },
      });
    });
  }

  function emit(name, arg) {
    if (typeof handlers[name] === "function") handlers[name](arg);
  }

  function play(id, startSeconds) {
    if (!ready) return false;
    player.loadVideoById({ videoId: id, startSeconds: startSeconds || 0 });
    return true;
  }

  function currentTime() {
    try {
      return ready ? player.getCurrentTime() || 0 : 0;
    } catch (e) {
      return 0;
    }
  }

  // 只載入不播放（顯示封面），用在重新整理後等待使用者按開始
  function cue(id) {
    if (ready) player.cueVideoById(id);
  }

  function stop() {
    if (ready) player.stopVideo();
  }

  function togglePause() {
    if (!ready) return;
    const state = player.getPlayerState();
    if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) {
      player.pauseVideo();
    } else {
      player.playVideo();
    }
  }

  function restart() {
    if (!ready) return;
    player.seekTo(0, true);
    player.playVideo();
  }

  function isPlaying() {
    if (!ready) return false;
    const state = player.getPlayerState();
    return state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING;
  }

  function pause() {
    if (ready) player.pauseVideo();
  }

  function resume() {
    if (ready) player.playVideo();
  }

  return {
    init: init, play: play, cue: cue, stop: stop,
    togglePause: togglePause, restart: restart, currentTime: currentTime,
    isPlaying: isPlaying, pause: pause, resume: resume,
  };
})();
