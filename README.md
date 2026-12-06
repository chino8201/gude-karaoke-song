# 🎤 卡拉OK點歌

朋友聚會用的簡易伴唱網頁。大家自己到 YouTube 找歌，**貼上影片網址就能點歌**，網頁負責排隊並用 YouTube 播放器依序播放。

適合一台筆電接電視、大家輪流用同一台點歌。

👉 **立即使用：<https://chino8201.github.io/gude-karaoke-song/>**

## 功能

- **貼網址點歌**：點歌前自動檢查影片能不能內嵌播放，不能播的直接擋下
- **點歌人**：一鍵選人，點歌按鈕會顯示是誰點的
- **已點歌曲**：插播（移到第一首）、刪除、清空
- **播放控制**：暫停（空白鍵）、切歌（N）、重唱（R），切歌和重唱會先確認；切歌後可以復原
- **轉場倒數**：一首唱完先倒數 8 秒並顯示下一首和點歌人，再自動播下一首
- **最近點過**：被切掉的歌可以插播回來
- **個人歌單**：用誰的名義點歌就自動記到誰的歌單；可以複製成文字貼到 LINE 分享，也能貼上匯入
- **歌單備份**：匯出／匯入 JSON 檔，換電腦也能帶著走
- 資料存在瀏覽器（localStorage），重新整理不會不見

## 使用方式

1. 在「想唱什麼？」輸入歌名，按「到 YouTube 找歌」
2. 在 YouTube 複製影片網址，回到點歌頁貼上
3. 檢查通過後按「點歌」或「插播」

> 很多官方 KTV 影片禁止嵌入播放，點歌時會提示，換一個版本即可。

## 本機執行

必須透過 http 開啟（直接雙擊 `index.html` 用 `file://` 開，YouTube 常常無法播放）：

```bash
npx http-server -p 8000 -c-1
```

然後開 <http://localhost:8000>。也可以用 VS Code 的 Live Server。

## 部署到 GitHub Pages

repo 的 Settings → Pages → Source 選 `main` 分支、根目錄 `/`，網址會是 `https://<帳號>.github.io/<repo>/`。

## 技術

純 HTML / CSS / 原生 JavaScript，不需要建置工具或套件。播放使用 YouTube IFrame Player API，影片標題使用 YouTube oEmbed。
