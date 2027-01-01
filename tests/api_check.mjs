// 測試 api/ask.js 與 api/models.js：用本機假 Stage 1 檢索端點與假 Gemini SSE 伺服器（GEMINI_BASE_URL），全程離線不花額度。
// 驗證單一引擎 gemini-4-hydrogen、鎖定 MEDIUM 思考檔位、即時零緩衝串流、禁用 SDK 429 重試、中國 AI 與外部引擎黑名單、錯誤透明度及 Stage 1 事實閘門。
import assert from 'node:assert/strict';
import http from 'node:http';
import {ALLOWED_MODEL_IDS, assertAllowedModel, GEMINI_MODEL, isChineseModel, resolveThinkingLevel, VERCEL_REGION} from '../api/models.js';

const seen = [];
let mode = 'ok';
let s1Mode = 'rich';
let streamTimings = null;

const geminiSse = (text, finishReason = null, modelVersion = 'gemini-4-hydrogen-20261112', promptFeedback = null) => {
  const payload = {};
  if (modelVersion) payload.modelVersion = modelVersion;
  if (promptFeedback) payload.promptFeedback = promptFeedback;
  const part = text ? [{text}] : [];
  payload.candidates = [{content: {role: 'model', parts: part}, ...(finishReason ? {finishReason} : {})}];
  return `data: ${JSON.stringify(payload)}\n\n`;
};
const safeJson = s => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const entry = {
      path: req.url,
      method: req.method,
      ua: req.headers['user-agent'] || '',
      apiKey: req.headers['x-goog-api-key'] || '',
      body: safeJson(body)
    };
    seen.push(entry);

    // ==================== Stage 1 假檢索端點 ====================
    if (req.url.startsWith('/gbooks')) {
      if (s1Mode === 'empty') {
        res.writeHead(200, {'content-type': 'application/json'});
        return res.end(JSON.stringify({totalItems: 0, items: []}));
      }
      const desc = s1Mode === 'l0rich'
        ? '刻意練習提問核心論點與心理表徵機制說明。'.repeat(50)
        : '本書探討刻意練習與提問核對的核心機制。';
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({
        items: [
          {
            volumeInfo: {
              title: '刻意練習：提問與表徵',
              authors: ['Anders Ericsson', 'Robert Pool'],
              publishedDate: '2016-04-05',
              industryIdentifiers: [{type: 'ISBN_13', identifier: '9780544456235'}],
              description: desc,
              infoLink: 'https://example.com/a'
            }
          },
          {
            volumeInfo: {
              title: '刻意練習：提問與表徵（重複來源）',
              authors: ['Anders Ericsson'],
              publishedDate: '2016',
              description: desc,
              infoLink: 'https://example.com/a/'
            }
          }
        ]
      }));
    }

    if (req.url.startsWith('/openlib')) {
      if (s1Mode === 'empty' || s1Mode === 'l0only') {
        res.writeHead(200, {'content-type': 'application/json'});
        return res.end(JSON.stringify({docs: []}));
      }
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({
        docs: [{
          key: '/works/OL123W',
          title: '刻意練習 提問指南',
          author_name: ['Anders Ericsson'],
          first_publish_year: 2016,
          isbn: ['9780544456235'],
          first_sentence: [s1Mode === 'l0rich' ? '開放圖書館長篇摘要與章節線索。'.repeat(35) : '開放圖書館書目核對紀錄。'],
          subject: ['Expertise', 'Practice']
        }]
      }));
    }

    if (req.url.startsWith('/wikizh') || req.url.startsWith('/wikien')) {
      if (s1Mode === 'empty' || s1Mode === 'l0only') {
        res.writeHead(200, {'content-type': 'application/json'});
        return res.end(JSON.stringify({query: {pages: {}}}));
      }
      const isZh = req.url.startsWith('/wikizh');
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({
        query: {
          pages: {
            1: {
              index: 1,
              title: isZh ? '刻意練習與提問' : 'Deliberate Practice 提問',
              extract: s1Mode === 'l0rich'
                ? '維基百科條目詳列各章結構、實驗背景與學界批評（Macnamara 2014 後設分析指出練習解釋變異量有限）。'.repeat(20)
                : '維基百科條目：刻意練習與提問需要明確目標與即時回饋。'
            }
          }
        }
      }));
    }

    if (req.url.startsWith('/serper')) {
      if (s1Mode !== 'serper') {
        res.writeHead(429, {'content-type': 'application/json'});
        return res.end('{"message":"quota"}');
      }
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({
        organic: [{title: '刻意練習提問深度書評', link: 'https://example.com/serper-review', snippet: '全書目錄與批評整理'}]
      }));
    }

    if (req.url.startsWith('/serpapi')) {
      if (s1Mode !== 'serpapi') {
        res.writeHead(200, {'content-type': 'application/json'});
        return res.end(JSON.stringify({organic_results: []}));
      }
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({
        knowledge_graph: {
          title: '刻意練習：提問與專家表現',
          description: '由 Anders Ericsson 提出，強調目標、回饋與心理表徵。',
          source: {link: 'https://example.com/kg-peak'}
        },
        organic_results: [
          {title: '刻意練習提問完整目錄與書評', link: 'https://example.com/serpapi-review', snippet: '第一章至第九章核心論點與批評'}
        ]
      }));
    }

    if (req.url.startsWith('/ddg')) {
      if (s1Mode === 'empty' || s1Mode === 'l0only') {
        res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
        return res.end('<html><body>No results</body></html>');
      }
      if (s1Mode === 'ddg429') {
        res.writeHead(429, {'content-type': 'text/html; charset=utf-8'});
        return res.end('<html><body>anomaly-modal captcha</body></html>');
      }
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      return res.end(`
        <html><body>
          <div class="result">
            <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.com/review-1')}">刻意練習提問書評與目錄</a>
            <a class="result__snippet">第一章有目標的練習、第二章心理表徵、主要批評與邊界條件。</a>
          </div>
          <div class="result">
            <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.com/a')}">重複書目頁刻意練習提問</a>
            <a class="result__snippet">與 L0 相同網址，測試去重。</a>
          </div>
          <div class="result">
            <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.com/review-2')}">刻意練習提問方法論拆解</a>
            <a class="result__snippet">深入分析回饋迴路與遷移限制。</a>
          </div>
        </body></html>
      `);
    }

    if (req.url.startsWith('/jina/')) {
      if (s1Mode === 'empty') {
        res.writeHead(404, {'content-type': 'text/plain'});
        return res.end('Not Found');
      }
      const target = req.url.slice('/jina/'.length);
      const bodyText = s1Mode === 'huge'
        ? ('第一章：有目標的練習；第二章：駕馭大腦適應力；第三章：心理表徵；學界批評指出結構不良領域效果下降。').repeat(65)
        : '這是一篇完整的書評與目錄整理，涵蓋第一章至第五章核心主張、心理表徵操作定義以及學界反例驗證。';
      res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'});
      return res.end(`Title: 書評正文 ${target}\nURL Source: ${target}\nMarkdown Content:\n${bodyText}`);
    }

    // 舊供應商假端點：不應該再收到任何呼叫
    if (/^\/(openrouter|mistral|groq)\//.test(req.url)) {
      res.writeHead(500, {'content-type': 'application/json'});
      return res.end('{"error":{"message":"legacy provider must never be called"}}');
    }

    // ==================== Stage 2 假 Google Gemini API ====================
    if (mode === 'slow_stream') {
      setTimeout(() => {
        if (streamTimings) streamTimings.geminiHeadersSentAt = performance.now();
        res.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'});
        res.write(geminiSse('第一段即時串流。'));
        setTimeout(() => {
          if (streamTimings) streamTimings.geminiChunk2SentAt = performance.now();
          res.write(geminiSse('第二段內容。', 'STOP'));
          res.end();
        }, 180);
      }, 250);
      return;
    }
    if (mode === 'timeout') {
      setTimeout(() => { try { res.writeHead(504); res.end('timeout'); } catch (e) {} }, 450);
      return;
    }
    if (mode === '429_rpm') {
      res.writeHead(429, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 429, message: 'Quota exceeded for quota metric PerMinute requests', status: 'RESOURCE_EXHAUSTED'}}));
    }
    if (mode === '429_rpd') {
      res.writeHead(429, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 429, message: 'Quota exceeded for quota metric PerDay requests', status: 'RESOURCE_EXHAUSTED'}}));
    }
    if (mode === 'region_blocked') {
      res.writeHead(400, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 400, message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION'}}));
    }
    if (mode === '401') {
      res.writeHead(401, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 401, message: 'API key not valid. Please pass a valid API key.', status: 'UNAUTHENTICATED'}}));
    }
    if (mode === '404') {
      res.writeHead(404, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 404, message: 'models/gemini-4-hydrogen is not found', status: 'NOT_FOUND'}}));
    }

    res.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'});
    if (mode === 'blocked') {
      res.write(geminiSse('', 'SAFETY', 'gemini-4-hydrogen-20261112', {blockReason: 'SAFETY'}));
      return res.end();
    }
    if (mode === 'empty') {
      res.write(geminiSse('', 'STOP'));
      return res.end();
    }
    res.write(geminiSse('書名：《測試》\n'));
    res.write(geminiSse('【核對】一。[未驗證-缺來源]', mode === 'long' ? 'MAX_TOKENS' : 'STOP'));
    res.end();
  });
});

