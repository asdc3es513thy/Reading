// Vercel 函數：Stage 1（零成本獨立檢索）→ Stage 2（OpenRouter NVIDIA 免費模型，嚴格排除中國 AI 與付費模型，禁止靜默切換）。
// 1. 主力引擎：nvidia/nemotron-3.5-super-vl:free（文字＋圖片＋影片）；純文字批次／手動備援：nvidia/nemotron-3.5-lightning:free（純文字）。
// 2. Stage 1 管線（全程免付費搜尋 Key）：
//    - 分流 A（user_text）：內文頁圖片（模式 A）、未附書名之目錄圖片或足夠長度貼入原文，跳過外部網頁搜尋，標記 [讀者貼入原文] 直入 Stage 2。
//    - 模式 B 封面篩書補位（cover+L0+L1）：僅拍封面的篩書圖片（模式 B）若附帶書名／作者文字（body.query 或提示詞指明），允許走 L0 ＋ L1（Serper / SerpApi / DDG+Jina）補齊 [已檢索確認] 證據包；若外部零命中則退回 user_text 保留圖片分析。
//    - 分流 B（url_jina）：輸入含 http(s):// 網址時，經免 Key 的 https://r.jina.ai/{url}（4.5 秒逾時，最多 2 個）抓取乾淨正文，標 [已檢索確認]。
//    - L0 公共書目底盤（並行 2.5 秒逾時）：Google Books（GOOGLE_BOOKS_API_KEY 可選）＋ Open Library（合規 User-Agent）＋ Wikipedia（zh / en）。
//    - L1 網頁補位層（條件觸發，4.5 秒逾時）：L0 不足以支撐深層推理時觸發；優先 SERPER_API_KEY / SERPAPI_API_KEY，預設免 Key 查 DuckDuckGo HTML 再用 r.jina.ai 抓前 1–2 篇書評正文；限流或逾時靜默放棄。
// 3. 確定性事實閘門：無原文/圖片且 Stage 1 零命中時，後端直接回傳 [未驗證—缺來源] 硬拒答（short_circuit），絕不呼叫 Stage 2；僅命中 L0 時強制只輸出已確認書目與附圖可見原文，其餘標 [未驗證—缺來源]；證據包去重編號後硬截斷於 3,500 字元內。
import {MODELS, OPENROUTER_CONFIG, VERCEL_REGION, ALLOWED_MODEL_IDS, assertAllowedModel, selectModel} from './models.js';

ALLOWED_MODEL_IDS.forEach(assertAllowedModel);

export const maxDuration = 180;

const MAX_IMAGES = 4;
const MAX_PROMPT = 60000;
const MAX_EVIDENCE = 3500;
const MIN_USER_SOURCE_CHARS = 200;
const L0_TIMEOUT_MS = 2500;
const L1_TIMEOUT_MS = 4500;
const JINA_TIMEOUT_MS = 4500;
const OPENROUTER_TIMEOUT_MS = OPENROUTER_CONFIG.serverTimeoutMs;
const TOTAL_BUDGET_MS = OPENROUTER_CONFIG.totalBudgetMs;
const UA = 'ReadingLog/1.0 (+https://github.com/asdc3es513thy/Reading; zero-cost-book-verification)';

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const USER_SOURCE_NOTE = '（系統檢索註：本次已有書頁圖片或足夠長度的貼入原文（檢索層級：user_text），已跳過外部網頁搜尋。所有書本事實僅限依據附圖或貼入原文並標註 [讀者貼入原文]；凡附圖與貼入原文未展示的章節、論點、數據或批評，一律標註 [未驗證—缺來源] 並硬拒答，嚴禁憑模型記憶腦補。）\n\n';

const json = (status, body, extraHeaders = {}) => new Response(JSON.stringify(body), {
  status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders}
});
const hasEnv = k => !!(process.env[k] && String(process.env[k]).trim());
const configured = () => !!(hasEnv('OPENROUTER_API_KEY') && hasEnv('APP_PASSCODE'));

class ProviderError extends Error {
  constructor(code, status, detail, model = '') {
    super(code); this.code = code; this.status = status; this.detail = detail || ''; this.model = model || '';
  }
}
const short = m => String(m || '').replace(/\s+/g, ' ').slice(0, 280);
const normDash = s => String(s || '').replace(/\[未驗證[—\-–―]+缺來源\]/g, '[未驗證—缺來源]');
const httpStatusOf = e => (e && typeof e.status === 'number' && e.status > 0) ? e.status : 0;

