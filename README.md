# Reading｜睇書記錄

睇書作為自主路徑進步迴路：Entry Filter → Comprehension → Deconstruction → Reconstruction → Validation Loop，疊加 Elaborative Encoding、Retrieval Practice、Spaced Repetition。作者結論只是假說；閱讀的目的，是在真實處境中驗證，建立自己的模型。

方法全文見 [METHOD.md](METHOD.md)；由設定到每日使用的完整流程見 [WORKFLOW.md](WORKFLOW.md)。

## 兩個版本

兩個版本由同一份原始檔產生，功能和方法相同，分別在於答覆和記錄存放：

| | Claude 版（主力） | Vercel 網頁版 | GitHub 版（備用） |
|---|---|---|---|
| 打開 | Claude app → Artifacts →「睇書記錄」 | 你的 Vercel 網址 | https://asdc3es513thy.github.io/Reading/ |
| 上載後答覆 | 自動（Claude） | 自動（Google 官方 Gemini 4 Hydrogen 單一引擎，不自動降級，不用中國模型；輸入通行碼，經 `api/ask.js`） | 按「複製提問文字並儲存」，到 Claude 取得答覆，再在記錄上「貼上答覆」 |
| 記錄存放 | 你的 Claude 帳戶，換裝置仍在 | 只在該裝置的瀏覽器 | 只在該裝置的瀏覽器 |

### Vercel 網頁版設定

在 Vercel 專案 → Settings → Environment Variables 加以下變數，然後 Redeploy：

- `GEMINI_API_KEY`：Google 官方 Gemini API 金鑰（aistudio.google.com → Get API key）。單一引擎固定呼叫 `gemini-4-hydrogen`（集中設定於 `api/models.js`），已移除 OpenRouter／Mistral／Groq 路由與自動降級，嚴禁靜默切換模型。
- `APP_PASSCODE`：自訂通行碼。網址是公開的，沒有通行碼的人不能用你的額度。
- 可選 `GEMINI_THINKING`：思考深度 `LOW`／`MEDIUM`／`HIGH`／`XHIGH`／`OFF`，預設 `XHIGH`（最深）；「全書整理」十種視覺筆記自動降為 `MEDIUM`；傳入不支援的值（如 `MINIMAL`）會自動安全退回預設值。
- 區域鎖定與逾時：`vercel.json` 明確鎖定美國東岸 `iad1`（避開 `hkg1`），並將 `maxDuration` 設為 `120` 秒（單次後端逾時 90 秒、總預算 110 秒、前端安全逾時 125 秒；失敗會顯示類型、模型、HTTP 狀態碼與耗時秒數）。
- 防撞牆節奏：「全書整理」十種視覺筆記改為循序 3 批（`4 + 4 + 2`）並加入 4 秒批間冷卻間隔，避免觸發免費層每分鐘請求上限（RPM）。
- 中國公司的模型一律不用（`api/models.js` 的 `assertAllowedModel` 守門）。

注意：免費層（`gemini-4-hydrogen`）有嚴格的每分鐘與每日次數上限（遇 `429` 會直接白話提示，不會自動切換其他模型）；Google 可能用免費版的內容（包括重述和書頁相片）改進其產品。答覆由 Gemini 產生，格式未必每次與 Claude 版一致。

未設定時，網頁版自動退回「複製提問文字」模式。

網頁版另有「新書推介」：每星期第一次打開自動更新（亦可按「更新推介」），按「當前要解決的問題」和已讀書目，由後端獨立檢索近一年出版的書訊與書評，再交由 `gemini-4-hydrogen` 整理，不限圖書館；推介只存在該裝置的瀏覽器。Claude 版和 GitHub 版沒有這一節。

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
| `api/models.js`、`api/ask.js`、`package.json`、`vercel.json` | Vercel 網頁版的答覆函數（Google 官方 `gemini-4-hydrogen` 單一引擎，`iad1` 區域鎖定） |
| `build.py` | 產生 `index.html`、`METHOD.md` 和 Claude 版（`dist/`） |
| `tests/` | 實際開瀏覽器的測試：`test_local.py` 測 GitHub 版、Vercel 網頁版和 `api/ask.js`，`test_claude.py` 測 Claude 版 |
| `CLAUDE.md` | 給 Claude 的更新守則 |

## 更新記錄

- **2026-12-30**：簡化為單一引擎架構：全部功能改由 Google 官方 Gemini API 呼叫 `gemini-4-hydrogen`（集中於 `api/models.js`），移除 OpenRouter／Mistral／Groq 路由與自動降級；`vercel.json` 鎖定執行區域 `iad1` 並將 `maxDuration` 拉長至 `120` 秒（單次後端 90 秒、前端安全逾時 125 秒）；全書整理十種視覺筆記改為循序 3 批（`4 + 4 + 2`）加 4 秒間隔避免觸發限流；回答下方顯示實際回傳模型名稱（`modelVersion`）；網頁版模式 B 支援純文字篩書；所有錯誤改顯示結構化白話診斷（類型、模型、HTTP 狀態碼、耗時秒數）。
- **2026-11-27（二）**：網頁版篩書和核對先用 Gemini 的 Google 搜尋（目錄、書評、批評），答覆附網上來源；記錄顯示用不到的引擎和原因；Gemini 任何 API 錯誤都改試下一個型號。
- **2026-11-27**：Gemini 改為第一引擎，用 `gemini-3.1-pro-preview`（原預設 `gemini-3.8-pro` 不存在，實際一直用 Flash）；全書整理只用 Flash，留 Pro 額度。
- **2026-11-26**：篩書一鍵連十種視覺筆記（兩批生成，缺漏自動補齊）；「全書整理」加一鍵生成／補齊／停止。
- **2026-11-23**：引擎改為 OpenRouter → Mistral → Gemini（移除 GitHub Models），全部要求最高推理深度；排除中國模型。
- **2026-11-22（二）**：新增 Vercel 網頁版直接答覆（`api/ask.js`＋通行碼，用 Gemini 免費額度）；repo 加入 `src/`、`build.py`、`tests/`。

- **2026-11-22**：按 Gemini 覆核及 Claude 驗證更新。上載改為雙模式（內文先重述後核對、封面直接篩書）；答覆由 9 節精簡為 5 節；新增模型卡、到期回填和間隔複習；迴路指標改為追蹤建卡、回填、修正；入定實驗改用擲硬幣分配；新增匯出和匯入；頁底加版本號和兩版連結；repo 改為單一原始檔。
- **2026-11-14**：首版：上載書頁取得答覆、按書和章節分層記錄、方法全文、入定・推理分頁、宇宙背景。