await new Promise(r => fake.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${fake.address().port}`;
process.env.GEMINI_BASE_URL = `${base}/gemini`;
process.env.OPENROUTER_URL = `${base}/openrouter/chat/completions`;
process.env.MISTRAL_URL = `${base}/mistral/chat/completions`;
process.env.GROQ_URL = `${base}/groq/chat/completions`;
process.env.GOOGLE_BOOKS_URL = `${base}/gbooks`;
process.env.OPENLIBRARY_URL = `${base}/openlib`;
process.env.WIKIPEDIA_ZH_URL = `${base}/wikizh`;
process.env.WIKIPEDIA_EN_URL = `${base}/wikien`;
process.env.DDG_HTML_URL = `${base}/ddg`;
process.env.SERPER_URL = `${base}/serper`;
process.env.SERPAPI_URL = `${base}/serpapi`;
process.env.JINA_BASE_URL = `${base}/jina/`;

for (const k of ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_THINKING', 'MISTRAL_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'OPENROUTER_REASONING_TOKENS', 'GOOGLE_BOOKS_API_KEY', 'SERPER_API_KEY', 'SERPAPI_API_KEY', 'ENGINE_ORDER', 'APP_PASSCODE', 'PROVIDER_TIMEOUT_MS']) {
  delete process.env[k];
}

const isStage1Path = p => /^\/(gbooks|openlib|wikizh|wikien|ddg|serper|serpapi|jina\/)/.test(p);
const isLlmPath = p => !isStage1Path(p);
const isGeminiPath = p => p.startsWith('/gemini/');
const msgText = body => {
  const parts = body?.contents?.[0]?.parts || [];
  return parts.filter(x => typeof x.text === 'string').map(x => x.text).join('');
};
const hasImgPart = body => {
  const parts = body?.contents?.[0]?.parts || [];
  return parts.some(x => x.inlineData && x.inlineData.mimeType?.startsWith('image/') && x.inlineData.data);
};

// 0. 模型設定檔檢查
assert.equal(VERCEL_REGION, 'iad1');
assert.equal(GEMINI_MODEL.id, 'gemini-4-hydrogen');
assert.equal(GEMINI_MODEL.maxImages, 3);
assert.equal(GEMINI_MODEL.defaultThinking, 'MEDIUM');
assert.equal(GEMINI_MODEL.digestThinking, 'MEDIUM');
assert.equal(GEMINI_MODEL.maxOutputTokens, 65536);
assert.equal(GEMINI_MODEL.maxDuration, 180);
assert.equal(GEMINI_MODEL.serverTimeoutMs, 165000);
assert.equal(GEMINI_MODEL.totalBudgetMs, 175000);
assert.equal(GEMINI_MODEL.fetchTimeoutMs, 180000);
assert.equal(GEMINI_MODEL.digestBatchSize, 4);
assert.equal(GEMINI_MODEL.digestGapMs, 15000);
assert.deepEqual(ALLOWED_MODEL_IDS, ['gemini-4-hydrogen']);
assert.equal(resolveThinkingLevel('low'), 'MEDIUM');
assert.equal(resolveThinkingLevel('medium'), 'MEDIUM');
assert.equal(resolveThinkingLevel('high'), 'MEDIUM');
assert.equal(resolveThinkingLevel('minimal'), 'MEDIUM');
assert.equal(resolveThinkingLevel(''), 'MEDIUM');
assert.equal(assertAllowedModel('gemini-4-hydrogen'), 'gemini-4-hydrogen');

const out = {};
const api = await import('../api/ask.js');
const post = body => api.POST(new Request('http://x/api/ask', {method: 'POST', body: JSON.stringify(body)}));
const readLines = async res => (await res.text()).trim().split('\n').map(l => JSON.parse(l));
const last = async b => readLines(await post(b));

// 1. 即使存在舊引擎 Key（OPENROUTER/MISTRAL/GROQ），缺 GEMINI_API_KEY 仍回傳未設定
process.env.OPENROUTER_API_KEY = 'or-ignored';
process.env.MISTRAL_API_KEY = 'mi-ignored';
process.env.GROQ_API_KEY = 'gq-ignored';
process.env.APP_PASSCODE = ' secret\n';
out.unconfiguredOnlyLegacyGet = (await api.GET().json()).configured;
out.unconfiguredOnlyLegacyPost = (await post({pass: 'secret', prompt: 'p'})).status;

delete process.env.APP_PASSCODE;
out.unconfiguredGet = (await api.GET().json()).configured;
out.unconfiguredPost = (await post({pass: 'x', prompt: 'p'})).status;

// 2. 啟用 GEMINI_API_KEY
process.env.GEMINI_API_KEY = 'gm-test-key';
process.env.APP_PASSCODE = ' secret\n';

const cfgJson = await api.GET().json();
out.cfg = cfgJson;
out.wrongPass = (await post({pass: 'nope', prompt: 'p'})).status;
out.noPrompt = (await post({pass: 'secret', prompt: ''})).status;
out.tooMany = (await post({pass: 'secret', prompt: 'p', images: Array(4).fill({type: 'image/png', data: 'AA=='})})).status;
out.badType = (await post({pass: 'secret', prompt: 'p', images: [{type: 'image/gif', data: 'AA=='}]})).status;
const b3i = seen.length;
const r3i = await post({pass: 'secret', prompt: '三圖測試', images: Array(3).fill({type: 'image/png', data: 'AAAA'})});
await readLines(r3i);
const req3i = seen.slice(b3i).find(x => isGeminiPath(x.path));
out.threeImages = {
  status: r3i.status,
  imgCount: (req3i?.body?.contents?.[0]?.parts || []).filter(x => x.inlineData && x.inlineData.mimeType?.startsWith('image/')).length
};

// 3. 黑名單：中國 AI、OpenRouter / NVIDIA / Nemotron / Mistral / Gemma / :free / 非 hydrogen 一律攔截（0 次上游呼叫）
const blockedModels = [
  'z-ai/glm-latest:free',
  'deepseek/deepseek-r1',
  'qwen/qwen3-235b:free',
  'moonshotai/kimi-k2:free',
  'minimax/minimax-m2:free',
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'mistralai/mistral-large',
  'google/gemma-4-31b-it:free',
  'gemini-3.8-flash'
];
const bBlock = seen.length;
out.blockedModelChecks = [];
for (const m of blockedModels) {
  let threw = false;
  try { assertAllowedModel(m); } catch (e) { threw = true; }
  const r = await post({pass: 'secret', prompt: 'p', model: m});
  const j = await r.json();
  out.blockedModelChecks.push({m, threw, http: r.status, error: j.error});
}
out.blockedModelLlmCalls = seen.slice(bBlock).filter(x => isLlmPath(x.path)).length;
out.chineseFlags = [
  'z-ai/glm-latest:free', 'deepseek/deepseek-r1', 'qwen/qwen3-235b:free',
  'moonshotai/kimi-k2:free', 'minimax/minimax-m2:free', 'particle-ai/particle-1:free'
].every(isChineseModel);

// 4. 單一引擎附圖 SSE 串流：檢查 wire JSON payload（thinkingLevel: MEDIUM, maxOutputTokens: 65536, 無禁傳參數）
let b0 = seen.length;
const r = await post({pass: 'secret', prompt: '提問', images: [{type: 'image/png', data: 'AAAA'}]});
out.okStatus = r.status;
out.okHeaders = {
  tier: r.headers.get('x-retrieval-tier'),
  pool: r.headers.get('x-provider-pool'),
  provider: r.headers.get('x-reasoning-provider'),
  model: r.headers.get('x-reasoning-model'),
  thinkingLevel: r.headers.get('x-thinking-level')
};
out.lines = await readLines(r);
const req = seen.slice(b0).find(x => isGeminiPath(x.path)) || {body: {}};
const genCfg = req.body.generationConfig || {};
out.primaryReq = {
  path: req.path,
  hasApiKey: req.apiKey === 'gm-test-key',
  thinkingConfig: genCfg.thinkingConfig,
  maxOutputTokens: genCfg.maxOutputTokens,
  hasForbiddenParams: ['thinkingBudget', 'temperature', 'topP', 'topK', 'candidateCount'].some(k => k in genCfg) || ('thinkingBudget' in (genCfg.thinkingConfig || {})),
  hasImg: hasImgPart(req.body)
};

// 5. 真實零緩衝即時串流驗證：thinking 須先於 Gemini 回傳標頭抵達，chunk 1 須先於 Gemini 送出 chunk 2 抵達
mode = 'slow_stream';
streamTimings = {tThinking: 0, tChunk1: 0, tChunk2: 0, geminiHeadersSentAt: 0, geminiChunk2SentAt: 0};
const slowRes = await post({pass: 'secret', prompt: '串流即時性測試'});
assert.equal(slowRes.status, 200);
const slowReader = slowRes.body.getReader();
const slowDec = new TextDecoder();
let slowBuf = '';
for (;;) {
  const {value, done} = await slowReader.read();
  if (done) break;
  slowBuf += slowDec.decode(value, {stream: true});
  let idx;
  while ((idx = slowBuf.indexOf('\n')) >= 0) {
    const line = slowBuf.slice(0, idx).trim();
    slowBuf = slowBuf.slice(idx + 1);
    if (!line) continue;
    const obj = JSON.parse(line);
    const now = performance.now();
    if (obj.status === 'thinking' && !streamTimings.tThinking) streamTimings.tThinking = now;
    if (obj.t && obj.t.includes('第一段') && !streamTimings.tChunk1) streamTimings.tChunk1 = now;
    if (obj.t && obj.t.includes('第二段') && !streamTimings.tChunk2) streamTimings.tChunk2 = now;
  }
}
out.streamTimings = streamTimings;
mode = 'ok';

// 6. GEMINI_THINKING 鎖定測試（即使環境變數殘留 low 或 minimal，仍一律鎖定為 MEDIUM）
process.env.GEMINI_THINKING = 'low';
b0 = seen.length;
const lowLines = await last({pass: 'secret', prompt: '舊環境變數鎖定測試'});
out.thinkingLowLocked = {
  getLevel: (await api.GET().json()).thinkingLevel,
  wireLevel: seen.slice(b0).find(x => isGeminiPath(x.path))?.body?.generationConfig?.thinkingConfig?.thinkingLevel,
  doneLevel: lowLines.at(-1)?.thinkingLevel
};
process.env.GEMINI_THINKING = 'minimal';
b0 = seen.length;
const minLines = await last({pass: 'secret', prompt: '無效 minimal 鎖定測試'});
out.thinkingMinimalFallback = {
  wireLevel: seen.slice(b0).find(x => isGeminiPath(x.path))?.body?.generationConfig?.thinkingConfig?.thinkingLevel,
  doneLevel: minLines.at(-1)?.thinkingLevel
};
delete process.env.GEMINI_THINKING;

// 7. light: true（十種視覺筆記）仍走 gemini-4-hydrogen（MEDIUM、65536）
b0 = seen.length;
const lightLines = await last({pass: 'secret', prompt: '整理提問', light: true});
const lReq = seen.slice(b0).find(x => isGeminiPath(x.path))?.body || {};
out.lightReq = {
  thinkingLevel: lReq.generationConfig?.thinkingConfig?.thinkingLevel,
  maxOutputTokens: lReq.generationConfig?.maxOutputTokens,
  done: lightLines.at(-1)
};

// 8. 截短 / 安全封鎖 / 空回覆
mode = 'long';
out.long = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'blocked';
out.blocked = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'empty';
out.empty = (await last({pass: 'secret', prompt: 'p'})).pop();

// 9. 錯誤透明度與禁用 SDK 429 重試迴圈
const errCheck = async (m, extraEnv = {}) => {
  mode = m;
  for (const [k, v] of Object.entries(extraEnv)) process.env[k] = v;
  const start = seen.length;
  const lines = await last({pass: 'secret', prompt: 'p'});
  for (const k of Object.keys(extraEnv)) delete process.env[k];
  return {
    last: lines[lines.length - 1],
    llmCalls: seen.slice(start).filter(x => isLlmPath(x.path)).length
  };
};
out.err429Rpm = await errCheck('429_rpm');
out.err429Rpd = await errCheck('429_rpd');
out.regionBlocked = await errCheck('region_blocked');
out.err401 = await errCheck('401');
out.err404 = await errCheck('404');
out.timeout = await errCheck('timeout', {PROVIDER_TIMEOUT_MS: '250'});

// ==================== Stage 1 專項驗證 ====================
mode = 'ok';

s1Mode = 'rich';
const b2 = seen.length;
const srRes = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
out.searchHeaders = {tier: srRes.headers.get('x-retrieval-tier'), provider: srRes.headers.get('x-reasoning-provider')};
out.search = (await readLines(srRes)).pop();
out.openlibUa = (seen.slice(b2).find(x => x.path.startsWith('/openlib')) || {}).ua || '';

s1Mode = 'empty';
let b4 = seen.length;
const scRes = await post({pass: 'secret', prompt: '請分析《不存在的量子煉金術2099》的核心主張', search: true});
const scLines = await readLines(scRes);
out.shortCircuit = {
  tierHeader: scRes.headers.get('x-retrieval-tier'),
  providerHeader: scRes.headers.get('x-reasoning-provider'),
  text: scLines.map(x => x.t || '').join(''),
  done: scLines[scLines.length - 1],
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length,
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length
};

s1Mode = 'rich';
b4 = seen.length;
const longUserText = '刻意練習的核心不是單純重複一萬小時，而是處於學習區、具備明確具體目標、即時回饋與高強度專注，藉由不斷修正錯誤建立高品質心理表徵。'.repeat(4);
const utRes = await post({pass: 'secret', prompt: longUserText, search: true});
const utLines = await readLines(utRes);
const utLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.userTextBranch = {
  tierHeader: utRes.headers.get('x-retrieval-tier'),
  done: utLines[utLines.length - 1],
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  thinkingLevel: utLlm?.body?.generationConfig?.thinkingConfig?.thinkingLevel,
  maxOutputTokens: utLlm?.body?.generationConfig?.maxOutputTokens,
  sentPrompt: utLlm ? msgText(utLlm.body) : ''
};

b4 = seen.length;
const urlRes = await post({pass: 'secret', prompt: '請核對這篇書評 https://example.com/book-review-abc', search: true});
await readLines(urlRes);
const urlLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.urlJinaBranch = {
  tierHeader: urlRes.headers.get('x-retrieval-tier'),
  jinaPaths: seen.slice(b4).filter(x => x.path.startsWith('/jina/')).map(x => x.path),
  sentPrompt: urlLlm ? msgText(urlLlm.body) : ''
};

s1Mode = 'huge';
b4 = seen.length;
const hugeRes = await post({pass: 'secret', prompt: '《刻意練習》提問與批評', search: true});
const hugeDone = (await readLines(hugeRes)).pop();
const hugeLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
const hugePrompt = hugeLlm ? msgText(hugeLlm.body) : '';
const packEnd = hugePrompt.indexOf('\n\n《刻意練習》提問與批評');
const evidencePack = packEnd >= 0 ? hugePrompt.slice(0, packEnd) : '';
out.evidenceCompression = {
  tierHeader: hugeRes.headers.get('x-retrieval-tier'),
  packLength: evidencePack.length,
  debugChars: hugeDone.debug && hugeDone.debug.evidenceChars,
  hasVerifiedTag: evidencePack.includes('[已檢索確認]') && evidencePack.includes('[來源1]'),
  hasRefusalRule: evidencePack.includes('[未驗證—缺來源]')
};

s1Mode = 'l0only';
b4 = seen.length;
const l0Res = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
await readLines(l0Res);
const l0Llm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.l0OnlyGate = {
  tierHeader: l0Res.headers.get('x-retrieval-tier'),
  sentPrompt: l0Llm ? msgText(l0Llm.body) : ''
};

s1Mode = 'ddg429';
out.ddgBlockedGraceful = (await last({pass: 'secret', prompt: '《刻意練習》提問', search: true})).pop();

process.env.SERPER_API_KEY = 'sp-test';
s1Mode = 'serper';
out.serperPreferred = (await last({pass: 'secret', prompt: '《刻意練習》提問', search: true})).pop();
delete process.env.SERPER_API_KEY;

s1Mode = 'l0rich';
b4 = seen.length;
const l0rRes = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
const l0rDone = (await readLines(l0rRes)).pop();
out.l0RichSkipL1 = {
  tierHeader: l0rRes.headers.get('x-retrieval-tier'),
  ddgCalls: seen.slice(b4).filter(x => x.path.startsWith('/ddg') || x.path.startsWith('/jina/')).length,
  evidenceChars: l0rDone.debug.evidenceChars
};

s1Mode = 'serpapi';
process.env.SERPAPI_API_KEY = 'sa-test';

b4 = seen.length;
const maPrompt = '你是閱讀協作者\n上一張圖的書名：刻意練習；章節：第一章\n這是內文頁。用戶已合上書，先自己寫了重述：\n「練習需要即時回饋與明確目標。」\n開頭五行固定格式，每行一項：';
const maRes = await post({pass: 'secret', prompt: maPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'A', query: '刻意練習'});
await readLines(maRes);
const maLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.modeAImageSkip = {
  tierHeader: maRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  sentPrompt: maLlm ? msgText(maLlm.body) : ''
};

b4 = seen.length;
const mbPrompt = '你是閱讀協作者\n這是書籍拆解分析（封面、目錄、封底或內頁；支援 1–3 張相片或純文字書名）。用戶未讀完內文，沒有重述。\n用戶指明的篩書書名／線索：刻意練習\n開頭極簡辨識列（區塊 0，不要加【】標題）：';
const mbRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '刻意練習'});
await readLines(mbRes);
const mbLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.modeBCoverSerpApi = {
  tierHeader: mbRes.headers.get('x-retrieval-tier'),
  serpApiCalled: seen.slice(b4).some(x => x.path.startsWith('/serpapi')),
  hasInlineImage: mbLlm ? hasImgPart(mbLlm.body) : false,
  thinkingLevel: mbLlm?.body?.generationConfig?.thinkingConfig?.thinkingLevel,
  maxOutputTokens: mbLlm?.body?.generationConfig?.maxOutputTokens,
  sentPrompt: mbLlm ? msgText(mbLlm.body) : ''
};
delete process.env.SERPAPI_API_KEY;

s1Mode = 'rich';
const mbDdgRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true});
await readLines(mbDdgRes);
out.modeBCoverPromptHint = {tierHeader: mbDdgRes.headers.get('x-retrieval-tier')};

b4 = seen.length;
const mbTextRes = await post({pass: 'secret', prompt: mbPrompt, images: [], search: true, mode: 'B', query: '刻意練習'});
await readLines(mbTextRes);
const mbTextLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.modeBTextOnly = {
  tierHeader: mbTextRes.headers.get('x-retrieval-tier'),
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length,
  hasInlineImage: mbTextLlm ? hasImgPart(mbTextLlm.body) : false,
  thinkingLevel: mbTextLlm?.body?.generationConfig?.thinkingConfig?.thinkingLevel,
  maxOutputTokens: mbTextLlm?.body?.generationConfig?.maxOutputTokens,
  sentPrompt: mbTextLlm ? msgText(mbTextLlm.body) : ''
};

b4 = seen.length;
const mbNoTitlePrompt = '你是閱讀協作者\n這是書籍拆解分析（封面、目錄、封底或內頁；支援 1–3 張相片或純文字書名）。用戶未讀完內文，沒有重述。\n附圖共 1 張。';
const mbNoTitleRes = await post({pass: 'secret', prompt: mbNoTitlePrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B'});
await mbNoTitleRes.text();
const mbNoTitleLlm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.modeBNoTitleNoLeak = {
  tierHeader: mbNoTitleRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  sentPrompt: mbNoTitleLlm ? msgText(mbNoTitleLlm.body) : ''
};

s1Mode = 'l0only';
b4 = seen.length;
const mbL0Res = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '刻意練習'});
await readLines(mbL0Res);
const mbL0Llm = seen.slice(b4).find(x => isGeminiPath(x.path));
out.modeBL0Gate = {
  tierHeader: mbL0Res.headers.get('x-retrieval-tier'),
  sentPrompt: mbL0Llm ? msgText(mbL0Llm.body) : ''
};

s1Mode = 'empty';
b4 = seen.length;
const mbMissRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '不存在的冷門自費出版2099'});
await readLines(mbMissRes);
out.modeBCoverMissFallback = {
  tierHeader: mbMissRes.headers.get('x-retrieval-tier'),
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length
};

// 全域確認：絕未呼叫 OpenRouter / Mistral / Groq
out.legacyCalls = seen.filter(x => /^\/(openrouter|mistral|groq)\//.test(x.path)).length;

fake.close();

// 核心斷言
assert.equal(out.unconfiguredOnlyLegacyGet, false);
assert.equal(out.unconfiguredOnlyLegacyPost, 503);
assert.equal(out.unconfiguredGet, false);
assert.equal(out.unconfiguredPost, 503);
assert.equal(out.cfg.configured, true);
assert.deepEqual(out.cfg.providers, ['gemini']);
assert.equal(out.cfg.model, 'gemini-4-hydrogen');
assert.equal(out.cfg.modelName, 'Gemini 4 Hydrogen');
assert.equal(out.cfg.thinkingLevel, 'medium');
assert.equal(out.cfg.digestThinkingLevel, 'medium');
assert.equal(out.cfg.maxOutputTokens, 65536);
assert.equal(out.cfg.region, 'iad1');
assert.equal(out.cfg.maxDuration, 180);
assert.equal(out.cfg.serverTimeoutMs, 165000);
assert.equal(out.cfg.totalBudgetMs, 175000);
assert.equal(out.cfg.fetchTimeoutMs, 180000);
assert.equal(out.cfg.digestBatchSize, 4);
assert.equal(out.cfg.digestGapMs, 15000);
assert.equal(out.cfg.maxImages, 3);
assert.equal(out.wrongPass, 401);
assert.equal(out.noPrompt, 400);
assert.equal(out.tooMany, 413);
assert.equal(out.badType, 400);
assert.equal(out.threeImages.status, 200);
assert.equal(out.threeImages.imgCount, 3);
assert.equal(out.chineseFlags, true);
assert.equal(out.blockedModelLlmCalls, 0);
assert.ok(out.blockedModelChecks.every(x => x.threw && x.http === 400 && x.error === 'model_not_allowed'));
assert.equal(out.okStatus, 200);
assert.deepEqual(out.okHeaders, {tier: 'user_text', pool: 'gemini', provider: 'gemini', model: 'gemini-4-hydrogen', thinkingLevel: 'medium'});
assert.deepEqual(out.lines[0], {status: 'thinking', model: 'gemini-4-hydrogen', thinkingLevel: 'medium'});
assert.ok(out.primaryReq.path.includes('/gemini/v1/models/gemini-4-hydrogen:streamGenerateContent'));
assert.equal(out.primaryReq.hasApiKey, true);
assert.deepEqual(out.primaryReq.thinkingConfig, {thinkingLevel: 'MEDIUM'});
assert.equal(out.primaryReq.maxOutputTokens, 65536);
assert.equal(out.primaryReq.hasForbiddenParams, false);
assert.equal(out.primaryReq.hasImg, true);
const combinedText = out.lines.map(x => x.t || '').join('');
assert.ok(combinedText.includes('[未驗證—缺來源]'));
assert.equal(out.lines.at(-1).done, true);
assert.equal(out.lines.at(-1).provider, 'gemini');
assert.equal(out.lines.at(-1).model, 'gemini-4-hydrogen-20261112');
assert.equal(out.lines.at(-1).requestedModel, 'gemini-4-hydrogen');
assert.equal(out.lines.at(-1).thinkingLevel, 'medium');
assert.equal(out.lines.at(-1).status, 200);
assert.equal(typeof out.lines.at(-1).elapsedMs, 'number');

// 即時零緩衝串流斷言
assert.ok(out.streamTimings.tThinking > 0 && out.streamTimings.geminiHeadersSentAt > 0);
assert.ok(out.streamTimings.tThinking < out.streamTimings.geminiHeadersSentAt, 'thinking event must arrive BEFORE Gemini sends headers');
assert.ok(out.streamTimings.tChunk1 > 0 && out.streamTimings.geminiChunk2SentAt > 0);
assert.ok(out.streamTimings.tChunk1 < out.streamTimings.geminiChunk2SentAt, 'chunk 1 must arrive BEFORE Gemini sends chunk 2');

assert.equal(out.thinkingLowLocked.getLevel, 'medium');
assert.equal(out.thinkingLowLocked.wireLevel, 'MEDIUM');
assert.equal(out.thinkingLowLocked.doneLevel, 'medium');
assert.equal(out.thinkingMinimalFallback.wireLevel, 'MEDIUM');
assert.equal(out.thinkingMinimalFallback.doneLevel, 'medium');
assert.equal(out.lightReq.thinkingLevel, 'MEDIUM');
assert.equal(out.lightReq.maxOutputTokens, 65536);
assert.equal(out.lightReq.done.thinkingLevel, 'medium');

assert.equal(out.long.truncated, true);
assert.equal(out.long.stop, 'MAX_TOKENS');
assert.equal(out.blocked.error, 'refused');
assert.equal(out.empty.error, 'upstream');

assert.equal(out.err429Rpm.last.error, 'rate_limited');
assert.equal(out.err429Rpm.last.status, 429);
assert.equal(out.err429Rpm.last.thinkingLevel, 'medium');
assert.equal(out.err429Rpm.llmCalls, 1, 'SDK must NOT retry 429 RPM');
assert.ok(out.err429Rpm.last.detail.includes('[每分鐘上限]'));

assert.equal(out.err429Rpd.last.error, 'rate_limited');
assert.equal(out.err429Rpd.last.status, 429);
assert.equal(out.err429Rpd.llmCalls, 1, 'SDK must NOT retry 429 RPD');
assert.ok(out.err429Rpd.last.detail.includes('[每日上限]'));

assert.equal(out.regionBlocked.last.error, 'region_blocked');
assert.equal(out.regionBlocked.last.status, 400);
assert.equal(out.regionBlocked.last.thinkingLevel, 'medium');
assert.equal(out.err401.last.error, 'server_key');
assert.equal(out.err401.last.status, 401);
assert.equal(out.err404.last.error, 'model_unavailable');
assert.equal(out.err404.last.status, 404);
assert.equal(out.timeout.last.error, 'server_timeout');
assert.equal(out.timeout.last.status, 504);
assert.equal(out.timeout.last.thinkingLevel, 'medium');
assert.equal(typeof out.timeout.last.elapsedMs, 'number');
assert.ok(!String(out.timeout.last.detail || '').includes('This operation was aborted'));
assert.equal(out.timeout.llmCalls, 1);
assert.equal(out.legacyCalls, 0);

// Stage 1 斷言
assert.equal(out.shortCircuit.tierHeader, 'short_circuit');
assert.equal(out.shortCircuit.llmCalls, 0);
assert.ok(out.shortCircuit.text.includes('辨識把握度：低'));
assert.ok(out.shortCircuit.text.includes('資訊不足／無法確認'));
assert.ok(out.shortCircuit.text.includes('無法確認全書內容'));
assert.ok(out.shortCircuit.text.includes('【區塊 1：原書視角】'));
assert.ok(out.shortCircuit.text.includes('【區塊 2：以我角度】'));
assert.ok(out.shortCircuit.text.includes('【區塊 3：蘇格拉底式提問】'));
assert.ok(out.shortCircuit.text.includes('[未驗證—缺來源]'));
assert.equal(out.userTextBranch.tierHeader, 'user_text');
assert.equal(out.userTextBranch.s1Calls, 0);
assert.equal(out.userTextBranch.thinkingLevel, 'MEDIUM');
assert.equal(out.userTextBranch.maxOutputTokens, 65536);
assert.equal(out.userTextBranch.done.thinkingLevel, 'medium');
assert.ok(out.userTextBranch.sentPrompt.includes('[讀者貼入原文]'));
assert.equal(out.urlJinaBranch.tierHeader, 'url_jina');
assert.ok(out.urlJinaBranch.sentPrompt.includes('[已檢索確認]'));
assert.equal(out.evidenceCompression.tierHeader, 'L0+L1(ddg+jina)');
assert.ok(out.evidenceCompression.packLength > 1000 && out.evidenceCompression.packLength <= 3500);
assert.equal(out.l0OnlyGate.tierHeader, 'L0');
assert.ok(out.l0OnlyGate.sentPrompt.includes('僅命中 L0 公共書目底盤'));
assert.equal(out.ddgBlockedGraceful.done, true);
assert.equal(out.serperPreferred.retrieval, 'L0+L1(serper+jina)');
assert.equal(out.l0RichSkipL1.tierHeader, 'L0');
assert.equal(out.l0RichSkipL1.ddgCalls, 0);
assert.equal(out.modeAImageSkip.tierHeader, 'user_text');
assert.equal(out.modeAImageSkip.s1Calls, 0);
assert.equal(out.modeBCoverSerpApi.tierHeader, 'cover+L0+L1(serpapi+jina)');
assert.equal(out.modeBCoverSerpApi.serpApiCalled, true);
assert.equal(out.modeBCoverSerpApi.hasInlineImage, true);
assert.equal(out.modeBCoverSerpApi.thinkingLevel, 'MEDIUM');
assert.equal(out.modeBCoverSerpApi.maxOutputTokens, 65536);
assert.equal(out.modeBCoverPromptHint.tierHeader, 'cover+L0+L1(ddg+jina)');
assert.equal(out.modeBTextOnly.tierHeader, 'L0+L1(ddg+jina)');
assert.equal(out.modeBTextOnly.llmCalls, 1);
assert.equal(out.modeBTextOnly.hasInlineImage, false);
assert.equal(out.modeBTextOnly.thinkingLevel, 'MEDIUM');
assert.equal(out.modeBTextOnly.maxOutputTokens, 65536);
assert.equal(out.modeBNoTitleNoLeak.tierHeader, 'user_text');
assert.equal(out.modeBNoTitleNoLeak.s1Calls, 0);
assert.ok(out.modeBNoTitleNoLeak.sentPrompt.includes('模式 B 附圖拆書分析'));
assert.ok(!out.modeBNoTitleNoLeak.sentPrompt.includes('一律標註 [未驗證—缺來源] 並硬拒答'));
assert.equal(out.modeBL0Gate.tierHeader, 'cover+L0');
assert.ok(out.modeBL0Gate.sentPrompt.includes('僅命中 L0 公共書目底盤'));
assert.ok(out.modeBL0Gate.sentPrompt.includes('以區塊 0 的「辨識把握度」把關'));
assert.equal(out.modeBCoverMissFallback.tierHeader, 'user_text');
assert.equal(out.modeBCoverMissFallback.llmCalls, 1);

console.log(JSON.stringify(out));
