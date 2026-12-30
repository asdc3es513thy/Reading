# Reading｜睇書記錄

睇書作為自主路徑進步迴路：Entry Filter → Comprehension → Deconstruction → Reconstruction → Validation Loop，疊加 Elaborative Encoding、Retrieval Practice、Spaced Repetition。作者結論只是假說；閱讀的目的，是在真實處境中驗證，建立自己的模型。

方法全文見 [METHOD.md](METHOD.md)；由設定到每日使用的完整流程見 [WORKFLOW.md](WORKFLOW.md)。

## 兩個版本

兩個版本由同一份原始檔產生，功能和方法相同，分別在於答覆和記錄存放：

| | Claude 版（主力） | Vercel 網頁版 | GitHub 版（備用） |
|---|---|---|---|
| 打開 | Claude app → Artifacts →「睇書記錄」 | 你的 Vercel 網址 | https://asdc3es513thy.github.io/Reading/ |
| 上載後答覆 | 自動（Claude） | 自動（OpenRouter NVIDIA 免費模型，不用中國 AI、不自動偷換模型；輸入通行碼，經 `api/ask.js`） | 按「複製提問文字並儲存」，到 Claude 取得答覆，再在記錄上「貼上答覆」 |
| 記錄存放 | 你的 Claude 帳戶，換裝置仍在 | 只在該裝置的瀏覽器 | 只在該裝置的瀏覽器 |

### Vercel 網頁版設定

在 Vercel 專案 → Settings → Environment Variables 加以下變數，然後 Redeploy：

- `OPENROUTER_API_KEY`：OpenRouter API 金鑰（openrouter.ai/settings/keys）。模型集中寫於 `api/models.js`：
  - **主力引擎**：`nvidia/nemotron-3.5-super-vl:free`（文字＋圖片＋影片；負責篩書、深度整理、新書推介與附圖提問；預設 `max_tokens: 20480`、`reasoning.max_tokens: 4096`）。
  - **純文字批次／手動備援**：`nvidia/nemotron-3.5-lightning:free`（純文字；供「十種視覺筆記」等純文字批次使用，並關閉推理 `reasoning.enabled: false`、`max_tokens: 16384`；或在主力遇 429/503/逾時且請求**無附圖**時提供按鈕給用戶手動改試）。
  - 明確排除 `nvidia/nemotron-3-ultra-550b-a55b:free`、所有未帶 `:free` 後綴的付費模型、Gemini／Gemma、Mistral，以及所有中國 AI 與中國權重衍生模型（Z.ai/GLM、DeepSeek、Qwen、Kimi、MiniMax、Particle-1 等）。
- `APP_PASSCODE`：自訂通行碼。網址是公開的，沒有通行碼的人不能用你的額度。
- 可選 `OPENROUTER_REASONING_TOKENS`：覆寫推理 token 預算（設 `0`／`off` 關閉推理，或填整數如 `2048`、`4096`）。
- 區域鎖定與逾時：`vercel.json` 明確鎖定美國東岸 `iad1`，並將 `maxDuration` 設為 `180` 秒（單次後端逾時 160 秒、總預算 170 秒、前端安全逾時 185 秒；避開 Nemotron 免費節點 P95 長延遲造成 90 秒 504 逾時）。
- 防撞牆節奏：「全書整理」十種視覺筆記維持循序 3 批（`4 + 4 + 2`）並加入 4 秒批間冷卻間隔，由 `nvidia/nemotron-3.5-lightning:free`（純文字、關閉推理）執行，提示詞與解析器皆具純文字容錯（會自動清除 `<think>` 與 Markdown code fence，不依賴免費版未必支援的 Structured Outputs）。
- 錯誤透明度：失敗會清楚顯示模型 slug、HTTP 狀態碼與耗時秒數，並區分「OpenRouter 帳戶每日上限」、「NVIDIA 節點忙碌 429/503」、「後端／前端逾時」、「推理耗盡預算（無正文）」；純文字任務失敗時提供一鍵改用 `nvidia/nemotron-3.5-lightning:free` 重試按鈕，絕不靜默偷換模型。

注意：OpenRouter 免費模型受帳戶每日免費次數與上游 NVIDIA 節點併發限制（可能遇 `429` 或 `503`）；每次回答下方會顯示 OpenRouter API 實際回傳的 `model` 欄位名稱。答覆由 NVIDIA Nemotron 產生，格式未必每次與 Claude 版一致。

未設定時，網頁版自動退回「複製提問文字」模式。

網頁版另有「新書推介」：每星期第一次打開自動更新（亦可按「更新推介」），按「當前要解決的問題」和已讀書目，由後端獨立檢索近一年出版的書訊與書評，再交由 OpenRouter NVIDIA 免費引擎整理，不限圖書館；推介只存在該裝置的瀏覽器。Claude 版和 GitHub 版沒有這一節。

