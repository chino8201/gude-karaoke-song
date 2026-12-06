// 點歌邏輯：清單、點歌人、點歌前檢查、畫面更新、快捷鍵、localStorage

(function () {
  "use strict";

  const STORAGE_KEY = "karaoke.v1";
  const HISTORY_LIMIT = 15;
  const SINGER_LIMIT = 30;
  const ERROR_SKIP_DELAY = 3000;
  const SLOW_CHECK_MS = 5000;
  const TOAST_MS = 3500;
  const UNDO_TOAST_MS = 6000;
  const TRANSITION_SECONDS = 8; // 一首播完到下一首開始的轉場秒數

  const state = {
    current: null,      // 現正播放 { uid, youtubeId, title, singer }
    queue: [],          // 已點歌曲
    history: [],        // 最近點過 { youtubeId, title, singer }，最新在前
    singers: [],        // 點歌人選項
    selectedSinger: "", // 目前選中的點歌人（點完歌保留，方便同一人連點）
    playlists: Playlists.empty(), // 個人歌單 { 名字: [{ youtubeId, title, count, lastAt }] }
    started: false      // 使用者是否已按過開始（瀏覽器自動播放限制）
  };

  // 目前網址輸入框的檢查結果
  const check = { seq: 0, id: null, ok: false, title: "" };

  // 轉場倒數（不保存）：ended 是剛播完的歌，倒數中按「重唱」可以再唱一次
  const transition = { active: false, remaining: 0, paused: false, timer: null, ended: null, cuedId: null };

  const $ = (id) => document.getElementById(id);

  // ---------- 保存 ----------

  function isSong(x) {
    return x && typeof x.youtubeId === "string" && typeof x.title === "string";
  }

  function withUid(song) {
    return Object.assign({ uid: newUid(), singer: "" }, song);
  }

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!data) return;
      state.current = isSong(data.current) ? withUid(data.current) : null;
      state.queue = Array.isArray(data.queue) ? data.queue.filter(isSong).map(withUid) : [];
      state.history = Array.isArray(data.history) ? data.history.filter(isSong).slice(0, HISTORY_LIMIT) : [];
      state.singers = Array.isArray(data.singers)
        ? data.singers.filter((s) => typeof s === "string" && s).slice(0, SINGER_LIMIT)
        : [];
      state.selectedSinger = state.singers.includes(data.selectedSinger) ? data.selectedSinger : "";
      state.playlists = Playlists.cleanAll(data.playlists);
    } catch (e) { /* 讀取失敗就從空的開始 */ }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        current: state.current,
        queue: state.queue,
        history: state.history,
        singers: state.singers,
        selectedSinger: state.selectedSinger,
        playlists: state.playlists,
      }));
    } catch (e) { /* 無痕模式或空間不足時忽略 */ }
  }

  // ---------- 清單操作 ----------

  function newUid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function makeSong(youtubeId, title, singer) {
    return { uid: newUid(), youtubeId: youtubeId, title: title, singer: singer || "" };
  }

  function addSong(song, toFront) {
    if (toFront) state.queue.unshift(song);
    else state.queue.push(song);
    addHistory(song);
    Playlists.record(state.playlists, song.singer, song); // 用誰的名義點，就記到誰的歌單
    save();
    render();
    toast((toFront ? "已插播：" : "已點歌：") + song.title);

    // 目前沒在播（也不在轉場倒數）就直接開唱：點歌按鈕本身就是使用者操作，瀏覽器允許有聲播放
    if (!state.current && !transition.active) {
      state.started = true;
      advance();
    }
  }

  function addHistory(song) {
    state.history = state.history.filter((h) => h.youtubeId !== song.youtubeId);
    state.history.unshift({ youtubeId: song.youtubeId, title: song.title, singer: song.singer });
    state.history.length = Math.min(state.history.length, HISTORY_LIMIT);
  }

  // 刪除最近點過：不跳確認，提示附「復原」（不影響個人歌單）
  function removeHistory(youtubeId) {
    const index = state.history.findIndex((h) => h.youtubeId === youtubeId);
    if (index === -1) return;
    const [item] = state.history.splice(index, 1);
    save();
    renderHistory();
    toast("已刪除紀錄：" + item.title, { label: "復原", run: function () { restoreHistory([item], index); } }, UNDO_TOAST_MS);
  }

  function clearHistory() {
    if (!state.history.length) return;
    const items = state.history;
    state.history = [];
    save();
    renderHistory();
    toast("已清空最近點過（" + items.length + " 首）", { label: "復原", run: function () { restoreHistory(items, 0); } }, UNDO_TOAST_MS);
  }

  // 復原時這段期間可能又點了新歌：放回原位置、去重、維持上限
  function restoreHistory(items, index) {
    const ids = items.map((h) => h.youtubeId);
    const rest = state.history.filter((h) => !ids.includes(h.youtubeId));
    const at = Math.min(index, rest.length);
    state.history = rest.slice(0, at).concat(items, rest.slice(at)).slice(0, HISTORY_LIMIT);
    save();
    renderHistory();
  }

  function moveToFront(index) {
    if (index <= 0 || index >= state.queue.length) return;
    const [song] = state.queue.splice(index, 1);
    state.queue.unshift(song);
    save();
    render();
    toast("已插播：" + song.title);
  }

  function removeSong(index) {
    state.queue.splice(index, 1);
    save();
    render();
  }

  function clearQueue() {
    if (!state.queue.length) return;
    if (!confirm("確定要清空所有已點歌曲嗎？（現正播放的歌不受影響）")) return;
    state.queue = [];
    save();
    render();
  }

  // 這支影片已在播放或清單中的位置說明；沒有則回傳空字串
  function duplicateNote(youtubeId) {
    if (state.current && state.current.youtubeId === youtubeId) return "正在播放";
    const index = state.queue.findIndex((s) => s.youtubeId === youtubeId);
    return index === -1 ? "" : "已在清單第 " + (index + 1) + " 首";
  }

  // ---------- 點歌人 ----------

  // 點歌人列是否正在快速新增（不保存）
  const singerUi = { adding: false };

  // 加入一位點歌人；成功回傳空字串，失敗回傳原因
  function insertSinger(name, index) {
    if (!name) return "請輸入名字";
    if (state.singers.includes(name)) return "已經有「" + name + "」了";
    if (state.singers.length >= SINGER_LIMIT) return "點歌人最多 " + SINGER_LIMIT + " 位";
    if (index === undefined) state.singers.push(name);
    else state.singers.splice(index, 0, name);
    save();
    return "";
  }

  // 點歌人列的「＋」：新增一位並直接選起來
  function quickAddSinger(rawName) {
    const name = String(rawName || "").trim();
    singerUi.adding = false;
    if (name) {
      const error = insertSinger(name);
      if (error && !state.singers.includes(name)) toast(error);
      if (state.singers.includes(name)) state.selectedSinger = name;
      save();
    }
    renderSingers();
  }

  function toggleSinger(name) {
    state.selectedSinger = state.selectedSinger === name ? "" : name;
    save();
    renderSingers();
  }

  // 刪除不跳確認，改成可復原
  function removeSinger(name) {
    const index = state.singers.indexOf(name);
    if (index === -1) return;
    const wasSelected = state.selectedSinger === name;
    state.singers.splice(index, 1);
    if (wasSelected) state.selectedSinger = "";
    save();
    renderSingers();
    renderSingerManager();

    // 歌單保留：復原或之後同名加回來都會恢復
    showSingerNote("已刪除「" + name + "」（歌單會保留）", function () {
      if (insertSinger(name, Math.min(index, state.singers.length))) return;
      if (wasSelected) state.selectedSinger = name;
      save();
      renderSingers();
      renderSingerManager();
    });
  }

  // 改名：同步更新選取狀態與已點的歌；成功回傳 true
  function renameSinger(oldName, rawName) {
    const name = String(rawName || "").trim();
    if (!name || name === oldName) return false;
    if (state.singers.includes(name)) {
      showSingerNote("已經有「" + name + "」了");
      return false;
    }
    state.singers[state.singers.indexOf(oldName)] = name;
    if (state.selectedSinger === oldName) state.selectedSinger = name;
    [state.current].concat(state.queue, state.history).forEach(function (song) {
      if (song && song.singer === oldName) song.singer = name;
    });
    Playlists.rename(state.playlists, oldName, name);
    save();
    render();
    showSingerNote("已將「" + oldName + "」改名為「" + name + "」");
    return true;
  }

  // ---------- 管理點歌人（在點歌卡片內展開，不遮住畫面） ----------

  let singerNoteTimer = null;
  let singerUndo = null;

  function isManagerOpen() {
    return !$("singer-panel").hidden;
  }

  function openSingerManager() {
    singerUi.adding = false;
    renderSingerManager();
    hideSingerNote();
    $("singer-panel").hidden = false;
    renderSingers();
    $("singer-new").focus();
  }

  function closeSingerManager() {
    $("singer-panel").hidden = true;
    hideSingerNote();
    renderSingers();
  }

  function toggleSingerManager() {
    if (isManagerOpen()) closeSingerManager();
    else openSingerManager();
  }

  // 可連續新增：新增後輸入框保持焦點，不改變目前選取
  function addSingerFromManager() {
    const input = $("singer-new");
    const name = input.value.trim();
    const error = insertSinger(name);
    if (error) {
      showSingerNote(error);
    } else {
      input.value = "";
      hideSingerNote();
      renderSingers();
      renderSingerManager();
      const list = $("singer-manage-list");
      list.scrollTop = list.scrollHeight;
    }
    input.focus();
  }

  function renderSingerManager() {
    const list = $("singer-manage-list");
    const restoreScroll = keepScroll(list);
    list.replaceChildren();
    state.singers.forEach(function (name) {
      const li = document.createElement("li");
      li.append(renameInput(name));
      if (name === state.selectedSinger) li.append(el("span", "selected-mark", "目前選取"));
      li.append(buttons([button("🗑", "del", name, "刪除 " + name, "danger")]));
      list.append(li);
    });
    restoreScroll();
    $("singer-manage-empty").hidden = state.singers.length > 0;
  }

  function renameInput(name) {
    const input = el("input", "");
    input.type = "text";
    input.maxLength = 12;
    input.value = name;
    input.dataset.name = name;
    input.setAttribute("aria-label", "點歌人名字：" + name);

    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        e.preventDefault(); // 只還原這一格，不要收起管理區塊
        input.value = input.dataset.name;
        input.blur();
      }
    });
    input.addEventListener("change", function () {
      const oldName = input.dataset.name;
      if (renameSinger(oldName, input.value)) {
        input.dataset.name = input.value.trim();
        input.value = input.dataset.name;
        input.setAttribute("aria-label", "點歌人名字：" + input.dataset.name);
      } else {
        input.value = oldName;
      }
    });
    return input;
  }

  function showSingerNote(text, undo) {
    $("singer-note-text").textContent = text;
    singerUndo = undo || null;
    $("singer-undo").hidden = !singerUndo;
    $("singer-note").hidden = false;
    clearTimeout(singerNoteTimer);
    singerNoteTimer = setTimeout(hideSingerNote, undo ? UNDO_TOAST_MS : TOAST_MS);
  }

  function hideSingerNote() {
    $("singer-note").hidden = true;
    singerUndo = null;
  }

  function onSingerUndo() {
    const undo = singerUndo;
    hideSingerNote();
    if (undo) undo();
  }

  function onSingerManageClick(e) {
    const b = e.target.closest("button[data-action='del']");
    if (b) removeSinger(b.dataset.value);
  }

  // ---------- 個人歌單（目前選取的點歌人） ----------

  // owner：目前畫面上是誰的歌單；mode：文字框用途 "import"（貼上匯入）或 "copy"（無法自動複製時讓人手動複製）
  const playlistUi = { owner: "", mode: "" };

  function currentPlaylist() {
    return state.playlists[state.selectedSinger] || [];
  }

  function findInPlaylist(youtubeId) {
    return currentPlaylist().find(function (s) { return s.youtubeId === youtubeId; });
  }

  function renderPlaylist() {
    const name = state.selectedSinger;
    $("playlist-card").hidden = !name;
    if (playlistUi.owner !== name) {
      playlistUi.owner = name;
      closePlaylistBox();
      $("playlist-list").scrollTop = 0;
    }
    if (!name) return;

    const songs = Playlists.sorted(currentPlaylist());
    $("playlist-name").textContent = name;
    $("playlist-count").textContent = String(songs.length);
    const list = $("playlist-list");
    const restoreScroll = keepScroll(list);
    list.replaceChildren();
    songs.forEach(function (s) {
      const li = document.createElement("li");
      li.append(
        songInfo(s.title, s.count ? "點過 " + s.count + " 次" : "匯入的歌"),
        buttons([
          button("點歌", "pl-add", s.youtubeId),
          button("插播", "pl-front", s.youtubeId),
          button("🗑", "pl-del", s.youtubeId, "從歌單移除", "danger"),
        ])
      );
      list.append(li);
    });
    restoreScroll();
    $("playlist-empty").hidden = songs.length > 0;
    $("pl-copy").disabled = songs.length === 0;
    $("pl-clear").disabled = songs.length === 0;
  }

  // 從歌單點歌：唱過的歌不再做點歌前檢查，播放時的錯誤處理會接住失效的影片
  function onPlaylistClick(e) {
    const b = e.target.closest("button[data-action]");
    if (!b) return;
    const song = findInPlaylist(b.dataset.value);
    if (!song) return;
    if (b.dataset.action === "pl-del") removeFromPlaylist(song);
    else addSong(makeSong(song.youtubeId, song.title, state.selectedSinger), b.dataset.action === "pl-front");
  }

  function removeFromPlaylist(song) {
    const name = state.selectedSinger;
    state.playlists[name] = currentPlaylist().filter(function (s) { return s !== song; });
    save();
    renderPlaylist();
    toast("已從「" + name + "」的歌單移除：" + song.title, {
      label: "復原",
      run: function () {
        state.playlists[name] = Playlists.merge(state.playlists[name] || [], [song]).list;
        save();
        renderPlaylist();
      },
    }, UNDO_TOAST_MS);
  }

  // 清空不跳確認，提示附「復原」（只清歌單，不影響點歌人、清單與最近點過）
  function clearPlaylist() {
    const name = state.selectedSinger;
    const songs = currentPlaylist();
    if (!name || !songs.length) return;
    delete state.playlists[name];
    closePlaylistBox();
    save();
    renderPlaylist();
    toast("已清空「" + name + "」的歌單（" + songs.length + " 首）", {
      label: "復原",
      run: function () {
        state.playlists[name] = Playlists.merge(state.playlists[name] || [], songs).list;
        save();
        renderPlaylist();
      },
    }, UNDO_TOAST_MS);
  }

  async function copyPlaylist() {
    const name = state.selectedSinger;
    const text = Playlists.toText(name, currentPlaylist());
    try {
      await navigator.clipboard.writeText(text);
      closePlaylistBox();
      toast("已複製「" + name + "」的歌單，可以貼到 LINE 分享");
    } catch (e) {
      openPlaylistBox("copy", text);
    }
  }

  function openPlaylistBox(mode, text) {
    playlistUi.mode = mode;
    const box = $("pl-text");
    box.value = text || "";
    box.readOnly = mode === "copy";
    $("pl-ok").hidden = mode === "copy";
    $("pl-cancel").textContent = mode === "copy" ? "關閉" : "取消";
    $("pl-box").hidden = false;
    box.focus();
    if (mode === "copy") {
      box.select();
      $("pl-note").textContent = "無法自動複製，已幫你全選，請按 Ctrl+C（手機長按）複製";
    } else {
      updateImportNote();
    }
  }

  function closePlaylistBox() {
    playlistUi.mode = "";
    $("pl-box").hidden = true;
    $("pl-text").value = "";
  }

  function togglePlaylistImport() {
    if (playlistUi.mode === "import") closePlaylistBox();
    else openPlaylistBox("import");
  }

  // 邊打邊預覽：匯入前就知道會加入幾首
  function previewImport() {
    const parsed = Playlists.parseText($("pl-text").value);
    return { parsed: parsed, merged: Playlists.merge(currentPlaylist(), parsed.songs) };
  }

  function updateImportNote() {
    if (playlistUi.mode !== "import") return;
    const p = previewImport();
    const parts = [];
    if (p.merged.added) parts.push("可加入 " + p.merged.added + " 首");
    if (p.merged.duplicated) parts.push(p.merged.duplicated + " 首已在歌單裡");
    if (p.parsed.bad) parts.push(p.parsed.bad + " 行看不懂（需要 YouTube 網址）");
    $("pl-note").textContent = parts.length ? parts.join("、") : "每行一個 YouTube 網址，網址後面可以接歌名；同一首不會重複加入";
    $("pl-ok").disabled = p.merged.added === 0;
    $("pl-ok").textContent = p.merged.added ? "加入 " + p.merged.added + " 首" : "加入";
  }

  function confirmImport() {
    const p = previewImport();
    if (!p.merged.added) return;
    state.playlists[state.selectedSinger] = p.merged.list;
    save();
    closePlaylistBox();
    renderPlaylist();
    toast("已加入 " + p.merged.added + " 首到「" + state.selectedSinger + "」的歌單");
    fillMissingTitles();
  }

  // 只有網址沒有歌名的歌：背景一首一首用 oEmbed 補標題（每支影片只試一次）
  const titleTried = new Set();
  let titleFilling = false;

  function findUntitled() {
    for (const name of Object.keys(state.playlists)) {
      const song = state.playlists[name].find(function (s) {
        return s.title === s.youtubeId && !titleTried.has(s.youtubeId);
      });
      if (song) return song.youtubeId;
    }
    return null;
  }

  async function fillMissingTitles() {
    if (titleFilling) return;
    titleFilling = true;
    try {
      let id;
      while ((id = findUntitled())) {
        titleTried.add(id);
        const info = await fetchOEmbed(id);
        if (info.status !== "ok" || !info.title) continue;
        const title = cleanTitle(info.title);
        Object.keys(state.playlists).forEach(function (name) {
          state.playlists[name].forEach(function (s) {
            if (s.youtubeId === id && s.title === id) s.title = title;
          });
        });
        save();
        renderPlaylist();
      }
    } finally {
      titleFilling = false;
    }
  }

  // ---------- 全部歌單備份（JSON 檔，放在管理點歌人區塊） ----------

  const BACKUP_MAX_BYTES = 2 * 1024 * 1024;

  function countSongs(singers, playlists) {
    return singers.reduce(function (sum, name) { return sum + (playlists[name] || []).length; }, 0);
  }

  function exportBackup() {
    const data = Playlists.toBackup(state.singers, state.playlists);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
    a.href = url;
    a.download = "卡拉OK歌單備份-" + stamp + ".json";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    showSingerNote("已匯出 " + state.singers.length + " 位點歌人、共 " + countSongs(state.singers, state.playlists) + " 首");
  }

  function importBackup(file) {
    $("backup-file").value = ""; // 同一個檔案可以再選一次
    if (!file) return;
    if (file.size > BACKUP_MAX_BYTES) {
      showSingerNote("檔案太大，不像是歌單備份檔");
      return;
    }
    const reader = new FileReader();
    reader.onload = function () { applyBackup(Playlists.parseBackup(String(reader.result))); };
    reader.onerror = function () { showSingerNote("讀不到這個檔案"); };
    reader.readAsText(file);
  }

  // 合併匯入：新的點歌人加進來，同名的歌單合併，不會覆蓋或刪掉現有資料
  function applyBackup(backup) {
    if (!backup) {
      showSingerNote("這不是點歌系統的歌單備份檔");
      return;
    }
    if (!backup.singers.length) {
      showSingerNote("備份檔裡沒有點歌人");
      return;
    }
    const message = "備份檔內有 " + backup.singers.length + " 位點歌人、共 " +
      countSongs(backup.singers, backup.playlists) + " 首歌。\n" +
      "同名的點歌人會合併歌單，不會覆蓋現有資料。\n要匯入嗎？";
    if (!confirm(message)) return;

    let added = 0;
    let skipped = 0;
    backup.singers.forEach(function (name) {
      if (!state.singers.includes(name)) {
        if (insertSinger(name)) {
          skipped++; // 點歌人已達上限
          return;
        }
        added++;
      }
      state.playlists[name] = Playlists.merge(state.playlists[name] || [], backup.playlists[name] || []).list;
    });
    save();
    render();
    renderSingerManager();
    showSingerNote("匯入完成：新增 " + added + " 位點歌人" +
      (skipped ? "；已達 " + SINGER_LIMIT + " 位上限，" + skipped + " 位沒有匯入" : ""));
    fillMissingTitles();
  }

  // ---------- 清除這台電腦的所有資料（localStorage） ----------

  // 會跳確認並建議先匯出備份；清除後約 6 秒內可復原（資料還留在記憶體裡）
  function resetAllData() {
    const message = "確定要清除這台電腦上的所有點歌資料嗎？\n" +
      "包含：現正播放、已點歌曲、最近點過、點歌人、所有人的歌單。\n\n" +
      "建議先按「⬇ 匯出」備份歌單，之後才能匯入回來。";
    if (!confirm(message)) return;

    const snapshot = {
      current: state.current, queue: state.queue, history: state.history,
      singers: state.singers, selectedSinger: state.selectedSinger, playlists: state.playlists,
    };
    endTransition();
    Player.stop();
    Object.assign(state, {
      current: null, queue: [], history: [], singers: [], selectedSinger: "", playlists: Playlists.empty(),
    });
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* 忽略 */ }
    render();
    renderSingerManager();

    showSingerNote("已清除這台電腦上的所有點歌資料", function () {
      Object.assign(state, snapshot);
      state.started = false; // 現正播放的歌只顯示封面，按「開始播放」再唱
      save();
      if (state.current) Player.cue(state.current.youtubeId);
      render();
      renderSingerManager();
    });
  }

  // ---------- 播放 ----------

  function advance() {
    endTransition();
    state.current = state.queue.shift() || null;
    save();
    playCurrent();
    render();
  }

  // ---------- 轉場：一首播完，倒數幾秒再播下一首 ----------

  function onSongEnded() {
    if (!state.queue.length) {
      advance(); // 沒有下一首就直接回到待機
      return;
    }
    transition.ended = state.current;
    state.current = null; // 重新整理時不會把剛唱完的歌當成現正播放
    save();

    transition.active = true;
    transition.paused = false;
    transition.remaining = TRANSITION_SECONDS;
    transition.cuedId = null; // renderTransition 會讓播放器先顯示下一首的封面
    clearInterval(transition.timer);
    transition.timer = setInterval(tickTransition, 1000);
    render();
  }

  function tickTransition() {
    if (transition.paused) return;
    transition.remaining -= 1;
    if (transition.remaining <= 0) advance();
    else renderNow();
  }

  function endTransition() {
    if (!transition.active) return;
    clearInterval(transition.timer);
    transition.active = false;
    transition.paused = false;
    transition.ended = null;
    $("transition-screen").hidden = true;
    $("pause-label").textContent = "⏸ 暫停";
  }

  function playCurrent(startSeconds) {
    if (state.current) Player.play(state.current.youtubeId, startSeconds);
    else Player.stop();
  }

  function start() {
    state.started = true;
    if (state.current) playCurrent();
    else if (state.queue.length) advance();
    else toast("清單是空的，先點歌吧！");
    render();
  }

  // 切歌：正在唱的歌要先確認（同時暫停）；倒數中＝立即開始，不用確認
  function skip() {
    if (transition.active) {
      advance();
      return;
    }
    if (state.current && state.started) {
      askConfirm("btn-skip", "n", "確定要切歌嗎？", "切歌", doSkip);
      return;
    }
    doSkip();
  }

  // 真正切歌，並提供「復原」：回到被切掉的歌、從原本的位置繼續
  function doSkip() {
    if (!state.current && !state.queue.length) return;
    const skipped = state.current;
    const position = Player.currentTime();
    state.started = true;
    advance();
    if (!skipped) return;

    const next = state.current;
    toast("已切歌：" + skipped.title, {
      label: "復原",
      run: function () {
        if (state.current !== next) return; // 之後又換過歌，就不復原
        if (next) state.queue.unshift(next);
        state.current = skipped;
        save();
        playCurrent(Math.max(0, position - 2));
        render();
      },
    }, UNDO_TOAST_MS);
  }

  function restart() {
    if (transition.active) {
      // 倒數中按重唱＝剛唱完的那首再唱一次
      const song = transition.ended;
      endTransition();
      state.current = song;
      save();
      playCurrent();
      render();
      return;
    }
    if (!state.current) return;
    if (!state.started) {
      start();
      return;
    }
    askConfirm("btn-restart", "r", "確定要重唱嗎？", "從頭再唱", function () {
      Player.restart();
    });
  }

  // ---------- 切歌／重唱確認：出現在按鈕下方，開啟時暫停，取消就接著播 ----------

  const confirmUi = { open: false, action: null, key: "", wasPlaying: false, anchor: null };

  function askConfirm(anchorId, key, title, okLabel, action) {
    if (confirmUi.open) {
      if (confirmUi.anchor === $(anchorId)) return; // 同一個按鈕再按一次，維持開著
      closeConfirm(false);
    }
    confirmUi.wasPlaying = Player.isPlaying();
    Player.pause();
    confirmUi.open = true;
    confirmUi.action = action;
    confirmUi.key = key;
    confirmUi.anchor = $(anchorId);

    $("confirm-title").textContent = title;
    setText("confirm-song", state.current ? state.current.title : "", true);
    $("confirm-ok-label").textContent = okLabel;
    $("confirm-pop").hidden = false;
    positionConfirm();
    $("confirm-ok").focus();
  }

  // 對齊按鈕右下方，並保持在視窗內
  function positionConfirm() {
    const pop = $("confirm-pop");
    const r = confirmUi.anchor.getBoundingClientRect();
    const width = pop.offsetWidth;
    const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    pop.style.left = left + "px";
    pop.style.top = r.bottom + 8 + "px";
  }

  function closeConfirm(confirmed) {
    if (!confirmUi.open) return;
    const action = confirmUi.action;
    const wasPlaying = confirmUi.wasPlaying;
    confirmUi.open = false;
    confirmUi.action = null;
    confirmUi.anchor = null;
    $("confirm-pop").hidden = true;
    if (confirmed) action();
    else if (wasPlaying) Player.resume();
  }

  // 點確認框以外的地方＝取消（觸發它的按鈕除外，避免關了又馬上打開）
  function onDocumentPointerDown(e) {
    if (!confirmUi.open) return;
    if ($("confirm-pop").contains(e.target)) return;
    if (confirmUi.anchor && confirmUi.anchor.contains(e.target)) return;
    closeConfirm(false);
  }

  // 確認框開著時：Enter 或再按一次同一個快捷鍵＝確定，Esc＝取消，其他快捷鍵不作用
  function onConfirmKey(e) {
    const key = e.key.toLowerCase();
    if (e.key === "Enter" || (key === confirmUi.key && !e.repeat)) {
      e.preventDefault();
      closeConfirm(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeConfirm(false);
    } else if (e.key === " ") {
      e.preventDefault();
    }
  }

  function togglePause() {
    if (transition.active) {
      transition.paused = !transition.paused; // 倒數中按暫停＝停住倒數
      renderNow();
      return;
    }
    if (!state.current) return;
    if (!state.started) start();
    else Player.togglePause();
  }

  function onPlayerReady() {
    if (!state.current) return;
    if (state.started) playCurrent();
    else Player.cue(state.current.youtubeId);
  }

  function onPlayerStateChange(playerState) {
    // 使用者直接點了播放器上的播放鍵，也算開始
    if (playerState === YT.PlayerState.PLAYING && !state.started) {
      state.started = true;
      render();
    }
    if (transition.active) return; // 倒數中的按鈕文字由 renderNow 控制
    $("pause-label").textContent = playerState === YT.PlayerState.PAUSED ? "▶ 繼續" : "⏸ 暫停";
  }

  function onPlayerError(code) {
    const song = state.current;
    if (!song) return;
    toast("「" + song.title + "」" + playErrorText(code) + "，" + ERROR_SKIP_DELAY / 1000 + " 秒後跳下一首");
    setTimeout(function () {
      if (state.current === song) advance();
    }, ERROR_SKIP_DELAY);
  }

  function playErrorText(code) {
    if (code === 101 || code === 150) return "不允許嵌入播放";
    if (code === 100) return "找不到影片";
    if (code === 2) return "影片 ID 無效";
    return "無法播放（錯誤 " + code + "）";
  }

  // ---------- 點歌前檢查 ----------

  let inputTimer = null;

  function onUrlInput() {
    clearTimeout(inputTimer);
    inputTimer = setTimeout(runCheck, 300);
  }

  async function runCheck() {
    const text = $("url-input").value.trim();
    const seq = ++check.seq;
    check.id = null;
    check.ok = false;
    check.title = "";
    setAddEnabled(false);

    if (!text) {
      setStatus("", "");
      Checker.cancel();
      return;
    }

    const id = parseYouTubeId(text);
    if (!id) {
      setStatus("error", "看不懂這個網址，請貼 YouTube 影片連結");
      Checker.cancel();
      return;
    }

    // 第一層：oEmbed
    setStatus("pending", "檢查中…");
    const info = await fetchOEmbed(id);
    if (seq !== check.seq) return;
    if (info.status === "notfound") {
      setStatus("error", "❌ 找不到這支影片（可能已刪除或設為私人）");
      return;
    }
    if (info.status === "noembed") {
      setStatus("error", "❌ 此影片不允許嵌入播放，請換一個版本");
      return;
    }

    // 第二層：靜音試播（YouTube 連不上就略過）
    let result = "unknown";
    let fallbackTitle = "";
    if (!ytApiFailed) {
      setStatus("pending", "試播檢查中…");
      const slowTimer = setTimeout(function () {
        if (seq === check.seq) setStatus("pending", "還在試播…（可能正在播廣告，最多等 15 秒）");
      }, SLOW_CHECK_MS);
      const res = await Checker.check(id);
      clearTimeout(slowTimer);
      if (seq !== check.seq || res.result === "cancelled") return;

      if (res.result === "blocked") {
        setStatus("error", "❌ 此影片不允許嵌入播放，請換一個版本");
        return;
      }
      if (res.result === "notfound") {
        setStatus("error", "❌ 找不到這支影片");
        return;
      }
      result = res.result;
      fallbackTitle = res.title;
    }

    check.id = id;
    check.ok = true;
    check.title = cleanTitle(info.title || fallbackTitle) || id;

    const dup = duplicateNote(id);
    if (result === "ok" && !dup) {
      setStatus("ok", "✅ 可以播放：" + check.title);
    } else if (result === "ok") {
      setStatus("warn", "✅ 可以播放：" + check.title + "（⚠️ " + dup + "）");
    } else {
      setStatus("warn", "⚠️ 無法確認能否播放，仍可點歌：" + check.title + (dup ? "（" + dup + "）" : ""));
    }
    setAddEnabled(true);
  }

  function submitSong(toFront) {
    if (!check.ok) return;
    lastClipboardId = check.id; // 點過的網址就算還在剪貼簿，切回來也不再自動貼上
    addSong(makeSong(check.id, check.title, state.selectedSinger), toFront);
    resetAddForm();
    $("yt-keyword").value = "";
  }

  function resetAddForm() {
    $("url-input").value = "";
    check.seq++;
    check.id = null;
    check.ok = false;
    check.title = "";
    Checker.cancel();
    setStatus("", "");
    setAddEnabled(false);
    $("url-input").focus();
  }

  function fillUrl(text) {
    $("url-input").value = text.trim();
    clearTimeout(inputTimer);
    runCheck();
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast("剪貼簿是空的");
        return;
      }
      lastClipboardId = parseYouTubeId(text);
      fillUrl(text);
      if (!autoPasteHinted) {
        autoPasteHinted = true;
        toast("之後從 YouTube 複製網址切回來，會自動貼上");
      }
    } catch (e) {
      toast("無法讀取剪貼簿，請在網址框手動貼上");
      $("url-input").focus();
    }
  }

  // 從 YouTube 分頁切回來時，剪貼簿裡若有新的 YouTube 網址就自動貼上並檢查。
  // 只在已授權剪貼簿時才做（第一次按「📋 貼上」會詢問），不會主動跳出權限詢問。
  let lastClipboardId = null;
  let autoPasteHinted = false;

  async function autoPasteOnReturn() {
    if ($("url-input").value.trim() || document.body.classList.contains("side-collapsed")) return;
    try {
      const permission = await navigator.permissions.query({ name: "clipboard-read" });
      if (permission.state !== "granted") return;
      const text = await navigator.clipboard.readText();
      const id = parseYouTubeId(text);
      if (!id || id === lastClipboardId) return;
      lastClipboardId = id;
      fillUrl(text);
    } catch (e) { /* 瀏覽器不支援就算了，手動貼上即可 */ }
  }

  function setStatus(kind, text) {
    const box = $("check-status");
    box.className = "status" + (kind ? " " + kind : "");
    box.textContent = text;
    box.title = text; // 最多顯示兩行，完整內容放在提示裡
  }

  function setAddEnabled(enabled) {
    $("btn-add").disabled = !enabled;
    $("btn-insert").disabled = !enabled;
  }

  function openYouTubeSearch() {
    const keyword = $("yt-keyword").value.trim();
    if (!keyword) {
      toast("先輸入歌名或歌手");
      $("yt-keyword").focus();
      return;
    }
    const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(keyword + " KTV");
    // 固定用同一個分頁搜尋，不會越開越多
    const tab = window.open(url, "karaoke-youtube");
    if (tab) {
      try { tab.opener = null; } catch (e) { /* 忽略 */ }
    }
  }

  // ---------- 右欄收合 ----------

  function toggleSide() {
    const collapsed = document.body.classList.toggle("side-collapsed");
    const btn = $("btn-toggle-side");
    btn.textContent = collapsed ? "⇤" : "⇥";
    btn.setAttribute("aria-expanded", String(!collapsed));

    // 收起時預覽看不見，進行中的檢查作廢；展開後重新檢查
    if (collapsed) {
      check.seq++;
      Checker.cancel();
      setAddEnabled(false);
      setStatus("", "");
    } else if ($("url-input").value.trim()) {
      runCheck();
    }
  }

  // ---------- 畫面 ----------

  function render() {
    renderNow();
    renderQueue();
    renderHistory();
    renderSingers();
  }

  function renderNow() {
    if (transition.active) {
      renderTransition();
      return;
    }
    const song = state.current;
    const next = state.queue[0];
    document.body.classList.remove("transitioning");
    $("transition-screen").hidden = true; // 下一首開始播之前一定先移除，不遮住播放中的影片
    document.body.classList.toggle("idle", !song);
    $("now-label").textContent = "現正播放";
    setText("now-title", song ? song.title : "請點歌", true);
    setText("now-singer", song ? song.singer : "");
    setText("next-title", next ? next.title : "—", true);
    setText("next-singer", next ? next.singer : "");
    $("skip-label").textContent = "⏭ 切歌";
    $("btn-start").hidden = state.started;
  }

  // 倒數中：頁首主行顯示「即將開始的歌＋秒數」，下一首行往後挪一首
  function renderTransition() {
    const coming = state.queue[0];
    const after = state.queue[1];
    if (!coming) {
      advance(); // 倒數中清單被清空或刪光，直接回到待機
      return;
    }
    // 倒數中有人插播，播放器封面跟著換成新的下一首
    if (transition.cuedId !== coming.youtubeId) {
      transition.cuedId = coming.youtubeId;
      Player.cue(coming.youtubeId);
    }
    document.body.classList.remove("idle");
    document.body.classList.add("transitioning");
    $("now-label").textContent = transition.paused
      ? "倒數暫停"
      : transition.remaining + " 秒後開始";
    setText("now-title", coming.title, true);
    setText("now-singer", coming.singer);
    setText("next-title", after ? after.title : "—", true);
    setText("next-singer", after ? after.singer : "");
    $("pause-label").textContent = transition.paused ? "▶ 繼續倒數" : "⏸ 暫停倒數";
    $("skip-label").textContent = "⏭ 立即開始";
    $("btn-start").hidden = true;
    renderTransitionScreen(coming);
  }

  // 播放器上的轉場畫面：下一首歌名、點歌人、倒數圓環
  const RING_LENGTH = 282.74; // 圓環周長 2πr，r = 45，與 CSS 一致

  function renderTransitionScreen(coming) {
    const screen = $("transition-screen");
    const firstShow = screen.hidden;
    screen.hidden = false;
    screen.classList.toggle("paused", transition.paused);

    setText("ts-title", coming.title, true);
    $("ts-singer").textContent = coming.singer ? "🎤 " + coming.singer + " 請準備" : "";
    $("ts-seconds").textContent = transition.paused ? "⏸" : String(transition.remaining);
    $("ts-pause").textContent = transition.paused ? "▶ 繼續倒數" : "⏸ 暫停倒數";

    // 圓環隨倒數縮短；剛出現時直接從滿圈開始，不要有動畫
    const ring = $("ts-ring");
    const offset = RING_LENGTH * (1 - transition.remaining / TRANSITION_SECONDS);
    if (firstShow) {
      ring.style.transition = "none";
      ring.style.strokeDashoffset = "0";
      ring.getBoundingClientRect(); // 先套用起始狀態
      ring.style.transition = "";
    }
    ring.style.strokeDashoffset = String(offset);
  }
  // 長標題在頁首會被截斷，滑鼠移上去可看完整標題
  function setText(id, text, withTooltip) {
    const node = $(id);
    node.textContent = text;
    if (withTooltip) node.title = text;
  }

  function renderQueue() {
    const list = $("queue-list");
    const restoreScroll = keepScroll(list);
    list.replaceChildren();
    state.queue.forEach(function (song, i) {
      const li = document.createElement("li");
      li.append(
        el("span", "idx", String(i + 1)),
        songInfo(song.title, song.singer),
        buttons([button("插播", "front", i), button("✕", "remove", i, "刪除", "danger")])
      );
      li.querySelector('[data-action="front"]').disabled = i === 0;
      list.append(li);
    });
    restoreScroll();
    $("queue-count").textContent = String(state.queue.length);
    $("queue-empty").hidden = state.queue.length > 0;
    $("btn-clear").disabled = state.queue.length === 0;
  }

  function renderHistory() {
    const list = $("history-list");
    const restoreScroll = keepScroll(list);
    list.replaceChildren();
    state.history.forEach(function (h) {
      const li = document.createElement("li");
      li.append(songInfo(h.title, h.singer), buttons([
        button("插播", "hist-insert", h.youtubeId),
        button("✕", "hist-remove", h.youtubeId, "刪除紀錄", "danger"),
      ]));
      list.append(li);
    });
    restoreScroll();
    $("history-empty").hidden = state.history.length > 0;
    $("btn-clear-history").disabled = state.history.length === 0;
  }

  // 一行：名字（可橫向捲動、點了選取）…  固定在右邊的 [＋] [⚙]
  function renderSingers() {
    const box = $("singer-chips");
    const tools = $("singer-tools");
    const restoreScroll = keepScroll(box);
    box.replaceChildren();
    tools.replaceChildren();

    state.singers.forEach(function (name) {
      const pick = chip(name, "pick", name);
      pick.setAttribute("aria-pressed", String(name === state.selectedSinger));
      box.append(pick);
    });
    restoreScroll(); // 點右邊的名字後不會被捲回最左邊

    if (singerUi.adding) {
      tools.append(singerInput());
    } else {
      const add = chip(state.singers.length ? "＋" : "＋ 新增點歌人", "add", "", "tool");
      add.setAttribute("aria-label", "新增點歌人");
      tools.append(add);
      // 沒有點歌人時也要顯示：新電腦要從這裡匯入歌單備份
      const manage = chip("⚙", "manage", "", "tool");
      manage.title = "管理點歌人（改名、刪除、一次新增多位、歌單備份）";
      manage.setAttribute("aria-label", "管理點歌人");
      manage.setAttribute("aria-expanded", String(isManagerOpen()));
      tools.append(manage);
    }

    // 點歌按鈕帶上點歌人，送出前一眼確認是不是自己
    $("btn-add").textContent = state.selectedSinger ? "點歌・" + state.selectedSinger : "點歌";
    renderPlaylist(); // 歌單跟著目前選取的點歌人
  }

  // 重繪清單前記下捲動位置，回傳還原用的函式，避免重繪後跳回頂端
  function keepScroll(node) {
    const top = node.scrollTop;
    const left = node.scrollLeft;
    return function () {
      node.scrollTop = top;
      node.scrollLeft = left;
    };
  }

  // 點歌人列沒有可見捲軸：滑鼠滾輪上下滾動時改成左右捲動
  function onChipsWheel(e) {
    const box = e.currentTarget;
    if (box.scrollWidth <= box.clientWidth) return;
    if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // 觸控板本來就能左右滑
    e.preventDefault();
    box.scrollLeft += e.deltaY;
  }

  function chip(text, action, value, extraClass) {
    const b = el("button", "chip" + (extraClass ? " " + extraClass : ""), text);
    b.type = "button";
    b.dataset.action = action;
    b.dataset.value = value;
    return b;
  }

  function singerInput() {
    const input = el("input", "chip-input");
    input.type = "text";
    input.maxLength = 12;
    input.placeholder = "名字";
    input.setAttribute("aria-label", "新增點歌人");
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault(); // 不要觸發點歌表單送出
        quickAddSinger(input.value);
      } else if (e.key === "Escape") {
        quickAddSinger("");
      }
    });
    // 點到別處：有打字就新增，沒打就取消
    input.addEventListener("blur", function () {
      if (singerUi.adding) quickAddSinger(input.value);
    });
    setTimeout(function () { input.focus(); }, 0);
    return input;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function songInfo(title, singer) {
    const info = el("div", "info");
    info.append(el("div", "title", title));
    if (singer) info.append(el("div", "singer", singer));
    return info;
  }

  function buttons(list) {
    const wrap = el("div", "btns");
    wrap.append.apply(wrap, list);
    return wrap;
  }

  function button(text, action, value, label, extraClass) {
    const b = el("button", "btn small" + (extraClass ? " " + extraClass : ""), text);
    b.type = "button";
    b.dataset.action = action;
    b.dataset.value = String(value);
    if (label) b.setAttribute("aria-label", label);
    return b;
  }

  // 提示訊息；action 可帶一個按鈕 { label, run }
  let toastTimer = null;
  let toastAction = null;

  function toast(message, action, duration) {
    $("toast-text").textContent = message;
    toastAction = action || null;
    const btn = $("toast-action");
    btn.hidden = !toastAction;
    if (toastAction) btn.textContent = toastAction.label;
    $("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, duration || TOAST_MS);
  }

  function hideToast() {
    $("toast").hidden = true;
    toastAction = null;
  }

  function onToastAction() {
    const action = toastAction;
    hideToast();
    if (action) action.run();
  }

  // ---------- 快捷鍵：空白鍵暫停、N 切歌、R 重唱 ----------

  function isTyping(target) {
    return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }

  function onKeyDown(e) {
    if (confirmUi.open) {
      onConfirmKey(e);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === " ") {
      e.preventDefault(); // 不捲動頁面，也不觸發目前聚焦的按鈕
      if (!e.repeat) togglePause();
    } else if (key === "n" && !e.repeat) {
      skip();
    } else if (key === "r" && !e.repeat) {
      restart();
    }
  }

  // 按鈕在放開空白鍵時才觸發，這裡一併擋掉，避免剛按過的「切歌」被空白鍵再按一次
  function onKeyUp(e) {
    if (e.key === " " && !isTyping(e.target)) e.preventDefault();
  }

  // ---------- 多分頁偵測 ----------

  function watchOtherTabs() {
    if (!("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel("karaoke-song-request");
    channel.onmessage = function (e) {
      if (e.data === "hello") channel.postMessage("here");
      if (e.data === "hello" || e.data === "here") $("tab-notice").hidden = false;
    };
    channel.postMessage("hello");
  }

  // ---------- 事件 ----------

  function onQueueClick(e) {
    const b = e.target.closest("button[data-action]");
    if (!b) return;
    const index = Number(b.dataset.value);
    if (b.dataset.action === "front") moveToFront(index);
    else if (b.dataset.action === "remove") removeSong(index);
  }

  function onHistoryClick(e) {
    const b = e.target.closest("button[data-action]");
    if (!b) return;
    if (b.dataset.action === "hist-remove") {
      removeHistory(b.dataset.value);
      return;
    }
    const h = state.history.find((x) => x.youtubeId === b.dataset.value);
    if (h) addSong(makeSong(h.youtubeId, h.title, h.singer), true);
  }

  function onSingerClick(e) {
    const b = e.target.closest("button[data-action]");
    if (!b) return;
    const action = b.dataset.action;
    if (action === "pick") toggleSinger(b.dataset.value);
    else if (action === "manage") toggleSingerManager();
    else if (action === "add") {
      singerUi.adding = true;
      renderSingers();
    }
  }

  function bindEvents() {
    $("btn-start").addEventListener("click", start);
    $("btn-pause").addEventListener("click", togglePause);
    $("btn-skip").addEventListener("click", skip);
    $("btn-restart").addEventListener("click", restart);
    $("ts-start").addEventListener("click", skip); // 倒數中的 skip＝立即開始
    $("ts-pause").addEventListener("click", togglePause);
    $("confirm-ok").addEventListener("click", function () { closeConfirm(true); });
    $("confirm-cancel").addEventListener("click", function () { closeConfirm(false); });
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("resize", function () {
      if (confirmUi.open) positionConfirm();
    });
    $("btn-toggle-side").addEventListener("click", toggleSide);

    $("url-input").addEventListener("input", onUrlInput);
    $("add-form").addEventListener("submit", function (e) {
      e.preventDefault();
      submitSong(false);
    });
    $("btn-insert").addEventListener("click", function () { submitSong(true); });

    if (navigator.clipboard && navigator.clipboard.readText) {
      $("btn-paste").hidden = false;
      $("btn-paste").addEventListener("click", pasteFromClipboard);
    }

    $("singer-row").addEventListener("click", onSingerClick);
    $("singer-chips").addEventListener("wheel", onChipsWheel, { passive: false });
    $("singer-panel-close").addEventListener("click", closeSingerManager);
    $("singer-new-btn").addEventListener("click", addSingerFromManager);
    $("singer-new").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        addSingerFromManager();
      }
    });
    $("singer-manage-list").addEventListener("click", onSingerManageClick);
    $("singer-undo").addEventListener("click", onSingerUndo);
    // 在管理區塊內按 Esc 收起（改名欄位的 Esc 只還原該格，已在欄位內處理）
    $("singer-panel").addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !e.defaultPrevented) closeSingerManager();
    });

    $("btn-yt-search").addEventListener("click", openYouTubeSearch);
    $("yt-keyword").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        openYouTubeSearch();
      }
    });

    $("playlist-list").addEventListener("click", onPlaylistClick);
    $("pl-copy").addEventListener("click", copyPlaylist);
    $("pl-import").addEventListener("click", togglePlaylistImport);
    $("pl-clear").addEventListener("click", clearPlaylist);
    $("pl-text").addEventListener("input", updateImportNote);
    $("pl-ok").addEventListener("click", confirmImport);
    $("pl-cancel").addEventListener("click", closePlaylistBox);
    $("backup-export").addEventListener("click", exportBackup);
    $("reset-all").addEventListener("click", resetAllData);
    $("backup-import").addEventListener("click", function () { $("backup-file").click(); });
    $("backup-file").addEventListener("change", function (e) { importBackup(e.target.files[0]); });

    $("btn-clear").addEventListener("click", clearQueue);
    $("queue-list").addEventListener("click", onQueueClick);
    $("history-list").addEventListener("click", onHistoryClick);
    $("btn-clear-history").addEventListener("click", clearHistory);
    $("toast-action").addEventListener("click", onToastAction);

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("focus", autoPasteOnReturn);
  }

  // ---------- 啟動 ----------

  load();
  bindEvents();
  render();
  watchOtherTabs();
  fillMissingTitles();

  whenYouTubeFailed(function () { $("yt-notice").hidden = false; });
  whenYouTubeReady(function () { $("yt-notice").hidden = true; });

  Player.init("main-player", {
    onReady: onPlayerReady,
    onStateChange: onPlayerStateChange,
    onEnded: onSongEnded,
    onError: onPlayerError,
  });
  Checker.init("preview-player");
})();
