# Reading｜睇書記錄

睇書作為自主路徑進步迴路：Entry Filter → Comprehension → Deconstruction → Reconstruction → Validation Loop，疊加 Elaborative Encoding、Retrieval Practice、Spaced Repetition。作者結論只是假說；閱讀的目的，是在真實處境中驗證，建立自己的模型。

方法全文見 [METHOD.md](METHOD.md)；由設定到每日使用的完整流程見 [WORKFLOW.md](WORKFLOW.md)。

## 兩個版本

兩個版本由同一份原始檔產生，功能和方法相同，分別在於答覆和記錄存放：

| | Claude 版（主力） | Vercel 網頁版 | GitHub 版（備用） |
|---|---|---|---|
| 打開 | Claude app → Artifacts →「睇書記錄」 | https://reading-dusky.vercel.app/ | https://asdc3es513thy.github.io/Reading/ |
| 上載後答覆 | 自動（Claude） | 自動（單一引擎 Google 官方 `gemini-4-hydrogen`，不用中國 AI、不自動降檔或切換模型；輸入通行碼，經 `api/ask.js`） | 按「複製提問文字並儲存」，到 Claude 取得答覆，再在記錄上「貼上答覆」 |
| 記錄存放 | 你的 Claude 帳戶，換裝置仍在 | 只在該裝置的瀏覽器 | 只在該裝置的瀏覽器 |

### Vercel 網頁版設定

在 Vercel 專案 → Settings → Environment Variables 加以下變數，然後 Redeploy：

- `GEMINI_API_KEY`：Google 官方 Gemini API 金鑰（aistudio.google.com/apikey）。模型集中寫於 `api/models.js`：
  - **單一引擎**：`gemini-4-hydrogen`（文字＋圖片；上限 `maxImages: 3`，所有拆書分析、核對、新書推介與手動「十種版式」整理均使用此模型，預設思考檔位 `MEDIUM`（深度），可在「開始拆書分析」旁手動切換 `LOW`（極速），`maxOutputTokens: 16384`，嚴禁傳入 `thinkingBudget` 或 `MINIMAL`）。
  - 明確停用 OpenRouter／NVIDIA／Mistral／Gemma、所有 `:free` 模型，以及所有中國 AI 與中國權重衍生模型（Z.ai/GLM、DeepSeek、Qwen、Kimi、MiniMax、Particle-1 等）。
- `APP_PASSCODE`：自訂通行碼。網址是公開的，沒有通行碼的人不能用你的額度。
- 思考檔位控制：預設一律為 `medium`（深度），不受舊環境變數靜默降檔；如需更低延遲可於「開始拆書分析」旁手動切換為 `low`（極速），逾時或失敗時只報真實錯誤，絕不自動靜默降檔。
- 區域鎖定、SSE 即時串流與逾時：`vercel.json` 明確鎖定美國東岸 `iad1`（避開 `hkg1`），並將全鏈逾時對齊至 `150–180 秒`（`maxDuration: 180`、總預算 `175` 秒、後端單次呼叫 `165` 秒、前端 `AbortSignal.timeout` / `AbortController` `180` 秒）。`api/ask.js` 呼叫官方 `streamGenerateContent?alt=sse` 並以 SSE（`text/event-stream`＋`x-accel-buffering: no`）即時轉發，立即吐出首幀 `thinking` 與每 5 秒心跳，停用 SDK 內部重試迴圈（`retryOptions: { attempts: 1 }`）。
- 單次拆書、壓圖與零多餘外部請求：模式 B（「開始拆書分析」）直連 `gemini-4-hydrogen`（單次點擊只發 1 次 Gemini API 請求，不夾帶額外外部網頁檢索、無自動重試），透過 1 次請求串流輸出頂部辨識列（區塊 0：`書名｜作者｜辨識把握度`，把握度不足時明確標示「資訊不足／無法確認」並停止硬編）與 3 大固定區塊，並支援 1–3 張多圖補拍（瀏覽器 Canvas 自動壓縮至長邊上限 `1280px`、JPEG `0.8`）。已移除自動視覺筆記觸發邏輯，「全書整理：十種版式」改為純手動按鈕（按下後循序 3 批 `4 + 4 + 2`、批間間隔 15 秒執行）。
- 分段計時與錯誤透明化（禁止靜默降級）：在 `reading-dusky.vercel.app` 及任何 `*.vercel.app` 部署網域一律強制啟用 Vercel 後端 API 直連模式；等待、成功與失敗畫面均明確拆出「實際模型與思考檔位」、「首字耗時 (TTFT)」、「總耗時」與「HTTP 狀態碼」，**絕不靜默退回 GitHub 複製模式或降檔**。注意：若要在 Vercel Preview 預覽網址直接測試，請在 Environment Variables 同時勾選 **Preview** 環境（或合併至 `main` 於正式網址 `https://reading-dusky.vercel.app/` 使用）。

