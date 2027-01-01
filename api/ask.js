// Vercel 函數：Stage 1（零成本獨立檢索）→ Stage 2（Google 官方 Gemini 4 Hydrogen 單一引擎，嚴格排除中國 AI、OpenRouter／NVIDIA／Mistral，禁止靜默切換）。
// 1. 單一引擎：gemini-4-hydrogen（文字＋圖片；預設思考檔位 medium，集中於 api/models.js）。
// 2. Stage 1 管線（全程免付費搜尋 Key）：
//    - 分流 A（user_text）：內文頁圖片（模式 A）、未附書名之目錄圖片或足夠長度貼入原文，跳過外部網頁搜尋，標記 [讀者貼入原文] 直入 Stage 2。
//    - 模式 B 封面篩書補位（cover+L0+L1）：僅拍封面的篩書圖片（模式 B）若附帶書名／作者文字（body.query 或提示詞指明），允許走 L0 ＋ L1（Serper / SerpApi / DDG+Jina）補齊 [已檢索確認] 證據包；若外部零命中則退回 user_text 保留圖片分析。
//    - 分流 B（url_jina）：輸入含 http(s):// 網址時，經免 Key 的 https://r.jina.ai/{url}（4.5 秒逾時，最多 2 個）抓取乾淨正文，標 [已檢索確認]。
//    - L0 公共書目底盤（並行 2.5 秒逾時）：Google Books（GOOGLE_BOOKS_API_KEY 可選）＋ Open Library（合規 User-Agent）＋ Wikipedia（zh / en）。
//    - L1 網頁補位層（條件觸發，4.5 秒逾時）：L0 不足以支撐深層推理時觸發；優先 SERPER_API_KEY / SERPAPI_API_KEY，預設免 Key 查 DuckDuckGo HTML 再用 r.jina.ai 抓前 1–2 篇書評正文；限流或逾時靜默放棄。
// 3. 確定性事實閘門：無原文/圖片且 Stage 1 零命中時，後端直接回傳 [未驗證—缺來源] 硬拒答（short_circuit），絕不呼叫 Stage 2；僅命中 L0 時強制只輸出已確認書目與附圖可見原文，其餘標 [未驗證—缺來源]；證據包去重編號後硬截斷於 3,500 字元內。
import {GoogleGenAI, ApiError, ThinkingLevel} from '@google/genai';
import {GEMINI_MODEL, VERCEL_REGION, ALLOWED_MODEL_IDS, assertAllowedModel, resolveThinkingLevel} from './models.js';

ALLOWED_MODEL_IDS.forEach(assertAllowedModel);

// 明確寫為字面量 180，與 vercel.json 及 GEMINI_MODEL.maxDuration 對齊（150–180 秒區間）
export const maxDuration = 180;

const MAX_IMAGES = GEMINI_MODEL.maxImages;
const MAX_PROMPT = 60000;
const MAX_EVIDENCE = 3500;
const MIN_USER_SOURCE_CHARS = 200;
const L0_TIMEOUT_MS = 2500;
const L1_TIMEOUT_MS = 4500;
const JINA_TIMEOUT_MS = 4500;
const GEMINI_TIMEOUT_MS = GEMINI_MODEL.serverTimeoutMs;
const TOTAL_BUDGET_MS = GEMINI_MODEL.totalBudgetMs;
const KEEPALIVE_MS = 5000;
const UA = 'ReadingLog/1.0 (+https://github.com/asdc3es513thy/Reading; zero-cost-book-verification)';

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const BLOCKED = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII']);
const LOCATION_BLOCK_RE = /user location is not supported|location is not supported|not available in your (?:country|region)|country, region, or territory not supported/i;
const USER_SOURCE_NOTE = '（系統檢索註：本次已有書頁圖片或足夠長度的貼入原文（檢索層級：user_text），已跳過外部網頁搜尋。所有書本事實僅限依據附圖或貼入原文並標註 [讀者貼入原文]；凡附圖與貼入原文未展示的章節、論點、數據或批評，一律標註 [未驗證—缺來源] 並硬拒答，嚴禁憑模型記憶腦補。）\n\n';
const MODE_B_IMAGE_NOTE = '（系統檢索註：本次為模式 B 附圖拆書分析（檢索層級：user_text），已跳過外部網頁搜尋並直接進入視覺辨識與推理。請先辨識附圖中的書名、作者、目錄、封底或內文，附圖明確可見文字標 [讀者貼入原文]。若可清楚辨識該書且你對全書實際內容具備高／中把握度（或附圖已提供目錄／封底／正文），請完整輸出區塊 1 至區塊 3；若圖片模糊無法辨識，或該書屬冷門／新書導致對全書實際內容把握度為「低」，必須將辨識把握度標為「低」、明確標示「資訊不足／無法確認：無法確認全書內容，建議補拍目錄頁、封底簡介或貼上段落再分析」並標 [未驗證—缺來源]，立刻停止硬編內容，嚴禁杜撰章節、作者觀點、「書中重點」與「6 個核心概念」。）\n\n';

const json = (status, body, extraHeaders = {}) => new Response(JSON.stringify(body), {
  status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders}
});
const hasEnv = k => !!(process.env[k] && String(process.env[k]).trim());
const configured = () => !!(hasEnv('GEMINI_API_KEY') && hasEnv('APP_PASSCODE'));

class ProviderError extends Error {
  constructor(code, status, detail, model = '') {
    super(code); this.code = code; this.status = status; this.detail = detail || ''; this.model = model || '';
  }
}
const short = m => String(m || '').replace(/\s+/g, ' ').slice(0, 280);
const normDash = s => String(s || '').replace(/\[未驗證[—\-–―]+缺來源\]/g, '[未驗證—缺來源]');
const httpStatusOf = e => (e && typeof e.status === 'number' && e.status > 0) ? e.status : 0;
function resolveApiThinking(requestedLevel = '', light = false) {
  const level = resolveThinkingLevel(requestedLevel, light);
  const apiLevel = (ThinkingLevel && ThinkingLevel[level]) || level;
  return {apiLevel, displayLevel: String(apiLevel).toLowerCase()};
}

export function GET() {
  return json(200, {
    app: '睇書記錄',
    configured: configured(),
    maxImages: MAX_IMAGES,
    providers: hasEnv('GEMINI_API_KEY') ? [GEMINI_MODEL.provider] : [],
    model: GEMINI_MODEL.id,
    modelName: GEMINI_MODEL.label,
    thinkingLevel: resolveApiThinking('', false).displayLevel,
    digestThinkingLevel: resolveApiThinking('', true).displayLevel,
    allowedThinkingLevels: GEMINI_MODEL.validThinkingLevels.map(x => x.toLowerCase()),
    maxOutputTokens: GEMINI_MODEL.maxOutputTokens,
    region: VERCEL_REGION,
    maxDuration,
    serverTimeoutMs: GEMINI_MODEL.serverTimeoutMs,
    totalBudgetMs: GEMINI_MODEL.totalBudgetMs,
    fetchTimeoutMs: GEMINI_MODEL.fetchTimeoutMs,
    digestBatchSize: GEMINI_MODEL.digestBatchSize,
    digestGapMs: GEMINI_MODEL.digestGapMs
  });
}