export function GET() {
  return json(200, {
    app: '睇書記錄',
    configured: configured(),
    maxImages: MAX_IMAGES,
    providers: hasEnv('OPENROUTER_API_KEY') ? [OPENROUTER_CONFIG.provider] : [],
    model: MODELS.primary.id,
    modelName: MODELS.primary.label,
    fastModel: MODELS.fastText.id,
    fastModelName: MODELS.fastText.label,
    region: VERCEL_REGION,
    maxDuration,
    serverTimeoutMs: OPENROUTER_CONFIG.serverTimeoutMs,
    fetchTimeoutMs: OPENROUTER_CONFIG.fetchTimeoutMs,
    digestBatchSize: OPENROUTER_CONFIG.digestBatchSize,
    digestGapMs: OPENROUTER_CONFIG.digestGapMs
  });
}

export async function POST(request) {
  const reqStarted = Date.now();
  const elapsedMs = () => Math.max(0, Date.now() - reqStarted);
  const reqDeadline = reqStarted + (Number(process.env.TOTAL_BUDGET_MS) || TOTAL_BUDGET_MS);
  if (!configured()) return json(503, {error: 'not_configured'});
  let body;
  try { body = await request.json(); } catch (e) { return json(400, {error: 'bad_request'}); }
  if (!body || String(body.pass || '').trim() !== process.env.APP_PASSCODE.trim()) return json(401, {error: 'bad_pass'});
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!rawPrompt) return json(400, {error: 'bad_request'});
  if (rawPrompt.length > MAX_PROMPT) return json(413, {error: 'prompt_too_large'});
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length > MAX_IMAGES) return json(413, {error: 'too_many_images'});
  for (const im of images) {
    if (!im || !TYPES.has(im.type) || typeof im.data !== 'string' || !im.data) return json(400, {error: 'image_rejected'});
  }
  const search = body.search === true, light = body.light === true;
  const reqMode = typeof body.mode === 'string' ? body.mode.trim().toUpperCase() : '';
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';

  // 嚴格驗證模型（封鎖中國 AI、排除 nemotron-3-ultra-550b / Gemini / Mistral、禁止無 :free 付費模型、純文字模型禁收圖片）
  let selectedModel;
  try {
    selectedModel = selectModel({light, requestedModel, hasImages: images.length > 0});
  } catch (e) {
    if (e && e.code === 'image_not_supported') {
      return json(400, {error: 'image_not_supported', model: MODELS.fastText.id, status: 400, elapsedMs: elapsedMs(), detail: e.message});
    }
    return json(400, {error: 'model_not_allowed', model: requestedModel, status: 400, elapsedMs: elapsedMs(), detail: short(e && e.message)});
  }

  const prompt = normDash(rawPrompt);
  const enc = new TextEncoder();
  const ndjson = (lines, headers) => new Response(lines.map(o => JSON.stringify(o) + '\n').join(''), {status: 200, headers});

  // ---------- Stage 1：零成本獨立檢索與確定性事實閘門 ----------
  let s1;
  try {
    s1 = await runStage1({prompt, images, search, light, signal: request.signal, explicitQuery: typeof body.query === 'string' ? body.query : '', reqMode});
  } catch (e) {
    if (request.signal && request.signal.aborted) {
      return ndjson([{error: 'cancelled', model: selectedModel.id, status: 0, elapsedMs: elapsedMs()}], {'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-retrieval-tier': 'cancelled', 'x-reasoning-provider': 'none'});
    }
    s1 = {tier: images.length ? 'user_text' : 'short_circuit', shortCircuit: !images.length && search && !light, evidenceBlock: '', sources: [], refusalText: buildShortCircuitText('', false)};
  }

  const baseHeaders = {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
    'x-retrieval-tier': s1.tier,
    'x-provider-pool': s1.shortCircuit ? 'none' : OPENROUTER_CONFIG.provider
  };

  // 零來源確定性短路：絕不呼叫任何 Stage 2 模型
  if (s1.shortCircuit) {
    return ndjson([
      {t: s1.refusalText},
      {
        done: true, truncated: false, stop: 'short_circuit', sources: [],
        provider: 'none', model: 'short_circuit', retrieval: 'short_circuit', skipped: [],
        debug: {retrieval: 'short_circuit', provider: 'none', model: 'short_circuit', evidenceChars: 0}
      }
    ], {...baseHeaders, 'x-reasoning-provider': 'none', 'x-reasoning-model': 'short_circuit'});
  }

  // ---------- Stage 2：OpenRouter NVIDIA 免費模型（禁止靜默偷換模型）----------
  const stage2Prompt = light ? prompt
    : s1.evidenceBlock ? s1.evidenceBlock + '\n\n' + prompt
    : (search && s1.tier === 'user_text') ? USER_SOURCE_NOTE + prompt
    : prompt;

  const errPayload = (e, fallbackModel) => {
    const modelId = (e && e.model) || fallbackModel || selectedModel.id;
    return {
      error: errorCode(e),
      model: modelId,
      status: httpStatusOf(e),
      elapsedMs: elapsedMs(),
      detail: detailOf(e, modelId),
      retrieval: s1.tier
    };
  };

  let opened;
  try {
    const rem = Math.max(2500, reqDeadline - Date.now());
    opened = await openOpenRouter(selectedModel, images, stage2Prompt, request.signal, light, rem);
  } catch (e) {
    if (request.signal && request.signal.aborted) {
      return ndjson([{error: 'cancelled', model: selectedModel.id, status: 0, elapsedMs: elapsedMs(), retrieval: s1.tier}], {...baseHeaders, 'x-reasoning-provider': OPENROUTER_CONFIG.provider, 'x-reasoning-model': selectedModel.id});
    }
    return ndjson([errPayload(e, selectedModel.id)], {...baseHeaders, 'x-reasoning-provider': OPENROUTER_CONFIG.provider, 'x-reasoning-model': selectedModel.id});
  }

  const resHeaders = {
    ...baseHeaders,
    'x-reasoning-provider': opened.name,
    'x-reasoning-model': opened.model
  };
  const stream = new ReadableStream({
    async start(ctl) {
      const send = o => ctl.enqueue(enc.encode(JSON.stringify(o) + '\n'));
      const emitEv = ev => {
        if (!ev) return;
        if (ev.status) send({status: ev.status, model: ev.model || selectedModel.id});
        else if (ev.t) send({t: normDash(ev.t)});
        else if (ev.end) {
          const resolvedModel = ev.model || opened.model;
          if (ev.refused) send({error: 'refused', detail: `${resolvedModel} 內容遭安全過濾`, model: resolvedModel, status: 200, elapsedMs: elapsedMs(), retrieval: s1.tier});
          else {
            const mergedSources = dedupeSources([...(s1.sources || []), ...(ev.sources || [])]);
            send({
              done: true, truncated: !!ev.truncated, stop: ev.stop || '',
              sources: mergedSources, provider: opened.name, model: resolvedModel, requestedModel: selectedModel.id,
              retrieval: s1.tier, skipped: [],
              debug: {retrieval: s1.tier, provider: opened.name, model: resolvedModel, requestedModel: selectedModel.id, evidenceChars: s1.evidenceBlock ? s1.evidenceBlock.length : 0}
            });
          }
        }
      };
      // 立即送出 thinking 狀態，避免等待首字期間串流完全靜默
      send({status: 'thinking', model: selectedModel.id});
      try {
        for await (const ev of opened.events) {
          emitEv(ev);
        }
      } catch (e) {
        if (request.signal && request.signal.aborted) send({error: 'cancelled', model: selectedModel.id, status: 0, elapsedMs: elapsedMs(), retrieval: s1.tier});
        else send(errPayload(e, selectedModel.id));
      } finally {
        if (opened.cleanup) opened.cleanup();
      }
      ctl.close();
    },
    cancel() {
      if (opened.cleanup) opened.cleanup();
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
  const isScreenCollab = /這是封面、目錄或前言，用途是篩書。/.test(p);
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
    const sm = /^用戶指明的篩書書名／線索：(.+)$/m.exec(p);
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

function buildEvidencePack(rawItems, l0Only) {
  const items = dedupeItems(rawItems).slice(0, 6);
  if (!items.length) return '';
  const intro = l0Only
    ? '（系統檢索證據包 — 僅命中 L0 公共書目底盤，缺章節與深層論點：以下書目屬 [已檢索確認]。強制規則：你只能輸出下方已確認的基本書目事實及附圖／貼入原文明確可見的 [讀者貼入原文] 內容；凡涉及未查證且附圖未展示的全書核心論點、章節內容、核心概念或批評，必須一律標註 [未驗證—缺來源] 並硬拒答，嚴禁憑模型記憶補完，並在下一步提示用戶補拍目錄／前言或貼上任一篇書評網址。節內嚴禁使用粗方括號符號：\n'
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
    `書名：${titleHint || '未能判斷'}`,
    '章節：未能判斷',
    '類型：未能判斷',
    '',
    '【核心主張】',
    '[書籍事實與核心概念閘門]：無可用讀者原文或圖片，且 Stage 1 獨立檢索（直讀網址、L0 公共書目、L1 網頁檢索）全數無有效命中。',
    '[未驗證—缺來源] 因缺乏任何可查證來源，後端已執行零來源確定性短路硬拒答，絕不憑模型記憶編造原書主張或核心概念。',
    '',
    '【背景與批評】',
    '[未驗證—缺來源] 缺乏可驗證書目與書評來源，硬拒答。',
    '',
    '【第一性原理】',
    '[未驗證—缺來源] 無通過事實閘門之 [原書主張] 可供推導，硬拒答。',
    '',
    '【解構】',
    '[未驗證—缺來源] 無可驗證主張可供拆解，硬拒答。',
    '',
    '【下一步】',
    '行動：請補拍該書封面、目錄、前言或內文頁相片，或直接貼上原文摘錄／書評網址（http:// 或 https://）後再試。'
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
    evidenceBlock: buildEvidencePack(all, l0Only),
    sources: dedupeSources(all)
  };
}

/* ==================== Stage 2：OpenRouter NVIDIA 免費模型 ==================== */

const textOf = c => typeof c === 'string' ? c
  : Array.isArray(c) ? c.map(x => x && x.type === 'text' && typeof x.text === 'string' ? x.text : '').join('') : '';

function buildReasoningConfig(modelSpec, light) {
  const raw = String(process.env.OPENROUTER_REASONING_TOKENS || '').trim().toLowerCase();
  if (raw) {
    if (raw === '0' || raw === 'off' || raw === 'false' || raw === 'none') return {enabled: false};
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return {max_tokens: Math.max(256, Math.min(16384, Math.round(n)))};
  }
  if (light && modelSpec.digestReasoningEnabled === false) return {enabled: false};
  return {max_tokens: modelSpec.defaultReasoningTokens};
}

function normalizeAbortTimeout(e, signal, outerSignal, timeoutMs, modelId) {
  if (outerSignal && outerSignal.aborted) return null;
  if (signal && signal.aborted) {
    return signal.reason instanceof ProviderError
      ? signal.reason
      : new ProviderError('server_timeout', 504, `後端等待 OpenRouter 回應逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`, modelId);
  }
  if (e && (e.name === 'AbortError' || e.name === 'TimeoutError' || /this operation was aborted/i.test(e.message || ''))) {
    return new ProviderError('server_timeout', 504, `後端等待 OpenRouter 回應逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`, modelId);
  }
  return null;
}

function classifyOpenRouterError(httpStatus, rawText, modelId) {
  let errObj = null;
  const s = String(rawText || '');
  const k = s.indexOf('{');
  if (k >= 0) {
    try {
      const j = JSON.parse(s.slice(k));
      errObj = (j && j.error) || (j && j.choices && j.choices[0] && j.choices[0].error) || null;
    } catch (e) {}
  }
  const code = Number(errObj && errObj.code) || httpStatus || 0;
  const msg = (errObj && typeof errObj.message === 'string' && errObj.message) || innerMessage(s);
  const meta = (errObj && errObj.metadata && typeof errObj.metadata === 'object') ? errObj.metadata : {};
  const rawMeta = typeof meta.raw === 'string' ? innerMessage(meta.raw) : '';
  const providerName = typeof meta.provider_name === 'string' ? meta.provider_name.trim() : '';
  const limitSource = typeof meta.limit_source === 'string' ? meta.limit_source.trim() : '';
  const combined = [msg, rawMeta, limitSource].filter(Boolean).join(' ');

  let errCode = 'upstream';
  if (errObj && errObj.code === 'content_filter') errCode = 'refused';
  else if (code === 408 || code === 504) errCode = 'server_timeout';
  else if (code === 429) {
    errCode = (/free-models-per-day|per-day|daily|add.*credit|1000.*day|50.*day|account.*limit|key.*limit|openrouter_new_account|openrouter_guardrail/i.test(combined) || limitSource.startsWith('openrouter_'))
      ? 'daily_limit'
      : 'provider_busy';
  }
  else if (code === 503) errCode = 'provider_busy';
  else if (code === 502) errCode = /rate.?limit|429|busy|overload|capacity|503|unavailable/i.test(combined) ? 'provider_busy' : 'upstream';
  else if (code === 402) errCode = 'insufficient_credits';
  else if (code === 401) errCode = 'server_key';
  else if (code === 403) {
    if (/moderat|content.?filter|safety|flagged|policy/i.test(combined)) errCode = 'refused';
    else if (/region|country|location|geo/i.test(combined)) errCode = 'region_blocked';
    else errCode = 'server_key';
  }
  else if (code === 404) errCode = 'model_unavailable';
  else if (code === 413 || /context.?length|too large|maximum context|token.*limit/i.test(combined)) errCode = 'prompt_too_large';
  else if (code === 400) errCode = /image|vision|multimodal|media/i.test(combined) ? 'image_rejected' : 'bad_request';

  const detail = short(`${providerName ? `[${providerName}] ` : ''}${msg}${rawMeta && rawMeta !== msg ? ` (${rawMeta})` : ''}`.trim());
  return new ProviderError(errCode, code, detail, modelId);
}

async function openOpenRouter(modelSpec, images, prompt, outerSignal, light, remMs) {
  const url = process.env.OPENROUTER_URL || OPENROUTER_CONFIG.endpoint;
  const key = process.env.OPENROUTER_API_KEY.trim();
  const baseTimeout = Number(process.env.PROVIDER_TIMEOUT_MS) || OPENROUTER_TIMEOUT_MS;
  const timeoutMs = remMs ? Math.min(baseTimeout, remMs) : baseTimeout;
  const content = images.length
    ? [
        ...images.map(im => ({type: 'image_url', image_url: {url: `data:${im.type};base64,${im.data}`}})),
        {type: 'text', text: prompt}
      ]
    : prompt;
  const payload = {
    model: modelSpec.id,
    stream: true,
    max_tokens: modelSpec.maxTokens,
    reasoning: buildReasoningConfig(modelSpec, light),
    messages: [{role: 'user', content}]
  };

  let retriedNoReasoning = false;
  for (;;) {
    const {signal, cleanup} = makeScopedSignal(timeoutMs, outerSignal);
    let cleaned = false;
    const safeCleanup = () => { if (!cleaned) { cleaned = true; cleanup(); } };
    let r;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'http-referer': 'https://reading-dusky.vercel.app/',
          'x-title': 'ReadingLog'
        },
        body: JSON.stringify(payload),
        signal
      });
    } catch (e) {
      const timeoutErr = normalizeAbortTimeout(e, signal, outerSignal, timeoutMs, modelSpec.id);
      safeCleanup();
      if (outerSignal && outerSignal.aborted) throw e;
      if (timeoutErr) throw timeoutErr;
      throw new ProviderError('network', 0, short((e && e.message) || 'OpenRouter 連線失敗'), modelSpec.id);
    }

    const ct = r.headers.get('content-type') || '';
    if (r.ok && r.body && /event-stream|json/i.test(ct)) {
      return {
        name: OPENROUTER_CONFIG.provider,
        model: modelSpec.id,
        cleanup: safeCleanup,
        events: openRouterEvents(r, modelSpec.id, safeCleanup, signal, outerSignal, timeoutMs)
      };
    }

    let txt = '';
    try { txt = await r.text(); } catch (e) {}
    safeCleanup();
    if (outerSignal && outerSignal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!retriedNoReasoning && r.status === 400 && payload.reasoning && /reason|think|effort|budget|unsupported|unknown field|unexpected|additional properties|unrecognized|parameter/i.test(txt)) {
      retriedNoReasoning = true;
      delete payload.reasoning;
      continue;
    }
    throw classifyOpenRouterError(r.status, txt, modelSpec.id);
  }
}

