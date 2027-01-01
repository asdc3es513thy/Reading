# 睇書記錄：給 Claude 的更新守則

用戶以繁體中文（粵語口吻）溝通；介面文字一律用繁體中文書面語。用戶要求「不需迎合」：有問題直接講。

**基準**：Claude 版是睇書記錄的正式基準（記錄、模型卡、複習以它為準）；Vercel 網頁版（單一引擎 Google 官方 `gemini-4-hydrogen`，預設思考檔位 `medium`）主要方便在 iPad 與手機使用，記錄要靠匯出／匯入備份搬回 Claude 版。2026-11-27 起 Claude 版改用新 artifact（舊 BpatGZuPqyWHMYNGSt6ksF 停用，資料用備份搬）。

## 結構

- `src/reading-log.src.html`：唯一原始檔（HTML＋CSS＋JS）。`@@BG@@`、`@@VERSION@@` 由 `build.py` 代入。
- `src/bg.jpg`：宇宙背景相片。`src/VERSION`：發佈日期，每次發佈改為當日。
- `build.py`：產生 `index.html`（GitHub Pages 版，commit）、`dist/reading-log.html`（Claude 版，不 commit）、`METHOD.md`（方法全文，commit）。
- 同一份程式碼三種運行方式：有 `window.claude` 就用 Claude 的 `db`、`sample`、`assets`、`downloads`；沒有就用瀏覽器 IndexedDB（資料庫名 `reading-log`），答覆改為複製提問文字、貼上答覆。
- Vercel 網頁版：同網站有 `api/ask`（`api/ask.js`＋集中設定檔 `api/models.js`：**Google 官方 Gemini API `gemini-4-hydrogen` 單一引擎**，文字＋圖片全用此模型，透過 `@google/genai`（`retryOptions: { attempts: 1 }`，禁止 429 內部重試迴圈）呼叫；思考檔位集中於 `api/models.js`（預設 `defaultThinking: 'MEDIUM'`／`digestThinking: 'MEDIUM'`，`validThinkingLevels: ['MEDIUM', 'LOW']`，僅由前端「開始拆書分析」旁開關手動切換 `medium（深度）`／`low（極速）`，不受舊環境變數 `GEMINI_THINKING` 靜默降檔，無效 `MINIMAL` 安全退回 `MEDIUM`），`maxOutputTokens: 16384`、`maxImages: 3`，不可傳 `MINIMAL`、`thinkingBudget`、`temperature`、`topP`、`topK`、`candidateCount`；嚴禁靜默降檔或切換模型，停用 OpenRouter／NVIDIA／Mistral／Gemma 與所有 `:free` 模型；`vercel.json` 明確鎖定美國執行區域 `iad1`（不可設 `hkg1`）及 `maxDuration: 180`（全鏈對齊 `150–180 秒`：單次後端逾時 165 秒、總預算 175 秒、Vercel `maxDuration` 180 秒、前端 `AbortSignal.timeout`/`AbortController` 安全逾時 180 秒）；`api/ask.js` 走 Google 官方 `streamGenerateContent?alt=sse` 並以 SSE（`text/event-stream`＋`cache-control: no-cache, no-transform`＋`x-accel-buffering: no`）**立即回傳串流**，先送 `{status: 'thinking', model, thinkingLevel, ttftMs, elapsedMs}` 並每 5 秒送出心跳，正文零緩衝逐塊轉發並精準回報 `ttftMs`（首字耗時）與 `elapsedMs`（總耗時），且回傳之 `thinkingLevel` 直接取自送入 `config.thinkingConfig.thinkingLevel` 的同一變數；前端在正式網址 `https://reading-dusky.vercel.app/` 及任何 `*.vercel.app` 網域一律強制啟用 Vercel API 直連模式（涵蓋拆書主分析與手動十種視覺筆記），即使 `/api/ask` 探測失敗、逾時、非 200 或 `configured: false`，亦明確於 `#notice` 與 `#apiStatus` 顯示真實錯誤、HTTP 狀態碼、首字耗時 (TTFT) 與總耗時，**嚴禁靜默退回 GitHub 複製模式**；模式 B（「開始拆書分析」，支援 1–3 張多圖補拍＋瀏覽器 Canvas 壓縮至長邊上限 `1280px` JPEG `0.8`，亦支援免附相片純文字輸入書名）直連 Gemini，**嚴禁夾帶多餘外部網頁檢索或自動重試（單次點擊只發 1 次 Gemini API 請求）**，串流輸出頂部辨識列（區塊 0：`書名｜作者｜辨識把握度（高／中／低）`＋防幻覺閘門，把握度不足須標示「資訊不足／無法確認」並停止硬編）與 3 大固定區塊（【區塊 1：原書視角】含作者思維／書中重點／6 個核心概念；【區塊 2：以我角度】優先對準「當前要解決的問題」跑五步閱讀管線；【區塊 3：蘇格拉底式提問】嚴格固定 2 條）；手機端完成後以可折疊卡片＋快速跳轉鈕＋「一鍵複製全文（Markdown）」呈現，並相容舊版 5 節記錄與模型卡升級；已完全移除 `#autoDg` 與殘留自動觸發分支，「全書整理：十種版式」（`#dgCard`）改為純手動執行（按「一鍵生成」時仍循序 3 批 `4 + 4 + 2`＋批間 15 秒冷卻）；等待列（`#liveMeta`）、答覆下方、錯誤提示與底部狀態列（`#whereAmI`＋`#apiStatus`）均如實列出實際模型名稱＋實際送入 API 的思考檔位（不寫死字面值）、HTTP 狀態碼、首字耗時 (TTFT) 與總耗時，逾時時提示用戶可手動切換 `low（極速）` 重試而不自動降檔；**用戶不用任何中國 AI 與中國權重衍生模型**（`api/models.js` 的 `assertAllowedModel` / `isChineseModel` 封鎖 Z.ai/GLM、DeepSeek、Qwen、Kimi、MiniMax、Particle-1 等），不可加回；不要預設經第三方用 Claude（Anthropic 不在香港提供服務）；僅需 `GEMINI_API_KEY` 與 `APP_PASSCODE`（若需在 Preview 預覽網址測試亦須於 Vercel 勾選 Preview 環境）就經它取得答覆，記錄仍用 IndexedDB；GitHub Pages 沒有這個路徑，維持複製模式並附正式版 `https://reading-dusky.vercel.app/` 連結。網頁版的「新書推介」與非模式 B 查核仍用 `search: true`（由後端 Stage 1 獨立檢索，結果存入 `sources`）；新書推介每星期自動更新一次，結果存在 localStorage `reading-log:recs`，不入資料庫。

