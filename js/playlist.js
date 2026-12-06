// 個人歌單：資料整理、排序、合併，以及匯出／匯入格式（只處理資料，不碰畫面）
// 歌單格式：{ "小明": [ { youtubeId, title, count, lastAt } ] }
//   count：用這個名字點過幾次（0＝匯入但還沒唱過）；lastAt：最後點歌時間（毫秒，0＝沒有）
// 物件一律用 Object.create(null)，避免名字剛好叫 "__proto__" 之類的出問題

const Playlists = (function () {
  const SONG_LIMIT = 300; // 每人最多幾首，超過時移除最久沒點的
  const NAME_MAX = 12;
  const TITLE_MAX = 200;
  const COUNT_MAX = 9999;
  const BACKUP_APP = "karaoke-song-request";
  const BACKUP_VERSION = 1;

  function empty() {
    return Object.create(null);
  }

  // 不合格的歌回傳 null（匯入的資料不可信任，每個欄位都要檢查）
  function cleanSong(x) {
    if (!x || typeof x.youtubeId !== "string" || !YT_ID_RE.test(x.youtubeId)) return null;
    const title = typeof x.title === "string" && x.title.trim() ? x.title.trim().slice(0, TITLE_MAX) : x.youtubeId;
    const count = Number.isInteger(x.count) && x.count > 0 ? Math.min(x.count, COUNT_MAX) : 0;
    const lastAt = Number.isFinite(x.lastAt) && x.lastAt > 0 ? x.lastAt : 0;
    return { youtubeId: x.youtubeId, title: title, count: count, lastAt: lastAt };
  }

  function cleanName(x) {
    return typeof x === "string" ? x.trim().slice(0, NAME_MAX) : "";
  }

  // 讀取保存或匯入的整份歌單
  function cleanAll(raw) {
    const result = empty();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
    Object.keys(raw).forEach(function (key) {
      const name = cleanName(key);
      if (!name || !Array.isArray(raw[key])) return;
      result[name] = merge(result[name] || [], raw[key].map(cleanSong).filter(Boolean)).list;
    });
    return result;
  }

  // 合併（不改動傳入的陣列）：同一支影片只留一筆，次數取較大者（同一份備份匯入兩次不會灌水）
  function merge(list, songs) {
    const result = list.map(function (s) { return Object.assign({}, s); });
    let added = 0;
    let duplicated = 0;
    songs.forEach(function (song) {
      const old = result.find(function (s) { return s.youtubeId === song.youtubeId; });
      if (!old) {
        result.push(Object.assign({}, song));
        added++;
        return;
      }
      duplicated++;
      old.count = Math.max(old.count, song.count);
      old.lastAt = Math.max(old.lastAt, song.lastAt);
      if (old.title === old.youtubeId && song.title !== song.youtubeId) old.title = song.title;
    });
    return { list: trim(result), added: added, duplicated: duplicated };
  }

  function trim(list) {
    if (list.length <= SONG_LIMIT) return list;
    return list.slice().sort(function (a, b) { return b.lastAt - a.lastAt; }).slice(0, SONG_LIMIT);
  }

  // 用某人的名義點歌時記一筆
  function record(playlists, singer, song) {
    if (!singer) return;
    const list = playlists[singer] || [];
    const old = list.find(function (s) { return s.youtubeId === song.youtubeId; });
    if (old) {
      old.count = Math.min(old.count + 1, COUNT_MAX);
      old.lastAt = Date.now();
      if (song.title) old.title = song.title;
    } else {
      list.push({ youtubeId: song.youtubeId, title: song.title || song.youtubeId, count: 1, lastAt: Date.now() });
    }
    playlists[singer] = trim(list);
  }

  // 改名：歌單跟著搬；新名字原本就有歌單（例如刪除過的同名點歌人）就合併
  function rename(playlists, oldName, newName) {
    if (!playlists[oldName]) return;
    playlists[newName] = merge(playlists[newName] || [], playlists[oldName]).list;
    delete playlists[oldName];
  }

  // 常唱的在前，次數一樣就最近點的在前
  function sorted(list) {
    return list.slice().sort(function (a, b) { return b.count - a.count || b.lastAt - a.lastAt; });
  }

  // ---------- 單人歌單：純文字（一行一首，可直接貼到 LINE） ----------

  function toText(singer, list) {
    const lines = ["# " + singer + " 的歌單（" + list.length + " 首）"];
    sorted(list).forEach(function (s) {
      lines.push("https://youtu.be/" + s.youtubeId + (s.title !== s.youtubeId ? " " + s.title : ""));
    });
    return lines.join("\n");
  }

  // 每行一首：找行內的 YouTube 網址，網址後（或前）的文字當歌名。空行與 # 開頭略過
  // 只認網址、不認單獨的影片 ID：剛好 11 個字母的英文歌名（例如 Celebration）會被誤認
  // 回傳 { songs, bad }，bad 是看不懂的行數
  function parseText(text) {
    const songs = [];
    let bad = 0;
    String(text || "").split(/\r?\n/).forEach(function (raw) {
      const line = raw.trim();
      if (!line || line[0] === "#") return;
      let id = null;
      let title = "";
      const tokens = line.split(/\s+/);
      const i = tokens.findIndex(function (t) { return /youtu/i.test(t) && parseYouTubeId(t); });
      if (i !== -1) {
        id = parseYouTubeId(tokens[i]);
        title = tokens.slice(i + 1).join(" ") || tokens.slice(0, i).join(" ");
      }
      if (!id) {
        bad++;
        return;
      }
      songs.push(cleanSong({ youtubeId: id, title: title.replace(/^[-|｜:：]+\s*/, ""), count: 0, lastAt: 0 }));
    });
    return { songs: songs, bad: bad };
  }

  // ---------- 全部歌單：JSON 備份檔 ----------

  function toBackup(singers, playlists) {
    return {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      singers: singers.slice(),
      playlists: Object.fromEntries(singers.map(function (name) { return [name, playlists[name] || []]; })),
    };
  }

  // 成功回傳 { singers, playlists }；不是本系統的備份檔回傳 null
  function parseBackup(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return null;
    }
    if (!data || data.app !== BACKUP_APP || data.version !== BACKUP_VERSION) return null;
    const playlists = cleanAll(data.playlists);
    const names = [];
    (Array.isArray(data.singers) ? data.singers : []).concat(Object.keys(playlists)).forEach(function (raw) {
      const name = cleanName(raw);
      if (name && !names.includes(name)) names.push(name);
    });
    return { singers: names, playlists: playlists };
  }

  return {
    empty: empty, cleanAll: cleanAll, merge: merge, record: record, rename: rename, sorted: sorted,
    toText: toText, parseText: parseText, toBackup: toBackup, parseBackup: parseBackup,
  };
})();