注意：Gemini 4 Hydrogen 免費層受每分鐘／每日請求上限影響（可能遇 `429`）；每次回答下方、底部狀態列與錯誤詳情均會顯示 API 實際回傳的模型名稱、實際套用思考檔位、HTTP 狀態碼、首字耗時 (TTFT) 與總耗時（不寫死顯示值）。

GitHub Pages 靜態網域無 `/api/ask` 後端，維持「複製提問文字」模式。

網頁版另有「新書推介」：每星期第一次打開自動更新（亦可按「更新推介」），按「當前要解決的問題」和已讀書目，由後端獨立檢索近一年出版的書訊與書評，再交由 Google 官方 Gemini 4 Hydrogen 整理，不限圖書館；推介只存在該裝置的瀏覽器。Claude 版和 GitHub 版沒有這一節。

頁底會顯示版本號。兩邊版本號相同，即代表已同步。

## 怎樣用

1. **內文頁**：合上書，先寫重述（最少 20 字），再影這一頁，按「核對我的重述」。答覆會計出你的覆蓋率和講錯的地方。
2. **拆書分析（書封／目錄／內頁）**：揀「拆書分析：書封／目錄／內頁」，可上傳 1–3 張圖（例如書封＋目錄／封底補拍；網頁版亦可免附相片直接輸入書名／作者或書評網址），按「開始拆書分析」，一次輸出：
   - **區塊 0（頂部辨識列）**：`書名｜作者｜辨識把握度（高／中／低）`；把握度「低」時會明確警告並禁止腦補重點。
   - **區塊 1：原書視角**：作者思維、書中重點、6 個核心概念。
   - **區塊 2：以我角度（五步閱讀管線）**：結合「當前要解決的問題」輸出 Entry Filter → Comprehension → Deconstruction → Reconstruction → Validation Loop。
   - **區塊 3：蘇格拉底式提問**：嚴格固定 2 條高穿透力反問。
   - 輸出完成後可折疊各區塊、一鍵跳轉，並附「一鍵複製全文（Markdown）」按鈕。
3. **值得驗證的頁**：按「升級為模型卡」，寫第一性原理依據、修正版模型、帶數字和期限的預測、失敗條件、到期日。
4. **到期**：回填結果。命中就入卡，進入 1／3／7／21／60 天的間隔複習；證偽就修正為新版本。
5. **入定・推理**：閱讀前擲硬幣，決定今次入定與否，累積數據驗證「入定令理解更準確」。迴路指標會顯示迴路有否閉合。

內文頁答覆維持 5 節：核對、背景與批評、第一性原理、解構、下一步（行動＋三條蘇格拉底式提問）；舊版 5 節篩書記錄亦完整相容。

## 資料與備份

- 「方法與記錄」頁底的「備份」可匯出 JSON（包括相片）；在另一個版本匯入，就可以把記錄搬過去。
- 匯出 Markdown 筆記只有文字，方便交給其他 AI 檢討。
- **這個 repo 是公開的**：不要把備份 JSON、書頁相片或任何記錄上載到這裏。

## 檔案

| 檔案 | 用途 |
|---|---|
| `index.html` | GitHub Pages 版（由 `build.py` 產生，不要手改） |
| `WORKFLOW.md` | 完整流程：設定、閱讀、驗證、複習、備份、出錯處理、更新 |
| `METHOD.md` | 方法全文（由 `build.py` 從頁面產生，不要手改） |
| `src/reading-log.src.html` | 唯一原始檔 |
| `src/bg.jpg`、`src/VERSION` | 背景相片、發佈日期 |
| `api/models.js`、`api/ask.js`、`package.json`、`vercel.json` | Vercel 網頁版的答覆函數（單一引擎 Google 官方 `gemini-4-hydrogen`，預設思考檔位 `MEDIUM`，`iad1` 區域鎖定，`maxDuration: 180`） |
| `build.py` | 產生 `index.html`、`METHOD.md` 和 Claude 版（`dist/`） |
| `tests/` | 實際開瀏覽器的測試：`test_local.py` 測 GitHub 版、Vercel 網頁版和 `api/ask.js`，`test_claude.py` 測 Claude 版 |
| `CLAUDE.md` | 給 Claude 的更新守則 |

## 更新記錄