頁底會顯示版本號。兩邊版本號相同，即代表已同步。

## 怎樣用

1. **內文頁**：合上書，先寫重述（最少 20 字），再影這一頁，按「核對我的重述」。答覆會計出你的覆蓋率和講錯的地方。
2. **封面、目錄、前言**：揀「篩書」，影相即可（網頁版亦可不附相片直接輸入書名／作者或書評網址作純文字篩書），得到核心主張、批評，以及這本書值不值得讀。
3. **值得驗證的頁**：按「升級為模型卡」，寫第一性原理依據、修正版模型、帶數字和期限的預測、失敗條件、到期日。
4. **到期**：回填結果。命中就入卡，進入 1／3／7／21／60 天的間隔複習；證偽就修正為新版本。
5. **入定・推理**：閱讀前擲硬幣，決定今次入定與否，累積數據驗證「入定令理解更準確」。迴路指標會顯示迴路有否閉合。

每次答覆有 5 節：核對（篩書時是核心主張）、背景與批評、第一性原理、解構、下一步（行動＋三條蘇格拉底式提問）。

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
| `api/models.js`、`api/ask.js`、`package.json`、`vercel.json` | Vercel 網頁版的答覆函數（OpenRouter NVIDIA 免費模型，`iad1` 區域鎖定，`maxDuration: 180`） |
| `build.py` | 產生 `index.html`、`METHOD.md` 和 Claude 版（`dist/`） |
| `tests/` | 實際開瀏覽器的測試：`test_local.py` 測 GitHub 版、Vercel 網頁版和 `api/ask.js`，`test_claude.py` 測 Claude 版 |
| `CLAUDE.md` | 給 Claude 的更新守則 |

## 更新記錄

- **2026-12-30（二）**：因 Gemini 4 Hydrogen 免費層頻繁 90 秒 504 逾時，改用 **OpenRouter NVIDIA 免費模型**（集中於 `api/models.js`，移除 `@google/genai` 與 Gemini／Mistral 呼叫）：主力 `nvidia/nemotron-3.5-super-vl:free`（推理預算 4096、`max_tokens: 20480`），純文字批次／手動備援 `nvidia/nemotron-3.5-lightning:free`（視覺筆記關閉推理、`max_tokens: 16384`，不依賴 Structured Outputs 並強化純文字／`<think>` 容錯）；強化黑名單封鎖中國 AI、`nemotron-3-ultra-550b` 與無 `:free` 付費模型；`vercel.json` `maxDuration` 放寬至 `180` 秒（後端 160 秒、總預算 170 秒、前端 185 秒）；錯誤訊息區分「OpenRouter 帳戶每日上限」、「NVIDIA 節點忙碌 429/503」、「逾時」與「推理耗盡預算」，純文字失敗提供一鍵改用 `nvidia/nemotron-3.5-lightning:free` 重試按鈕。
- **2026-12-30**：簡化為單一引擎架構（`gemini-4-hydrogen`），鎖定 `iad1` 區域、`maxDuration: 120`、循序 3 批視覺筆記與結構化錯誤診斷。
- **2026-11-27（二）**：網頁版篩書和核對先用 Gemini 的 Google 搜尋（目錄、書評、批評），答覆附網上來源；記錄顯示用不到的引擎和原因；Gemini 任何 API 錯誤都改試下一個型號。
- **2026-11-27**：Gemini 改為第一引擎，用 `gemini-3.1-pro-preview`（原預設 `gemini-3.8-pro` 不存在，實際一直用 Flash）；全書整理只用 Flash，留 Pro 額度。
- **2026-11-26**：篩書一鍵連十種視覺筆記（兩批生成，缺漏自動補齊）；「全書整理」加一鍵生成／補齊／停止。
- **2026-11-23**：引擎改為 OpenRouter → Mistral → Gemini（移除 GitHub Models），全部要求最高推理深度；排除中國模型。
- **2026-11-22（二）**：新增 Vercel 網頁版直接答覆（`api/ask.js`＋通行碼，用 Gemini 免費額度）；repo 加入 `src/`、`build.py`、`tests/`。

- **2026-11-22**：按 Gemini 覆核及 Claude 驗證更新。上載改為雙模式（內文先重述後核對、封面直接篩書）；答覆由 9 節精簡為 5 節；新增模型卡、到期回填和間隔複習；迴路指標改為追蹤建卡、回填、修正；入定實驗改用擲硬幣分配；新增匯出和匯入；頁底加版本號和兩版連結；repo 改為單一原始檔。
- **2026-11-14**：首版：上載書頁取得答覆、按書和章節分層記錄、方法全文、入定・推理分頁、宇宙背景。