export async function POST(request) {
  const reqStarted = Date.now();
  const elapsedMs = () => Math.max(0, Date.now() - reqStarted);
  const reqDeadline = reqStarted + (Number(process.env.TOTAL_BUDGET_MS) || TOTAL_BUDGET_MS);
  const defaultThinking = resolveApiThinking('', false);
  const earlyErr = (status, error, extra = {}) => json(status, {
    error, model: GEMINI_MODEL.id, thinkingLevel: defaultThinking.displayLevel, status, ttftMs: null, elapsedMs: elapsedMs(), ...extra
  });
  if (!configured()) return earlyErr(503, 'not_configured');
  let body;
  try { body = await request.json(); } catch (e) { return earlyErr(400, 'bad_request'); }
  if (!body || String(body.pass || '').trim() !== process.env.APP_PASSCODE.trim()) return earlyErr(401, 'bad_pass');
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!rawPrompt) return earlyErr(400, 'bad_request');
  if (rawPrompt.length > MAX_PROMPT) return earlyErr(413, 'prompt_too_large');
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length > MAX_IMAGES) return earlyErr(413, 'too_many_images');
  for (const im of images) {
    if (!im || !TYPES.has(im.type) || typeof im.data !== 'string' || !im.data) return earlyErr(400, 'image_rejected');
  }
  const search = body.search === true, light = body.light === true;
  const reqMode = typeof body.mode === 'string' ? body.mode.trim().toUpperCase() : '';
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';
  const requestedThinking = typeof body.thinkingLevel === 'string' ? body.thinkingLevel.trim() : '';
  const reqThinking = resolveApiThinking(requestedThinking, light);
  const appliedLevel = reqThinking.apiLevel;
  const levelLower = reqThinking.displayLevel;

  // 嚴格驗證模型（單一引擎 gemini-4-hydrogen；封鎖中國 AI、OpenRouter／NVIDIA／Mistral／Gemma 與 :free 模型）
  if (requestedModel) {
    try {
      assertAllowedModel(requestedModel);
    } catch (e) {
      return json(400, {
        error: 'model_not_allowed',
        model: requestedModel,
        thinkingLevel: levelLower,
        status: 400,
        ttftMs: null,
        elapsedMs: elapsedMs(),
        detail: short(e && e.message)
      });
    }
  }

  const prompt = normDash(rawPrompt);
  const isModeBRequest = reqMode === 'B' || /這是書籍拆解分析|這是封面、目錄或前言，用途是篩書。/.test(prompt);
  const enc = new TextEncoder();
  const sseFrame = o => 'data: ' + JSON.stringify(o) + '\n\n';
  const sseHeaders = {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no'
  };
  const sse = (lines, headers) => new Response(lines.map(sseFrame).join(''), {status: 200, headers});

  // ---------- Stage 1：模式 B（拆書主流程）直連 Gemini，零多餘外部請求；其餘視 search 旗標走獨立檢索 ----------
  let s1;
  if (reqMode === 'B') {
    s1 = {tier: 'direct', shortCircuit: false, l0Only: false, evidenceBlock: '', sources: []};
  } else {
    try {
      s1 = await runStage1({prompt, images, search, light, signal: request.signal, explicitQuery: typeof body.query === 'string' ? body.query : '', reqMode});
    } catch (e) {
      if (request.signal && request.signal.aborted) {
        return sse(
          [{error: 'cancelled', model: GEMINI_MODEL.id, thinkingLevel: levelLower, status: 0, ttftMs: null, elapsedMs: elapsedMs()}],
          {...sseHeaders, 'x-retrieval-tier': 'cancelled', 'x-reasoning-provider': 'none', 'x-thinking-level': levelLower}
        );
      }
      s1 = {tier: images.length ? 'user_text' : 'short_circuit', shortCircuit: !images.length && search && !light, evidenceBlock: '', sources: [], refusalText: buildShortCircuitText('', false)};
    }
  }

  const baseHeaders = {
    ...sseHeaders,
    'x-retrieval-tier': s1.tier,
    'x-provider-pool': s1.shortCircuit ? 'none' : GEMINI_MODEL.provider
  };

  // 零來源確定性短路：絕不呼叫 Stage 2
  if (s1.shortCircuit) {
    const scElapsed = elapsedMs();
    return sse([
      {t: s1.refusalText, ttftMs: scElapsed},
      {
        done: true, truncated: false, stop: 'short_circuit', sources: [],
        provider: 'none', model: 'short_circuit', thinkingLevel: levelLower,
        status: 200, ttftMs: scElapsed, elapsedMs: scElapsed, retrieval: 'short_circuit', skipped: [],
        debug: {retrieval: 'short_circuit', provider: 'none', model: 'short_circuit', thinkingLevel: levelLower, status: 200, ttftMs: scElapsed, elapsedMs: scElapsed, evidenceChars: 0}
      }
    ], {...baseHeaders, 'x-reasoning-provider': 'none', 'x-reasoning-model': 'short_circuit', 'x-thinking-level': levelLower});
  }

  // ---------- Stage 2：Google 官方 Gemini 4 Hydrogen（立即建立 SSE 串流，零緩衝轉發）----------
  const stage2Prompt = (light || s1.tier === 'direct') ? prompt
    : s1.evidenceBlock ? s1.evidenceBlock + '\n\n' + prompt
    : (search && s1.tier === 'user_text') ? (isModeBRequest && images.length ? MODE_B_IMAGE_NOTE : USER_SOURCE_NOTE) + prompt
    : prompt;

  let firstTokenAt = 0;
  const ttftMs = () => (firstTokenAt > 0 ? Math.max(0, firstTokenAt - reqStarted) : null);

  const errPayload = (e, fallbackModel) => {
    const modelId = (e && e.model) || fallbackModel || GEMINI_MODEL.id;
    return {
      error: errorCode(e),
      model: modelId,
      thinkingLevel: levelLower,
      status: httpStatusOf(e),
      ttftMs: ttftMs(),
      elapsedMs: elapsedMs(),
      detail: detailOf(e, modelId),
      retrieval: s1.tier
    };
  };

  const resHeaders = {
    ...baseHeaders,
    'x-reasoning-provider': GEMINI_MODEL.provider,
    'x-reasoning-model': GEMINI_MODEL.id,
    'x-thinking-level': levelLower
  };

  const streamAbort = new AbortController();
  const onReqAbort = () => streamAbort.abort(request.signal.reason);
  let closed = false;
  let keepAlive = null;
  let opened = null;
  let lastEmit = 0;

  const stopTimers = () => {
    if (keepAlive) { clearInterval(keepAlive); keepAlive = null; }
    if (request.signal) request.signal.removeEventListener('abort', onReqAbort);
  };

  const stream = new ReadableStream({
    async start(ctl) {
      const send = o => {
        if (closed) return;
        try {
          ctl.enqueue(enc.encode(sseFrame(o)));
          lastEmit = Date.now();
        } catch (e) {
          closed = true;
        }
      };

      if (request.signal) {
        if (request.signal.aborted) streamAbort.abort(request.signal.reason);
        else request.signal.addEventListener('abort', onReqAbort, {once: true});
      }

      // 立即送出首個 SSE thinking 狀態幀，不等 Google 回傳標頭即吐出 HTTP 200 與串流位元組
      send({status: 'thinking', model: GEMINI_MODEL.id, thinkingLevel: levelLower, ttftMs: null, elapsedMs: elapsedMs()});
      keepAlive = setInterval(() => {
        if (!closed && Date.now() - lastEmit >= KEEPALIVE_MS - 200) {
          send({status: 'thinking', model: GEMINI_MODEL.id, thinkingLevel: levelLower, ttftMs: ttftMs(), elapsedMs: elapsedMs()});
        }
      }, KEEPALIVE_MS);

      try {
        if (streamAbort.signal.aborted) {
          send({error: 'cancelled', model: GEMINI_MODEL.id, thinkingLevel: levelLower, status: 0, ttftMs: ttftMs(), elapsedMs: elapsedMs(), retrieval: s1.tier});
          return;
        }
        const rem = Math.max(2500, reqDeadline - Date.now());
        opened = await openGemini(images, stage2Prompt, streamAbort.signal, light, rem, appliedLevel);
        const sentThinkingLevel = opened.thinkingLevel;
        for await (const ev of opened.events) {
          if (closed) break;
          if (!ev) continue;
          if (ev.t) {
            if (!firstTokenAt) {
              firstTokenAt = Date.now();
              send({t: normDash(ev.t), ttftMs: ttftMs()});
            } else {
              send({t: normDash(ev.t)});
            }
          }
          else if (ev.end) {
            const resolvedModel = ev.model || opened.model || GEMINI_MODEL.id;
            if (ev.refused) {
              send({error: 'refused', detail: `${resolvedModel} 內容遭安全過濾`, model: resolvedModel, thinkingLevel: sentThinkingLevel, status: 200, ttftMs: ttftMs(), elapsedMs: elapsedMs(), retrieval: s1.tier});
            } else {
              const mergedSources = dedupeSources([...(s1.sources || []), ...(ev.sources || [])]);
              const doneElapsed = elapsedMs();
              const doneTtft = ttftMs();
              send({
                done: true, truncated: !!ev.truncated, stop: ev.stop || '',
                sources: mergedSources, provider: GEMINI_MODEL.provider, model: resolvedModel,
                requestedModel: GEMINI_MODEL.id, thinkingLevel: sentThinkingLevel,
                status: 200, ttftMs: doneTtft, elapsedMs: doneElapsed,
                retrieval: s1.tier, skipped: [],
                debug: {
                  retrieval: s1.tier, provider: GEMINI_MODEL.provider, model: resolvedModel,
                  requestedModel: GEMINI_MODEL.id, thinkingLevel: sentThinkingLevel,
                  status: 200, ttftMs: doneTtft, elapsedMs: doneElapsed,
                  maxOutputTokens: light ? GEMINI_MODEL.digestMaxOutputTokens : GEMINI_MODEL.maxOutputTokens,
                  evidenceChars: s1.evidenceBlock ? s1.evidenceBlock.length : 0
                }
              });
            }
          }
        }
      } catch (e) {
        if (streamAbort.signal.aborted) {
          send({error: 'cancelled', model: GEMINI_MODEL.id, thinkingLevel: levelLower, status: 0, ttftMs: ttftMs(), elapsedMs: elapsedMs(), retrieval: s1.tier});
        } else {
          send(errPayload(e, GEMINI_MODEL.id));
        }
      } finally {
        stopTimers();
        if (opened && opened.cleanup) opened.cleanup();
        if (!closed) {
          closed = true;
          try { ctl.close(); } catch (e) {}
        }
      }
    },
    cancel() {
      closed = true;
      stopTimers();
      streamAbort.abort();
      if (opened && opened.cleanup) opened.cleanup();
    }
  });
  return new Response(stream, {headers: resHeaders});
}