- **2027-01-01**：升級 `gemini-4-hydrogen` 思考檔位由 `LOW` 改為 `MEDIUM`（`defaultThinking`／`digestThinking` 皆為 `'MEDIUM'`，無效 `MINIMAL` 安全退回 `MEDIUM`，`maxOutputTokens` 維持 `65536` ≥ `16384`，續走 `streamGenerateContent` 串流保活）；前後端逾時全鏈對齊至 `150–180 秒`（後端單次呼叫 165 秒／總預算 175 秒／Vercel `maxDuration` 180 秒／前端 `AbortSignal.timeout` + `AbortController` 180 秒）；新增底部狀態列 `#apiStatus` 與答覆頁底即時顯示實際模型名稱、思考檔位、HTTP 狀態碼與耗時；強化模式 B 頂部辨識列（恆顯示 `書名｜作者｜辨識把握度`）與低把握度「資訊不足／無法確認」防幻覺停止閘門，並清除殘留的自動視覺筆記分支。
- **2026-12-30（四）**：模式 B 改為單次請求固定 3 大區塊「拆書分析」（按鈕改為「開始拆書分析」）：頂部辨識列（區塊 0：`書名｜作者｜辨識把握度`，把握度「低」時強制警告補拍並禁止腦補）、【區塊 1：原書視角】（作者思維／書中重點／6 個核心概念）、【區塊 2：以我角度】（優先結合「當前要解決的問題」跑五步閱讀管線）、【區塊 3：蘇格拉底式提問】（嚴格 2 條）。支援 1–3 張多圖補拍（可逐張移除，沿用前端 1600px JPEG 0.82 壓縮）；移除 `#autoDg` 自動觸發並將「全書整理：十種版式」改為純手動執行；手機端完成後採可折疊卡片＋快速跳轉鈕＋「一鍵複製全文（Markdown）」，並完整相容舊版 5 節記錄與模型卡升級。
- **2026-12-30（三）**：執行方案 A，從 OpenRouter NVIDIA 免費版切回**單一引擎 Google 官方 Gemini API `gemini-4-hydrogen`**（恢復 `@google/genai` `^3.12.0` 並設 `retryOptions: { attempts: 1 }` 禁止 SDK 內部 429 重試）：預設思考檔位集中於 `api/models.js` 改為 `LOW`（`maxOutputTokens: 65536`）；`vercel.json` `maxDuration` 放寬至 `200` 秒（後端 180 秒、總預算 190 秒、前端 185 秒，`iad1` 區域）；修復 `api/ask.js` 等待 Google 標頭期間未吐出位元組的阻塞問題（改為立即回傳 `Response(stream)`＋首個 `thinking` 幀＋每 5 秒心跳＋正文零緩衝轉發）；「篩書後自動生成十種視覺筆記」預設改為不勾選，批間間隔拉長至 15 秒；回答底部與錯誤訊息統一顯示 `模型名稱 (thinkingLevel)`。
- **2026-12-30（二）**：改用 OpenRouter NVIDIA 免費模型（後因 503 安全審核故障停用）。
- **2026-12-30**：簡化為單一引擎架構（`gemini-4-hydrogen`），鎖定 `iad1` 區域、`maxDuration: 120`、循序 3 批視覺筆記與結構化錯誤診斷。
- **2026-11-27（二）**：網頁版篩書和核對先用 Gemini 的 Google 搜尋（目錄、書評、批評），答覆附網上來源；記錄顯示用不到的引擎和原因；Gemini 任何 API 錯誤都改試下一個型號。
- **2026-11-27**：Gemini 改為第一引擎，用 `gemini-3.1-pro-preview`（原預設 `gemini-3.8-pro` 不存在，實際一直用 Flash）；全書整理只用 Flash，留 Pro 額度。
- **2026-11-26**：篩書一鍵連十種視覺筆記（兩批生成，缺漏自動補齊）；「全書整理」加一鍵生成／補齊／停止。
- **2026-11-23**：引擎改為 OpenRouter → Mistral → Gemini（移除 GitHub Models），全部要求最高推理深度；排除中國模型。
- **2026-11-22（二）**：新增 Vercel 網頁版直接答覆（`api/ask.js`＋通行碼，用 Gemini 免費額度）；repo 加入 `src/`、`build.py`、`tests/`。

- **2026-11-22**：按 Gemini 覆核及 Claude 驗證更新。上載改為雙模式（內文先重述後核對、封面直接篩書）；答覆由 9 節精簡為 5 節；新增模型卡、到期回填和間隔複習；迴路指標改為追蹤建卡、回填、修正；入定實驗改用擲硬幣分配；新增匯出和匯入；頁底加版本號和兩版連結；repo 改為單一原始檔。
- **2026-11-14**：首版：上載書頁取得答覆、按書和章節分層記錄、方法全文、入定・推理分頁、宇宙背景。