async function* openRouterEvents(r, requestedModel, cleanup, signal, outerSignal, timeoutMs) {
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '', finish = '', raw = '', got = false, gotReasoning = false, actualModel = '';
  let lastBeat = 0;

  const hasReasoning = d => !!(
    (d && typeof d.reasoning === 'string' && d.reasoning) ||
    (d && typeof d.reasoning_content === 'string' && d.reasoning_content) ||
    (d && Array.isArray(d.reasoning_details) && d.reasoning_details.length)
  );

  const handle = function* (line) {
    const trimmed = String(line || '').trim();
    if (raw.length < 4000) raw += trimmed + '\n';
    if (!trimmed || trimmed.startsWith(':')) return;
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let j;
    try { j = JSON.parse(data); } catch (e) { return; }
    if (j && typeof j.model === 'string' && j.model.trim()) actualModel = j.model.trim();
    const c = j && j.choices && j.choices[0];
    const errObj = (j && j.error) || (c && c.error);
    if (errObj) {
      throw classifyOpenRouterError(Number(errObj.code) || 200, JSON.stringify({error: errObj}), actualModel || requestedModel);
    }
    if (!c) return;
    const d = c.delta;
    if (hasReasoning(d)) {
      gotReasoning = true;
      const now = Date.now();
      if (now - lastBeat >= 2000) {
        lastBeat = now;
        yield {status: 'thinking', model: actualModel || requestedModel};
      }
    }
    const t = d ? textOf(d.content) : '';
    if (t) { got = true; yield {t}; }
    if (c.finish_reason) finish = c.finish_reason;
  };

  try {
    for (;;) {
      const {value, done} = await rd.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        yield* handle(buf.slice(0, k));
        buf = buf.slice(k + 1);
      }
    }
    buf += dec.decode();
    let k;
    while ((k = buf.indexOf('\n')) >= 0) {
      yield* handle(buf.slice(0, k));
      buf = buf.slice(k + 1);
    }
    if (buf.trim()) yield* handle(buf);
  } catch (e) {
    const timeoutErr = normalizeAbortTimeout(e, signal, outerSignal, timeoutMs || OPENROUTER_TIMEOUT_MS, actualModel || requestedModel);
    if (timeoutErr) throw timeoutErr;
    throw e;
  } finally {
    if (cleanup) cleanup();
  }

  let resolvedModel = actualModel || requestedModel;
  if (!got) {
    let j = null;
    try { j = JSON.parse(raw); } catch (e) {}
    if (j && typeof j.model === 'string' && j.model.trim()) { actualModel = j.model.trim(); resolvedModel = actualModel; }
    const c = j && j.choices && j.choices[0];
    const errObj = (j && j.error) || (c && c.error);
    if (errObj) throw classifyOpenRouterError(Number(errObj.code) || r.status || 502, JSON.stringify({error: errObj}), resolvedModel);
    const msg = c && c.message;
    if (msg && hasReasoning(msg)) gotReasoning = true;
    const text = msg ? textOf(msg.content) : '';
    if (text) { got = true; yield {t: text}; finish = c.finish_reason || finish; }
  }

  if (!got && finish !== 'content_filter') {
    if (gotReasoning) {
      throw new ProviderError('reasoning_exhausted', 200, `${resolvedModel} 推理耗盡輸出上限（${finish || 'length'}），未產出正文`, resolvedModel);
    }
    throw new ProviderError('upstream', r.status || 502, `${resolvedModel} 沒有回覆內容 ${finish}`.trim(), resolvedModel);
  }
  yield {end: true, truncated: finish === 'length', refused: finish === 'content_filter', stop: finish, model: resolvedModel, sources: []};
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
  return short(`${p || ''}${st} ${innerMessage(e.detail || e.message || '')}`).trim();
}

function errorCode(e) {
  if (!e) return 'upstream';
  if (e.name === 'AbortError') return 'cancelled';
  if (e.name === 'TimeoutError') return 'server_timeout';
  if (e instanceof ProviderError) return e.code === 'timeout' ? 'server_timeout' : e.code;
  return 'network';
}