/* ==================== Stage 1：零成本獨立檢索管線 ==================== */

function makeScopedSignal(ms, outerSignal) {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(outerSignal.reason);
  if (outerSignal) {
    if (outerSignal.aborted) ctl.abort(outerSignal.reason);
    else outerSignal.addEventListener('abort', onAbort, {once: true});
  }
  const timer = setTimeout(() => ctl.abort(new ProviderError('server_timeout', 504, `後端等待回應逾時（超過 ${Math.round(ms / 1000)} 秒）`)), ms);
  const cleanup = () => {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
  };
  return {signal: ctl.signal, cleanup};
}

async function timedFetch(url, init, ms, outerSignal) {
  const {signal, cleanup} = makeScopedSignal(ms, outerSignal);
  try {
    return await fetch(url, {...init, signal});
  } finally {
    cleanup();
  }
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 32))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10) || 32))
    .replace(/\s+/g, ' ')
    .trim();
}

function isSafePublicUrl(u) {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (hasEnv('JINA_BASE_URL')) return true;
    const h = parsed.hostname.toLowerCase();
    if (h === 'localhost' || h === '0.0.0.0' || h === '[::1]' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch (e) { return false; }
}

function extractUrls(text) {
  const found = [];
  const re = /https?:\/\/[^\s"'<>）)」】\]，。；、]+/gi;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const u = m[0].replace(/[.,;:!?)]+$/, '');
    if (isSafePublicUrl(u) && !found.includes(u)) found.push(u);
    if (found.length >= 2) break;
  }
  return found;
}

function parsePromptContext(prompt, explicitQuery, reqMode) {
  const p = String(prompt || '');
  const isDigest = /^你是閱讀整理者。/.test(p);
  const isRecs = /^你是選書顧問。/.test(p);
  const isCollab = /^你是閱讀協作者/.test(p);
  const isScreenCollab = /這是封面、目錄或前言，用途是篩書。|這是書籍拆解分析/.test(p);
  const isInnerCollab = /這是內文頁。用戶已合上書，先自己寫了重述/.test(p);
  const isScreenMode = reqMode === 'B' || (reqMode !== 'A' && isScreenCollab);
  const isInnerMode = reqMode === 'A' || (reqMode !== 'B' && isInnerCollab);

  const rawExplicit = String(explicitQuery || '').trim();
  const cleanExplicit = rawExplicit.replace(/https?:\/\/\S+/g, '').trim();
  let userSegment = '', titleHint = '', query = cleanExplicit, screenQuery = '';

  if (isDigest) {
    userSegment = p;
  } else if (isRecs) {
    const gm = /^我當前要解決的問題：(.+)$/m.exec(p);
    const bm = /^已讀或已篩過的書：(.+)$/m.exec(p);
    const goal = gm ? gm[1].trim() : '';
    const books = bm && bm[1].trim() !== '暫無' ? [...bm[1].matchAll(/《([^》]+)》/g)].map(x => x[1]).slice(0, 2) : [];
    userSegment = goal;
    if (!query) query = goal ? `${goal} 新書 出版 book` : books.length ? `${books.join(' ')} 相關新書 book` : '2026 nonfiction new books 新書';
  } else if (isCollab) {
    const gm = /^用戶當前要解決的問題：(.+)$/m.exec(p);
    const tm = /^上一張圖的書名：([^；\n]+)/m.exec(p);
    const sm = /^用戶指明的(?:篩書|拆書)?書名／線索：(.+)$/m.exec(p);
    const nm = /這是內文頁。用戶已合上書，先自己寫了重述：\n「([\s\S]*?)」\n+(?:這本書的核心概念|開頭五行固定格式)/.exec(p);
    const goal = gm && gm[1].trim() !== '未提供' ? gm[1].trim() : '';
    const prevTitle = tm && !/^(沒有|未提供|未能判斷)$/.test(tm[1].trim()) ? tm[1].trim() : '';
    const screenHint = sm ? sm[1].trim() : '';
    const note = nm ? nm[1].trim() : '';
    if (isScreenMode) {
      // 模式 B（封面／目錄篩書）：只採用本次明確輸入的書名／作者線索，絕不誤拿「上一張圖的書名」去搜舊書
      const rawScreen = rawExplicit || screenHint;
      screenQuery = rawScreen.replace(/https?:\/\/\S+/g, '').trim();
      userSegment = [rawScreen, goal].filter(Boolean).join('\n');
      const inBook = /《([^》]{1,80})》/.exec(screenQuery);
      titleHint = (inBook && inBook[1].trim()) || screenQuery;
      query = screenQuery;
    } else {
      userSegment = [note, goal].filter(Boolean).join('\n');
      const inNoteBook = /《([^》]{1,80})》/.exec(userSegment);
      titleHint = (inNoteBook && inNoteBook[1].trim()) || prevTitle;
      if (!query) query = titleHint || note.slice(0, 60) || goal.slice(0, 60);
    }
  } else {
    userSegment = [rawExplicit, p].filter(Boolean).join('\n');
    const bm = /《([^》]{1,80})》/.exec(p) || /(?:^|\n)\s*書名\s*[:：]\s*([^\n；，。]{1,80})/.exec(p);
    const am = /(?:^|\n)\s*作者\s*[:：]\s*([^\n；，。]{1,60})/.exec(p);
    if (bm) titleHint = bm[1].replace(/[《》「」]/g, '').trim();
    const inferred = titleHint ? [titleHint, am ? am[1].trim() : ''].filter(Boolean).join(' ') : '';
    if (!query) {
      const stripped = p.replace(/https?:\/\/\S+/g, '').replace(/\[(?:已檢索確認|讀者貼入原文|未驗證—缺來源|原書主張|讀者拆解)\]/g, '').trim();
      query = inferred || stripped.split('\n')[0].slice(0, 80).trim();
    }
    if (isScreenMode) {
      screenQuery = cleanExplicit || inferred;
      if (!titleHint && cleanExplicit) titleHint = cleanExplicit;
    }
  }

  const urls = extractUrls(isCollab || isRecs ? userSegment : [rawExplicit, p].filter(Boolean).join('\n'));
  const textNoUrl = (isScreenMode ? screenQuery : userSegment.replace(/https?:\/\/\S+/g, '')).replace(/\s+/g, '');
  const hasExplicitSourceTag = /\[讀者貼入原文\]|(?:^|\n)\s*(?:原文|摘錄|目錄原文|內文|書摘)\s*[:：]/.test(userSegment);
  const hasSubstantialText = isDigest || (!isRecs && !isScreenMode && ((hasExplicitSourceTag && textNoUrl.length >= 30) || textNoUrl.length >= MIN_USER_SOURCE_CHARS));
  const allowCoverSearch = !!(isScreenMode && !isInnerMode && screenQuery && !hasSubstantialText);
  return {isDigest, isRecs, isCollab, isScreenMode, isInnerMode, allowCoverSearch, screenQuery, urls, hasSubstantialText, query: query.trim(), titleHint};
}

function isRelevantHit(query, candidate, isRecs) {
  const cand = String(candidate || '').toLowerCase();
  if (!cand.trim()) return false;
  if (isRecs) return true;
  const core = String(query || '').replace(/[《》〈〉「」『』"'()（）\[\]【】：:，,。.?？!！]/g, ' ').trim().toLowerCase();
  if (!core) return false;
  const cjk = core.replace(/[^\u4e00-\u9fff]/g, '');
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'book', 'books', 'review', 'summary', 'edition']);
  const words = core.replace(/[\u4e00-\u9fff]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !stop.has(w));
  if (cjk.length >= 2) {
    if (cjk.length <= 3 && cand.includes(cjk)) return true;
    if (cjk.length > 3) {
      const grams = [];
      for (let i = 0; i < cjk.length - 1; i++) grams.push(cjk.slice(i, i + 2));
      const hits = grams.filter(g => cand.includes(g)).length;
      const need = cjk.length <= 5 ? 1 : Math.min(2, Math.max(1, Math.ceil(grams.length * 0.3)));
      if (hits >= need) return true;
    }
    if (!words.length) return false;
  }
  if (!words.length) return cand.includes(core);
  const hits = words.filter(w => cand.includes(w)).length;
  return hits >= Math.min(2, words.length);
}

async function fetchJina(targetUrl, timeoutMs, outerSignal) {
  if (!isSafePublicUrl(targetUrl)) return null;
  const base = (process.env.JINA_BASE_URL || 'https://r.jina.ai/').replace(/\/?$/, '/');
  try {
    const r = await timedFetch(base + targetUrl, {
      headers: {'accept': 'text/plain, text/markdown;q=0.9, */*;q=0.8', 'user-agent': UA}
    }, timeoutMs, outerSignal);
    if (!r.ok) return null;
    const raw = await r.text();
    const titleMatch = /^Title:[ \t]*(.+)$/im.exec(raw);
    const cleaned = raw
      .replace(/^(?:Title|URL Source|Markdown Content|Published Time):[ \t]*.*$/gim, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 40) return null;
    return {
      layer: 'jina',
      label: '書評／網頁正文',
      title: (titleMatch ? titleMatch[1].trim() : targetUrl).slice(0, 140),
      uri: targetUrl,
      text: cleaned.slice(0, 2200),
      bodyChars: cleaned.length
    };
  } catch (e) {
    if (outerSignal && outerSignal.aborted) throw e;
    return null;
  }
}

async function fetchGoogleBooks(query, isRecs, signal) {
  const base = process.env.GOOGLE_BOOKS_URL || 'https://www.googleapis.com/books/v1/volumes';
  const keyParam = hasEnv('GOOGLE_BOOKS_API_KEY') ? `&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY.trim())}` : '';
  const orderParam = isRecs ? '&orderBy=newest' : '';
  const url = `${base}?q=${encodeURIComponent(query)}&maxResults=3&printType=books${orderParam}${keyParam}`;
  const r = await fetch(url, {headers: {'accept': 'application/json', 'user-agent': UA}, signal});
  if (!r.ok) return [];
  const data = await r.json();
  const out = [];
  for (const it of (data && Array.isArray(data.items) ? data.items : []).slice(0, 3)) {
    const v = (it && it.volumeInfo) || {};
    if (!v.title) continue;
    const authors = Array.isArray(v.authors) ? v.authors.join('、') : '';
    const year = v.publishedDate ? String(v.publishedDate).slice(0, 10) : '';
    const ids = Array.isArray(v.industryIdentifiers) ? v.industryIdentifiers : [];
    const isbnObj = ids.find(x => x && x.type === 'ISBN_13') || ids.find(x => x && x.identifier);
    const isbn = isbnObj ? isbnObj.identifier : '';
    const desc = decodeHtml(v.description || '').slice(0, 900);
    const fullTitle = v.subtitle ? `${v.title}：${v.subtitle}` : v.title;
    if (!isRelevantHit(query, `${fullTitle} ${authors} ${desc}`, isRecs)) continue;
    const uri = (v.infoLink || v.canonicalVolumeLink || '').replace(/^http:/, 'https:');
    const meta = [
      `書名：${fullTitle}`,
      authors ? `作者：${authors}` : '',
      year ? `初版／出版：${year}` : '',
      isbn ? `ISBN：${isbn}` : '',
      desc ? `簡介：${desc}` : ''
    ].filter(Boolean).join('｜');
    out.push({layer: 'L0', label: 'Google Books', title: fullTitle, uri, text: meta, bodyChars: desc.length});
  }
  return out;
}

async function fetchOpenLibrary(query, isRecs, signal) {
  const base = process.env.OPENLIBRARY_URL || 'https://openlibrary.org/search.json';
  const url = `${base}?q=${encodeURIComponent(query)}&limit=3&fields=key,title,subtitle,author_name,first_publish_year,isbn,first_sentence,subject`;
  const r = await fetch(url, {headers: {'accept': 'application/json', 'user-agent': UA}, signal});
  if (!r.ok) return [];
  const data = await r.json();
  const out = [];
  for (const d of (data && Array.isArray(data.docs) ? data.docs : []).slice(0, 3)) {
    if (!d || !d.title) continue;
    const fullTitle = d.subtitle ? `${d.title}: ${d.subtitle}` : d.title;
    const authors = Array.isArray(d.author_name) ? d.author_name.slice(0, 3).join('、') : '';
    const year = d.first_publish_year ? String(d.first_publish_year) : '';
    const isbn = Array.isArray(d.isbn) && d.isbn[0] ? String(d.isbn[0]) : '';
    const sent = Array.isArray(d.first_sentence) ? d.first_sentence[0] : (typeof d.first_sentence === 'string' ? d.first_sentence : '');
    const subj = Array.isArray(d.subject) ? d.subject.slice(0, 5).join('、') : '';
    const desc = [sent, subj ? `主題：${subj}` : ''].filter(Boolean).join('；').slice(0, 500);
    if (!isRelevantHit(query, `${fullTitle} ${authors} ${desc}`, isRecs)) continue;
    const uri = d.key ? `https://openlibrary.org${d.key}` : '';
    const meta = [
      `書名：${fullTitle}`,
      authors ? `作者：${authors}` : '',
      year ? `初版年：${year}` : '',
      isbn ? `ISBN：${isbn}` : '',
      desc ? `簡介：${desc}` : ''
    ].filter(Boolean).join('｜');
    out.push({layer: 'L0', label: 'Open Library', title: fullTitle, uri, text: meta, bodyChars: desc.length});
  }
  return out;
}

async function fetchWikipedia(lang, query, isRecs, signal) {
  const base = lang === 'zh'
    ? (process.env.WIKIPEDIA_ZH_URL || 'https://zh.wikipedia.org/w/api.php')
    : (process.env.WIKIPEDIA_EN_URL || 'https://en.wikipedia.org/w/api.php');
  const variant = lang === 'zh' ? '&variant=zh-tw' : '';
  const url = `${base}?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=2&prop=extracts&exintro=1&explaintext=1&exchars=800&format=json&utf8=1${variant}`;
  const r = await fetch(url, {headers: {'accept': 'application/json', 'user-agent': UA}, signal});
  if (!r.ok) return [];
  const data = await r.json();
  const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
  pages.sort((a, b) => (a.index || 99) - (b.index || 99));
  const out = [];
  for (const p of pages.slice(0, 2)) {
    if (!p || !p.title) continue;
    const extract = String(p.extract || '').replace(/\s+/g, ' ').trim().slice(0, 800);
    if (!extract || !isRelevantHit(query, `${p.title} ${extract}`, isRecs)) continue;
    const uri = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`;
    out.push({
      layer: 'L0',
      label: `Wikipedia(${lang})`,
      title: p.title,
      uri,
      text: `條目：${p.title}｜摘要：${extract}`,
      bodyChars: extract.length
    });
  }
  return out;
}

async function runL0(query, isRecs, outerSignal) {
  const {signal, cleanup} = makeScopedSignal(L0_TIMEOUT_MS, outerSignal);
  try {
    const tasks = [
      fetchGoogleBooks(query, isRecs, signal).catch(() => []),
      fetchOpenLibrary(query, isRecs, signal).catch(() => []),
      fetchWikipedia('zh', query, isRecs, signal).catch(() => []),
      fetchWikipedia('en', query, isRecs, signal).catch(() => [])
    ];
    const settled = await Promise.all(tasks);
    return settled.flat();
  } catch (e) {
    if (outerSignal && outerSignal.aborted) throw e;
    return [];
  } finally {
    cleanup();
  }
}

function unwrapDdgHref(href) {
  let h = String(href || '').replace(/&amp;/g, '&').trim();
  if (!h) return '';
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h, 'https://html.duckduckgo.com');
    if (u.hostname.includes('duckduckgo.com')) {
      if (u.pathname.includes('y.js') || u.searchParams.has('ad_provider')) return '';
      const uddg = u.searchParams.get('uddg');
      if (uddg) return uddg;
    }
    return /^https?:\/\//i.test(u.href) ? u.href : '';
  } catch (e) { return ''; }
}

function parseDdgHtml(html) {
  const s = String(html || '');
  if (!s || /anomaly-modal|cc=botnet|captcha/i.test(s)) return [];
  const results = [];
  const blocks = s.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1, 8);
  const scan = blocks.length ? blocks : [s];
  for (const b of scan) {
    const aRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = aRe.exec(b)) !== null) {
      const uri = unwrapDdgHref(m[1]);
      const title = decodeHtml(m[2]);
      if (!uri || !title || !isSafePublicUrl(uri)) continue;
      const after = b.slice(m.index);
      const sm = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/i.exec(after);
      const snippet = sm ? decodeHtml(sm[1]) : '';
      results.push({title, uri, snippet});
      if (results.length >= 5) return results;
    }
  }
  return results;
}

async function searchSerper(q, signal) {
  const url = process.env.SERPER_URL || 'https://google.serper.dev/search';
  const r = await fetch(url, {
    method: 'POST', signal,
    headers: {'X-API-KEY': process.env.SERPER_API_KEY.trim(), 'content-type': 'application/json', 'user-agent': UA},
    body: JSON.stringify({q, num: 5})
  });
  if (!r.ok) return [];
  const data = await r.json();
  return (Array.isArray(data && data.organic) ? data.organic : []).slice(0, 5)
    .filter(x => x && x.link && isSafePublicUrl(x.link))
    .map(x => ({title: String(x.title || x.link), uri: x.link, snippet: String(x.snippet || '')}));
}

async function searchSerpApi(q, signal) {
  const base = process.env.SERPAPI_URL || 'https://serpapi.com/search.json';
  const url = `${base}?engine=google&hl=zh-tw&q=${encodeURIComponent(q)}&num=5&api_key=${encodeURIComponent(process.env.SERPAPI_API_KEY.trim())}`;
  const r = await fetch(url, {headers: {'accept': 'application/json', 'user-agent': UA}, signal});
  if (!r.ok) return [];
  const data = await r.json();
  const out = [];
  const kg = data && data.knowledge_graph;
  if (kg && kg.title && kg.description) {
    const kgLink = (kg.source && kg.source.link) || kg.website || '';
    if (kgLink && isSafePublicUrl(kgLink)) {
      out.push({title: String(kg.title), uri: kgLink, snippet: String(kg.description)});
    }
  }
  for (const x of (Array.isArray(data && data.organic_results) ? data.organic_results : []).slice(0, 5)) {
    if (x && x.link && isSafePublicUrl(x.link)) {
      out.push({title: String(x.title || x.link), uri: x.link, snippet: String(x.snippet || '')});
    }
  }
  return out.slice(0, 5);
}

async function searchDdg(q, signal) {
  const base = process.env.DDG_HTML_URL || 'https://html.duckduckgo.com/html/';
  const sep = base.includes('?') ? '&' : '?';
  const r = await fetch(`${base}${sep}q=${encodeURIComponent(q)}`, {
    headers: {
      'accept': 'text/html,application/xhtml+xml',
      'accept-language': 'zh-TW,zh-HK;q=0.9,zh;q=0.8,en;q=0.7',
      'user-agent': UA
    },
    signal
  });
  if (!r.ok) return [];
  return parseDdgHtml(await r.text());
}

async function runL1(query, isRecs, outerSignal) {
  const started = Date.now(), deadline = started + L1_TIMEOUT_MS;
  const {signal, cleanup} = makeScopedSignal(L1_TIMEOUT_MS, outerSignal);
  try {
    const searchQuery = isRecs ? `${query} 書評 出版` : `${query} 目錄 書評 核心主張`;
    let hits = [], engineTag = '';
    if (hasEnv('SERPER_API_KEY')) {
      hits = await searchSerper(searchQuery, signal).catch(() => []);
      if (hits.length) engineTag = 'serper';
    }
    if (!hits.length && hasEnv('SERPAPI_API_KEY')) {
      hits = await searchSerpApi(searchQuery, signal).catch(() => []);
      if (hits.length) engineTag = 'serpapi';
    }
    if (!hits.length) {
      hits = await searchDdg(searchQuery, signal).catch(() => []);
      if (hits.length) engineTag = 'ddg';
    }
    hits = hits.filter(h => isRelevantHit(query, `${h.title} ${h.snippet}`, isRecs));
    if (!hits.length) return {items: [], tag: ''};

    const topUrls = [];
    for (const h of hits) {
      if (h.uri && !/\.(pdf|zip|epub)(\?|$)/i.test(h.uri) && !topUrls.includes(h.uri)) topUrls.push(h.uri);
      if (topUrls.length >= 2) break;
    }

    let jinaFetched = [];
    const rem = deadline - Date.now();
    if (topUrls.length && rem > 450) {
      const settled = await Promise.all(topUrls.map(u => fetchJina(u, rem, signal).catch(() => null)));
      jinaFetched = settled.filter(Boolean);
    }
    const jinaByUri = new Map(jinaFetched.map(j => [j.uri, j]));
    const items = hits.slice(0, 4).map(h => {
      const jf = jinaByUri.get(h.uri);
      const text = jf
        ? `標題：${h.title}｜書評／目錄正文：${jf.text}`
        : `標題：${h.title}${h.snippet ? `｜摘要：${h.snippet}` : ''}`;
      return {
        layer: 'L1',
        label: jf ? `${engineTag}+jina` : engineTag,
        title: h.title,
        uri: h.uri,
        text,
        bodyChars: jf ? jf.bodyChars : (h.snippet || '').length
      };
    });
    return {items, tag: jinaFetched.length ? `${engineTag}+jina` : engineTag};
  } catch (e) {
    if (outerSignal && outerSignal.aborted) throw e;
    return {items: [], tag: ''};
  } finally {
    cleanup();
  }
}

function normUriKey(u) {
  return String(u || '').trim().replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
}

function dedupeItems(items) {
  const seenUri = new Set(), seenText = new Set(), out = [];
  for (const it of items) {
    if (!it || !it.text) continue;
    const uk = it.uri ? normUriKey(it.uri) : '';
    const tk = String(it.title || '').toLowerCase().slice(0, 40) + '|' + String(it.text).slice(0, 80).toLowerCase();
    if ((uk && seenUri.has(uk)) || seenText.has(tk)) continue;
    if (uk) seenUri.add(uk);
    seenText.add(tk);
    out.push(it);
  }
  return out;
}

function dedupeSources(sources) {
  const map = new Map();
  for (const s of sources) {
    if (!s || !/^https?:\/\//i.test(s.uri || '')) continue;
    const k = normUriKey(s.uri);
    if (!map.has(k) && map.size < 20) map.set(k, {title: String(s.title || s.uri).slice(0, 200), uri: s.uri});
  }
  return [...map.values()];
}

function buildEvidencePack(rawItems, l0Only, isScreenMode = false) {
  const items = dedupeItems(rawItems).slice(0, 6);
  if (!items.length) return '';
  const intro = l0Only
    ? (isScreenMode
      ? '（系統檢索證據包 — 僅命中 L0 公共書目底盤，缺章節與深層論點：以下書目屬 [已檢索確認]。請以區塊 0 的「辨識把握度」把關：若對該書實際內容把握度為「高／中」，可結合附圖可見的 [讀者貼入原文] 完整輸出區塊 1 至區塊 3，但不捏造未驗證之具體章節／數據（缺處標 [未驗證—缺來源]）；若圖片模糊或該書冷門／新書導致把握度為「低」，必須明確標示「資訊不足／無法確認：無法確認全書內容，建議補拍目錄頁、封底簡介或貼上段落再分析」並標 [未驗證—缺來源]，立刻停止硬編內容，嚴禁杜撰章節、作者觀點、「書中重點」與「6 個核心概念」。節內嚴禁使用粗方括號符號：\n'
      : '（系統檢索證據包 — 僅命中 L0 公共書目底盤，缺章節與深層論點：以下書目屬 [已檢索確認]。強制規則：你只能輸出下方已確認的基本書目事實及附圖／貼入原文明確可見的 [讀者貼入原文] 內容；凡涉及未查證且附圖未展示的全書核心論點、章節內容、核心概念或批評，必須一律標註 [未驗證—缺來源] 並硬拒答，嚴禁憑模型記憶補完，並在下一步提示用戶補拍目錄／前言或貼上任一篇書評網址。節內嚴禁使用粗方括號符號：\n')
    : '（系統檢索證據包 — Stage 1 獨立檢索完成，以下編號資料均屬 [已檢索確認]；你處於純推理階段，嚴禁腦補證據包與讀者原文以外的書本事實，缺來源處一律標 [未驗證—缺來源]，節內嚴禁使用粗方括號符號：\n';
  const outro = '\n）';
  const budget = MAX_EVIDENCE - intro.length - outro.length;
  const lines = [];
  let used = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const srcRef = it.uri ? `${it.label} ${it.uri}` : it.label;
    const prefix = `[來源${i + 1}] [已檢索確認]（${srcRef}）`;
    const remain = budget - used - (lines.length ? 1 : 0);
    if (remain <= prefix.length + 24) break;
    const slotsLeft = items.length - i;
    const fairSlot = slotsLeft <= 1 ? remain : Math.max(260, Math.floor(remain / slotsLeft));
    const bodyCap = Math.min(fairSlot - prefix.length, remain - prefix.length);
    if (bodyCap < 20) break;
    let body = String(it.text || '').replace(/\s+/g, ' ').trim();
    if (body.length > bodyCap) body = body.slice(0, Math.max(10, bodyCap - 1)) + '…';
    const line = prefix + body;
    lines.push(line);
    used += line.length + (lines.length > 1 ? 1 : 0);
  }
  let pack = intro + lines.join('\n') + outro;
  if (pack.length > MAX_EVIDENCE) pack = pack.slice(0, MAX_EVIDENCE - 2) + '…）';
  return pack;
}

function buildShortCircuitText(titleHint, isRecs) {
  if (isRecs) {
    return '[未驗證—缺來源] 目前獨立檢索（公共書目與網頁檢索）均未取得可驗證的近期出版新書來源，依確定性事實閘門硬拒答、不呼叫模型腦補書訊。請稍後按「更新推介」再試，或在「當前要解決的問題」填入更具體的主題關鍵字。';
  }
  return [
    `書名：${titleHint || '未能判斷'}｜作者：未能判斷｜辨識把握度：低`,
    '類型：未能判斷',
    '資訊不足／無法確認：無法確認全書內容，建議補拍目錄頁、封底簡介或貼上段落再分析',
    '',
    '【區塊 1：原書視角】',
    '[未驗證—缺來源] 資訊不足／無法確認：無可用讀者原文或圖片，且 Stage 1 獨立檢索（直讀網址、L0 公共書目、L1 網頁檢索）全數無有效命中。後端已執行零來源確定性短路硬拒答，停止硬編內容，絕不杜撰章節、作者觀點、「書中重點」與「6 個核心概念」。',
    '',
    '【區塊 2：以我角度】',
    '[未驗證—缺來源] 資訊不足／無法確認：缺乏可驗證的原書內容與來源，暫不推演五步閱讀管線。請先補拍目錄頁、封底簡介或內文段落（最多 3 張），或貼上書評網址（http:// 或 https://）後再分析。',
    '',
    '【區塊 3：蘇格拉底式提問】',
    '1. 在尚未拿到這本書的目錄或核心段落之前，你原本預期它能解決哪一個具體問題？如果找不到證據，你要改用什麼標準決定是否繼續花時間讀它？',
    '2. 若只允許補拍最關鍵的一頁（目錄、封底或一頁正文）來判斷此書是否值得投資數小時，你會選哪一頁？理由是什麼？'
  ].join('\n');
}

async function runStage1({prompt, images, search, light, signal, explicitQuery, reqMode}) {
  const hasImages = images.length > 0;
  if (!search || light) {
    return {tier: 'user_text', shortCircuit: false, l0Only: false, evidenceBlock: '', sources: []};
  }
  const ctx = parsePromptContext(prompt, explicitQuery, reqMode);
  const hasDirectSource = hasImages || ctx.hasSubstantialText;

  // 分流 B：直讀用戶輸入內的 http(s):// 書評網址（最多 2 個，4.5s 逾時）
  let jinaItems = [];
  if (ctx.urls.length) {
    const settled = await Promise.all(ctx.urls.slice(0, 2).map(u => fetchJina(u, JINA_TIMEOUT_MS, signal)));
    jinaItems = settled.filter(Boolean);
  }

  // 分流 A：內文頁圖片（模式 A）、未附書名之目錄圖片或足夠長度貼入原文 → 跳過網頁搜尋，直接進入 Stage 2
  // 例外：模式 B 僅拍封面且明確附帶書名／作者文字（ctx.allowCoverSearch）時，繼續往下走 L0＋L1 補齊證據包
  if (hasDirectSource && !ctx.allowCoverSearch) {
    if (jinaItems.length) {
      return {
        tier: hasImages && ctx.isScreenMode ? 'cover+url_jina' : 'url_jina',
        shortCircuit: false,
        l0Only: false,
        evidenceBlock: buildEvidencePack(jinaItems, false),
        sources: dedupeSources(jinaItems)
      };
    }
    return {tier: 'user_text', shortCircuit: false, l0Only: false, evidenceBlock: '', sources: []};
  }

  // 無原文／圖片（且非封面附書名補位），但分流 B 已成功抓回書評網址正文 → 標 [已檢索確認] 進入 Stage 2
  if (!ctx.allowCoverSearch && jinaItems.length) {
    return {
      tier: 'url_jina',
      shortCircuit: false,
      l0Only: false,
      evidenceBlock: buildEvidencePack(jinaItems, false),
      sources: dedupeSources(jinaItems)
    };
  }

  // 無有效查詢字：若有附圖則退回 user_text 保留圖片分析；若無附圖則確定性短路
  if (!ctx.query) {
    if (hasImages) return {tier: 'user_text', shortCircuit: false, l0Only: false, evidenceBlock: '', sources: []};
    return {tier: 'short_circuit', shortCircuit: true, l0Only: false, evidenceBlock: '', sources: [], refusalText: buildShortCircuitText(ctx.titleHint, ctx.isRecs)};
  }

  // L0：公共書目底盤（Google Books + Open Library + Wikipedia zh/en，並行 2.5s 逾時）
  const l0Items = await runL0(ctx.query, ctx.isRecs, signal);
  const l0BodyChars = l0Items.reduce((n, x) => n + (x.bodyChars || 0), 0);

  // L1：網頁補位層（L0 有效資訊不足以支撐深層推理時觸發；優先 Serper / SerpApi，預設免 Key DDG + Jina，總逾時 4.5s）
  let l1 = {items: [], tag: ''};
  const jinaBodyChars = jinaItems.reduce((n, x) => n + (x.bodyChars || 0), 0);
  if (ctx.isRecs || (l0BodyChars + jinaBodyChars) < 1200) {
    l1 = await runL1(ctx.query, ctx.isRecs, signal);
  }

  const all = dedupeItems([...jinaItems, ...l0Items, ...l1.items]);
  if (!all.length) {
    // 若已有封面／書頁附圖（如模式 B），外部檢索零命中時退回 user_text 保留圖片分析，不丟棄附圖
    if (hasImages) {
      return {tier: 'user_text', shortCircuit: false, l0Only: false, evidenceBlock: '', sources: []};
    }
    return {
      tier: 'short_circuit',
      shortCircuit: true,
      l0Only: false,
      evidenceBlock: '',
      sources: [],
      refusalText: buildShortCircuitText(ctx.titleHint, ctx.isRecs)
    };
  }

  const l0Only = l0Items.length > 0 && !l1.items.length && !jinaItems.length && l0BodyChars < 1200 && !ctx.isRecs;
  const tierParts = [
    jinaItems.length ? 'url_jina' : '',
    l0Items.length ? 'L0' : '',
    l1.items.length ? `L1(${l1.tag})` : ''
  ].filter(Boolean);
  const tier = (hasImages && ctx.isScreenMode ? 'cover+' : '') + (tierParts.join('+') || 'L0');
  return {
    tier,
    shortCircuit: false,
    l0Only,
    evidenceBlock: buildEvidencePack(all, l0Only, ctx.isScreenMode),
    sources: dedupeSources(all)
  };
}

/* ==================== Stage 2：Google 官方 Gemini 4 Hydrogen ==================== */

function normalizeAbortTimeout(e, signal, outerSignal, timeoutMs, modelId) {
  if (outerSignal && outerSignal.aborted) return null;
  if (signal && signal.aborted) {
    return signal.reason instanceof ProviderError
      ? signal.reason
      : new ProviderError('server_timeout', 504, `後端等待 Gemini 回應逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`, modelId);
  }
  if (e && (e.name === 'AbortError' || e.name === 'TimeoutError' || /this operation was aborted/i.test(e.message || ''))) {
    return new ProviderError('server_timeout', 504, `後端等待 Gemini 回應逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`, modelId);
  }
  return null;
}

async function openGemini(images, prompt, outerSignal, light, remMs, appliedLevel) {
  const httpOptions = {retryOptions: {attempts: 1}};
  if (process.env.GEMINI_BASE_URL) httpOptions.baseUrl = process.env.GEMINI_BASE_URL;
  const ai = new GoogleGenAI({apiKey: process.env.GEMINI_API_KEY.trim(), httpOptions});
  const parts = [...images.map(im => ({inlineData: {mimeType: im.type, data: im.data}})), {text: prompt}];
  const thinkingLevel = appliedLevel || resolveApiThinking('', light).apiLevel;
  const maxOutputTokens = light ? GEMINI_MODEL.digestMaxOutputTokens : GEMINI_MODEL.maxOutputTokens;
  const baseTimeout = Number(process.env.PROVIDER_TIMEOUT_MS) || GEMINI_TIMEOUT_MS;
  const timeoutMs = remMs ? Math.min(baseTimeout, remMs) : baseTimeout;
  const model = GEMINI_MODEL.id;
  // gemini-4-hydrogen 預設 thinkingLevel: "MEDIUM"，僅允許手動切換 "LOW"；不可傳 thinkingBudget、MINIMAL、temperature、topP、topK 或 candidateCount
  const config = {maxOutputTokens, thinkingConfig: {thinkingLevel}};

  const {signal, cleanup} = makeScopedSignal(timeoutMs, outerSignal);
  let cleaned = false;
  const safeCleanup = () => { if (!cleaned) { cleaned = true; cleanup(); } };
  try {
    const res = await ai.models.generateContentStream({
      model,
      contents: [{role: 'user', parts}],
      config: {...config, abortSignal: signal}
    });
    return {
      name: GEMINI_MODEL.provider,
      model,
      thinkingLevel: String(config.thinkingConfig.thinkingLevel).toLowerCase(),
      cleanup: safeCleanup,
      events: geminiEvents(res, model, safeCleanup, signal, outerSignal, timeoutMs)
    };
  } catch (e) {
    const timeoutErr = normalizeAbortTimeout(e, signal, outerSignal, timeoutMs, model);
    safeCleanup();
    if (outerSignal && outerSignal.aborted) throw e;
    if (timeoutErr) throw timeoutErr;
    throw e;
  }
}

async function* geminiEvents(res, requestedModel, cleanup, signal, outerSignal, timeoutMs) {
  let finish = '', blocked = '', got = false, actualModel = '';
  try {
    for await (const chunk of res) {
      if (chunk && typeof chunk.modelVersion === 'string' && chunk.modelVersion.trim()) {
        actualModel = chunk.modelVersion.trim();
      }
      if (chunk && chunk.promptFeedback && chunk.promptFeedback.blockReason) blocked = chunk.promptFeedback.blockReason;
      const c = chunk && chunk.candidates && chunk.candidates[0];
      if (c && c.finishReason) finish = c.finishReason;
      const t = chunk && chunk.text;
      if (t) { got = true; yield {t}; }
    }
  } catch (e) {
    const timeoutErr = normalizeAbortTimeout(e, signal, outerSignal, timeoutMs || GEMINI_TIMEOUT_MS, actualModel || requestedModel);
    if (timeoutErr) throw timeoutErr;
    throw e;
  } finally {
    if (cleanup) cleanup();
  }
  const resolvedModel = actualModel || requestedModel;
  if (!got && !blocked && !BLOCKED.has(finish)) {
    throw new ProviderError('upstream', 0, `${resolvedModel} 沒有回覆內容 ${finish}`.trim(), resolvedModel);
  }
  yield {end: true, truncated: finish === 'MAX_TOKENS', refused: !!blocked || BLOCKED.has(finish), stop: finish, model: resolvedModel, sources: []};
}

function innerMessage(m) {
  let t = String(m || '');
  for (let i = 0; i < 4; i++) {
    const k = t.indexOf('{');
    if (k < 0) break;
    try {
      const j = JSON.parse(t.slice(k));
      const msg = (j.error && (j.error.message || j.error.code)) || j.message;
      if (!msg || typeof msg !== 'string') break;
      t = msg;
    } catch (e) {
      const mm = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
      if (mm) t = mm[1].replace(/\\n/g, ' ').replace(/\\"/g, '"');
      break;
    }
  }
  return t;
}

function detailOf(e, p) {
  if (!e) return p || '';
  const st = e.status ? ' ' + e.status : '';
  const raw = innerMessage(e.detail || e.message || '');
  const isRate = errorCode(e) === 'rate_limited' || e.status === 429;
  const limitHint = isRate
    ? (/perday|per day|daily|\brpd\b/i.test(raw) ? '[每日上限] ' : /perminute|per minute|minute|\brpm\b/i.test(raw) ? '[每分鐘上限] ' : '')
    : '';
  return short(`${p || ''}${st} ${limitHint}${raw}`.trim());
}

function errorCode(e) {
  if (!e) return 'upstream';
  if (e.name === 'AbortError') return 'cancelled';
  if (e.name === 'TimeoutError') return 'server_timeout';
  if (e instanceof ProviderError) return e.code === 'timeout' ? 'server_timeout' : e.code;
  if (e instanceof ApiError) {
    const msg = `${e.message || ''} ${innerMessage(e.message || '')}`;
    if ((e.status === 400 || e.status === 403) && LOCATION_BLOCK_RE.test(msg)) return 'region_blocked';
    if (e.status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return 'rate_limited';
    if (e.status === 400 && /api key/i.test(msg)) return 'server_key';
    if (e.status === 401 || e.status === 403) return 'server_key';
    if (e.status === 404) return 'model_unavailable';
    if (e.status === 400) return /image|mime/i.test(msg) ? 'image_rejected' : 'bad_request';
    return 'upstream';
  }
  return 'network';
}