## 更新流程

1. 只改 `src/`，不要手改 `index.html` 或 `METHOD.md`。
2. 把 `src/VERSION` 改為當日日期，然後執行 `python3 build.py`。
3. 執行 `python3 tests/test_local.py` 和 `python3 tests/test_claude.py`，全部要通過。新功能要加測試。
4. Claude 版：用 Artifact 工具把 `dist/reading-log.html` 發佈到 https://claude.ai/artifact/Q1Yib8dxFKMS3oDuWfEbKH （傳入 `url`）。capabilities 維持 `{db:{}, sample:{images:true}, assets:{}, downloads:true}`。
5. GitHub 版：在分支 commit `src/`、`index.html`、`METHOD.md` 及相關檔案，推送後由用戶合併到 `main`。不能推送時，把 `index.html` 等檔案交給用戶在 GitHub 網頁上載。
   - commit 作者要用用戶的 GitHub 帳戶（`asdc3es513thy <322116925+asdc3es513thy@users.noreply.github.com>`，`git config user.name／user.email`），否則 Vercel 免費版會擋住自動部署；Claude 以 `Co-Authored-By` 註明。不要用用戶的私人電郵。
6. 兩邊頁底的版本號必須相同。
7. 自動協作：用戶帶來其他 AI 的檔案或報告，或要求更新時，Claude 直接完成以上 1–6，推送分支後用 `gh api repos/asdc3es513thy/reading/pulls` 開 PR，只回覆 PR 連結；不要叫用戶手動上載檔案。用戶合併後，確認 `main` 已更新。
8. 同步 claude.ai Reading Project：合併後用 Projects 工具覆寫同名文件（`reading-log (1).html` ← `index.html`，`ask (6).js`、`models.js`、`README (6).md`、`METHOD (6).md`、`CLAUDE (6).md`、`WORKFLOW (6).md`、`package (6).json`、`vercel (6).json`），內容沒有改的不要重寫（`package.json` 已恢復 `@google/genai`）。

## 用戶已定案、不可自行改動

- 外觀：宇宙背景；層透明度 `--surface` 約 0.22；邊框 `--line` 維持 `rgba(255,255,255,.0001)`。
- 上載雙模式：內文頁重述滿 20 字才可交 Claude 核對；封面／目錄直接篩書；選相片後不自動送出。
- 答覆 5 節：【核對】（篩書為【核心主張】）、【背景與批評】、【第一性原理】（四步推理）、【解構】（最致命一至兩個假設）、【下一步】（行動＋三條蘇格拉底式提問）。主張最多五個，不湊數。開頭固定行：書名、章節、類型；內文頁另有覆蓋、講錯。
- 模型卡：第一性原理依據、修正版模型、結論類型、帶數字的預測、失敗條件、樣本數、到期日。驗證中最多 3 張；機率型樣本最少 10 次；命中入卡，間隔 1／3／7／21／60 天，之後乘 2.5；證偽開新版本。
- 入定實驗：擲硬幣分配，3 小時內有效；以內文頁覆蓋率比較，兩組各 15 條才判斷。

## 資料

- 兩個版本的資料互不相通，只靠「匯出／匯入備份」（JSON，`app: "睇書記錄"`）搬。
- 集合與欄位名稱（`entries`、`cards`、`sessions`、`practice` 及其欄位）不可改名或改變意義，否則舊記錄讀不到。舊記錄可能沒有 `mode`、`cover` 等新欄位，程式要容許。
- `digests`：每本書的「整理全書」結果（十種版式：visualnotes、mentalmodels、chaptermap、themes、quotes、handwritten、blueprint、timeline、actionplan、iceberg）。文件 id = `g` + 書名雜湊 + `-` + 版式；欄位 `bookTitle`、`kind`、`text`（AI 原文，按「題／節／點／連／句／做／上／下」行格式解析）、`done`（行動清單已勾選的序號）。原料只限該書已存記錄，不附相片。舊備份沒有 `digests`，匯入要容許。
- GitHub Pages 網域 `asdc3es513thy.github.io` 與其他 repo 的頁面共用；localStorage 鍵要加 `reading-log:` 前綴。
- **這個 repo 是公開的**：不要 commit 用戶的備份 JSON、書頁相片或任何記錄。

## 覆核其他 AI 的報告（例如 Gemini）

逐項對照程式碼核實，分清「成立」「部分成立」「不成立」，並指出報告漏了甚麼。凡建議會推翻上面「已定案」的內容，先問用戶，不可自行改動。
