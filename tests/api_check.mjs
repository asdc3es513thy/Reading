// 測試 api/ask.js 與 api/models.js：用本機假 Stage 1 檢索端點與假 OpenRouter API 伺服器（SSE），全程離線不花額度。
// 驗證 OpenRouter NVIDIA 免費模型（super-vl / lightning）、中國 AI 黑名單、禁付費模型、推理預算控制、錯誤透明度及 Stage 1 事實閘門。
import assert from 'node:assert/strict';
import http from 'node:http';
import {assertAllowedModel, isChineseModel, MODELS, OPENROUTER_CONFIG} from '../api/models.js';

const seen = [];
let mode = 'ok';
let s1Mode = 'rich'; // 'rich' | 'huge' | 'l0only' | 'empty' | 'ddg429' | 'serper' | 'serpapi' | 'l0rich'

const sseChunk = (delta, finishReason = null, model = 'nvidia/nemotron-3.5-super-vl-20261015') =>
  `data: ${JSON.stringify({model, choices: [{delta, ...(finishReason ? {finish_reason: finishReason} : {})}]})}\n\n`;
const safeJson = s => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const entry = {
      path: req.url,
      method: req.method,
      ua: req.headers['user-agent'] || '',
      auth: req.headers['authorization'] || '',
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
    if (/^\/(gemini|mistral|groq)\//.test(req.url)) {
      res.writeHead(500, {'content-type': 'application/json'});
      return res.end('{"error":{"message":"legacy provider must never be called"}}');
    }

    // ==================== Stage 2 假 OpenRouter API ====================
    const retModel = entry.body.model === MODELS.fastText.id
      ? 'nvidia/nemotron-3.5-lightning-20260807'
      : 'nvidia/nemotron-3.5-super-vl-20261015';

    if (mode === 'timeout') {
      setTimeout(() => { try { res.writeHead(504); res.end('timeout'); } catch (e) {} }, 320);
      return;
    }
    if (mode === 'daily_limit') {
      res.writeHead(429, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 429, message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day.', metadata: {limit_source: 'openrouter_free_daily'}}}));
    }
    if (mode === 'provider_busy_429') {
      res.writeHead(429, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 429, message: 'Provider returned error', metadata: {provider_name: 'NVIDIA', raw: 'NVIDIA upstream rate limit exceeded'}}}));
    }
    if (mode === '503') {
      res.writeHead(503, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 503, message: 'No available provider for this model', metadata: {provider_name: 'NVIDIA'}}}));
    }
    if (mode === '402') {
      res.writeHead(402, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 402, message: 'Insufficient credits'}}));
    }
    if (mode === '401') {
      res.writeHead(401, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 401, message: 'Invalid API key'}}));
    }
    if (mode === '404') {
      res.writeHead(404, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 404, message: 'No endpoints found for nvidia/nemotron-3.5-super-vl:free'}}));
    }
    if (mode === 'noreason' && entry.body.reasoning) {
      res.writeHead(400, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 400, message: 'reasoning parameter is unsupported by this provider'}}));
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.write(': OPENROUTER PROCESSING\n\n');
    if (mode === 'sse_503') {
      res.write(`data: ${JSON.stringify({error: {code: 503, message: 'Provider overloaded mid-stream', metadata: {provider_name: 'NVIDIA'}}})}\n\n`);
      return res.end();
    }
    if (mode === 'reasoning_exhausted') {
      res.write(sseChunk({reasoning: '思考步驟很長…'}, null, retModel));
      res.write(sseChunk({content: ''}, 'length', retModel));
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    if (mode === 'blocked') {
      res.write(sseChunk({content: ''}, 'content_filter', retModel));
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    if (mode === 'empty') {
      res.write(sseChunk({content: ''}, 'stop', retModel));
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    res.write(sseChunk({reasoning: '內部推理不應外洩到正文'}, null, retModel));
    res.write(sseChunk({content: '書名：《測試》\n'}, null, retModel));
    res.write(sseChunk({content: '【核對】一。[未驗證-缺來源]'}, mode === 'long' ? 'length' : 'stop', retModel));
    res.write('data: [DONE]\n\n');
    res.end();
  });
});

await new Promise(r => fake.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${fake.address().port}`;
process.env.OPENROUTER_URL = `${base}/openrouter/chat/completions`;
process.env.GEMINI_BASE_URL = `${base}/gemini`;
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
const msgText = body => {
  const c = body?.messages?.[0]?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter(x => x.type === 'text').map(x => x.text).join('');
  return '';
};
const hasImgPart = body => {
  const c = body?.messages?.[0]?.content;
  return Array.isArray(c) && c.some(x => x.type === 'image_url' && x.image_url?.url?.startsWith('data:image/'));
};

const out = {};
const api = await import('../api/ask.js');
const post = body => api.POST(new Request('http://x/api/ask', {method: 'POST', body: JSON.stringify(body)}));
const readLines = async res => (await res.text()).trim().split('\n').map(l => JSON.parse(l));
const last = async b => readLines(await post(b));

// 1. 即使存在舊引擎 Key（GEMINI/MISTRAL/GROQ），缺 OPENROUTER_API_KEY 仍回傳未設定
process.env.GEMINI_API_KEY = 'gm-ignored';
process.env.MISTRAL_API_KEY = 'mi-ignored';
process.env.GROQ_API_KEY = 'gq-ignored';
process.env.APP_PASSCODE = ' secret\n';
out.unconfiguredOnlyLegacyGet = (await api.GET().json()).configured;
out.unconfiguredOnlyLegacyPost = (await post({pass: 'secret', prompt: 'p'})).status;

delete process.env.APP_PASSCODE;
out.unconfiguredGet = (await api.GET().json()).configured;
out.unconfiguredPost = (await post({pass: 'x', prompt: 'p'})).status;

// 2. 啟用 OPENROUTER_API_KEY
process.env.OPENROUTER_API_KEY = 'or-test-key';
process.env.APP_PASSCODE = ' secret\n';
process.env.ENGINE_ORDER = 'gemini,mistral,groq,openrouter';

const cfgJson = await api.GET().json();
out.cfg = cfgJson;
out.wrongPass = (await post({pass: 'nope', prompt: 'p'})).status;
out.noPrompt = (await post({pass: 'secret', prompt: ''})).status;
out.tooMany = (await post({pass: 'secret', prompt: 'p', images: Array(5).fill({type: 'image/png', data: 'AA=='})})).status;
out.badType = (await post({pass: 'secret', prompt: 'p', images: [{type: 'image/gif', data: 'AA=='}]})).status;

// 3. 黑名單：中國 AI、nemotron-3-ultra-550b、付費非 :free、Gemini、Mistral 一律攔截（0 次上游呼叫）
const blockedModels = [
  'z-ai/glm-latest:free',
  'deepseek/deepseek-r1:free',
  'qwen/qwen3-235b:free',
  'moonshotai/kimi-k2:free',
  'minimax/minimax-m2:free',
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-super-vl',
  'nvidia/nemotron-3.5-lightning',
  'gemini-4-hydrogen',
  'mistralai/mistral-large'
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
  'z-ai/glm-latest:free', 'deepseek/deepseek-r1:free', 'qwen/qwen3-235b:free',
  'moonshotai/kimi-k2:free', 'minimax/minimax-m2:free', 'particle-ai/particle-1:free'
].every(isChineseModel);

// 4. 主力模型附圖 SSE 串流：檢查 reasoning 控制、max_tokens、不外洩 reasoning 到正文、回傳真實 model
let b0 = seen.length;
const r = await post({pass: 'secret', prompt: '提問', images: [{type: 'image/png', data: 'AAAA'}]});
out.okStatus = r.status;
out.okHeaders = {
  tier: r.headers.get('x-retrieval-tier'),
  pool: r.headers.get('x-provider-pool'),
  provider: r.headers.get('x-reasoning-provider'),
  model: r.headers.get('x-reasoning-model')
};
out.lines = await readLines(r);
const req = seen[b0] || {body: {}};
out.primaryReq = {
  path: req.path,
  auth: req.auth,
  model: req.body.model,
  stream: req.body.stream,
  maxTokens: req.body.max_tokens,
  reasoning: req.body.reasoning,
  hasImg: hasImgPart(req.body),
  hasStructured: !!req.body.response_format || !!req.body.structured_outputs
};

// 5. light: true（十種視覺筆記純文字）→ nvidia/nemotron-3.5-lightning:free、關閉推理、無 structured_outputs
b0 = seen.length;
const lightLines = await last({pass: 'secret', prompt: '整理提問', light: true});
const lReq = seen[b0]?.body || {};
out.lightReq = {
  model: lReq.model,
  contentType: typeof lReq.messages?.[0]?.content,
  maxTokens: lReq.max_tokens,
  reasoning: lReq.reasoning,
  hasStructured: !!lReq.response_format || !!lReq.structured_outputs,
  done: lightLines.at(-1)
};

// 6. 手動切換至 lightning：純文字成功（reasoning 2048）；附圖攔截 400 image_not_supported
b0 = seen.length;
const fastTextLines = await last({pass: 'secret', prompt: '純文字重試', model: MODELS.fastText.id});
out.fastManualText = {
  model: seen[b0]?.body?.model,
  reasoning: seen[b0]?.body?.reasoning,
  done: fastTextLines.at(-1)
};
b0 = seen.length;
const fastImgRes = await post({pass: 'secret', prompt: '附圖', images: [{type: 'image/png', data: 'AAAA'}], model: MODELS.fastText.id});
out.fastManualImg = {status: fastImgRes.status, body: await fastImgRes.json(), llmCalls: seen.slice(b0).filter(x => isLlmPath(x.path)).length};

// 7. OPENROUTER_REASONING_TOKENS 覆寫測試
process.env.OPENROUTER_REASONING_TOKENS = 'off';
b0 = seen.length;
await (await post({pass: 'secret', prompt: 'p'})).text();
out.overrideReasoningOff = seen[b0]?.body?.reasoning;
delete process.env.OPENROUTER_REASONING_TOKENS;

// 8. 截短 / 安全封鎖 / 空回覆 / 推理耗盡無正文 / 不支援 reasoning 同模型重試
mode = 'long';
out.long = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'blocked';
out.blocked = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'empty';
out.empty = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'reasoning_exhausted';
out.reasoningExhausted = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'noreason';
b0 = seen.length;
out.noreason = (await last({pass: 'secret', prompt: 'p'})).pop();
out.noreasonModels = seen.slice(b0).filter(x => isLlmPath(x.path)).map(x => x.body.model);

// 9. 錯誤透明度與零靜默降級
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
out.dailyLimit = await errCheck('daily_limit');
out.busy429 = await errCheck('provider_busy_429');
out.busy503 = await errCheck('503');
out.sse503 = await errCheck('sse_503');
out.err402 = await errCheck('402');
out.err401 = await errCheck('401');
out.err404 = await errCheck('404');
out.timeout = await errCheck('timeout', {PROVIDER_TIMEOUT_MS: '120'});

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
const utLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.userTextBranch = {
  tierHeader: utRes.headers.get('x-retrieval-tier'),
  done: utLines[utLines.length - 1],
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  sentPrompt: utLlm ? msgText(utLlm.body) : ''
};

b4 = seen.length;
const urlRes = await post({pass: 'secret', prompt: '請核對這篇書評 https://example.com/book-review-abc', search: true});
await readLines(urlRes);
const urlLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.urlJinaBranch = {
  tierHeader: urlRes.headers.get('x-retrieval-tier'),
  jinaPaths: seen.slice(b4).filter(x => x.path.startsWith('/jina/')).map(x => x.path),
  sentPrompt: urlLlm ? msgText(urlLlm.body) : ''
};

s1Mode = 'huge';
b4 = seen.length;
const hugeRes = await post({pass: 'secret', prompt: '《刻意練習》提問與批評', search: true});
const hugeDone = (await readLines(hugeRes)).pop();
const hugeLlm = seen.slice(b4).find(x => isLlmPath(x.path));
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
const l0Llm = seen.slice(b4).find(x => isLlmPath(x.path));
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
const maLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.modeAImageSkip = {
  tierHeader: maRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  sentPrompt: maLlm ? msgText(maLlm.body) : ''
};

b4 = seen.length;
const mbPrompt = '你是閱讀協作者\n上一張圖的書名：舊書甲；章節：沒有\n這是封面、目錄或前言，用途是篩書。用戶未讀內文，沒有重述。\n用戶指明的篩書書名／線索：刻意練習\n開頭三行固定格式，每行一項：';
const mbRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '刻意練習'});
await readLines(mbRes);
const mbLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.modeBCoverSerpApi = {
  tierHeader: mbRes.headers.get('x-retrieval-tier'),
  serpApiCalled: seen.slice(b4).some(x => x.path.startsWith('/serpapi')),
  hasInlineImage: mbLlm ? hasImgPart(mbLlm.body) : false,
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
const mbTextLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.modeBTextOnly = {
  tierHeader: mbTextRes.headers.get('x-retrieval-tier'),
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length,
  hasInlineImage: mbTextLlm ? hasImgPart(mbTextLlm.body) : false,
  sentPrompt: mbTextLlm ? msgText(mbTextLlm.body) : ''
};

b4 = seen.length;
const mbNoTitlePrompt = '你是閱讀協作者\n上一張圖的書名：刻意練習；章節：第一章\n這是封面、目錄或前言，用途是篩書。用戶未讀內文，沒有重述。\n開頭三行固定格式，每行一項：';
const mbNoTitleRes = await post({pass: 'secret', prompt: mbNoTitlePrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B'});
await mbNoTitleRes.text();
out.modeBNoTitleNoLeak = {
  tierHeader: mbNoTitleRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length
};

s1Mode = 'empty';
b4 = seen.length;
const mbMissRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '不存在的冷門自費出版2099'});
await readLines(mbMissRes);
out.modeBCoverMissFallback = {
  tierHeader: mbMissRes.headers.get('x-retrieval-tier'),
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length
};

// 全域確認：絕未呼叫 Gemini / Mistral / Groq
out.legacyCalls = seen.filter(x => /^\/(gemini|mistral|groq)\//.test(x.path)).length;

fake.close();

// 核心斷言
assert.equal(out.unconfiguredOnlyLegacyGet, false);
assert.equal(out.unconfiguredOnlyLegacyPost, 503);
assert.equal(out.unconfiguredGet, false);
assert.equal(out.unconfiguredPost, 503);
assert.equal(out.cfg.configured, true);
assert.deepEqual(out.cfg.providers, ['openrouter']);
assert.equal(out.cfg.model, 'nvidia/nemotron-3.5-super-vl:free');
assert.equal(out.cfg.fastModel, 'nvidia/nemotron-3.5-lightning:free');
assert.equal(out.cfg.region, 'iad1');
assert.equal(out.cfg.maxDuration, 180);
assert.equal(out.cfg.serverTimeoutMs, OPENROUTER_CONFIG.serverTimeoutMs);
assert.equal(out.cfg.fetchTimeoutMs, OPENROUTER_CONFIG.fetchTimeoutMs);
assert.equal(out.cfg.digestBatchSize, 4);
assert.equal(out.cfg.digestGapMs, 4000);
assert.equal(out.wrongPass, 401);
assert.equal(out.noPrompt, 400);
assert.equal(out.tooMany, 413);
assert.equal(out.badType, 400);
assert.equal(out.chineseFlags, true);
assert.equal(out.blockedModelLlmCalls, 0);
assert.ok(out.blockedModelChecks.every(x => x.threw && x.http === 400 && x.error === 'model_not_allowed'));
assert.equal(out.okStatus, 200);
assert.deepEqual(out.okHeaders, {tier: 'user_text', pool: 'openrouter', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free'});
assert.deepEqual(out.lines[0], {status: 'thinking', model: 'nvidia/nemotron-3.5-super-vl:free'});
assert.equal(out.primaryReq.path, '/openrouter/chat/completions');
assert.equal(out.primaryReq.auth, 'Bearer or-test-key');
assert.equal(out.primaryReq.model, 'nvidia/nemotron-3.5-super-vl:free');
assert.equal(out.primaryReq.stream, true);
assert.equal(out.primaryReq.maxTokens, 20480);
assert.deepEqual(out.primaryReq.reasoning, {max_tokens: 4096});
assert.equal(out.primaryReq.hasImg, true);
assert.equal(out.primaryReq.hasStructured, false);
const combinedText = out.lines.map(x => x.t || '').join('');
assert.ok(combinedText.includes('[未驗證—缺來源]') && !combinedText.includes('內部推理'));
assert.equal(out.lines.at(-1).done, true);
assert.equal(out.lines.at(-1).provider, 'openrouter');
assert.equal(out.lines.at(-1).model, 'nvidia/nemotron-3.5-super-vl-20261015');
assert.equal(out.lines.at(-1).requestedModel, 'nvidia/nemotron-3.5-super-vl:free');
assert.equal(out.lightReq.model, 'nvidia/nemotron-3.5-lightning:free');
assert.equal(out.lightReq.contentType, 'string');
assert.equal(out.lightReq.maxTokens, 16384);
assert.deepEqual(out.lightReq.reasoning, {enabled: false});
assert.equal(out.lightReq.hasStructured, false);
assert.equal(out.lightReq.done.model, 'nvidia/nemotron-3.5-lightning-20260807');
assert.equal(out.fastManualText.model, 'nvidia/nemotron-3.5-lightning:free');
assert.deepEqual(out.fastManualText.reasoning, {max_tokens: 2048});
assert.equal(out.fastManualText.done.done, true);
assert.equal(out.fastManualImg.status, 400);
assert.equal(out.fastManualImg.body.error, 'image_not_supported');
assert.equal(out.fastManualImg.llmCalls, 0);
assert.deepEqual(out.overrideReasoningOff, {enabled: false});
assert.equal(out.long.truncated, true);
assert.equal(out.long.stop, 'length');
assert.equal(out.blocked.error, 'refused');
assert.equal(out.empty.error, 'upstream');
assert.equal(out.reasoningExhausted.error, 'reasoning_exhausted');
assert.equal(out.noreason.done, true);
assert.deepEqual(out.noreasonModels, ['nvidia/nemotron-3.5-super-vl:free', 'nvidia/nemotron-3.5-super-vl:free']);
assert.equal(out.dailyLimit.last.error, 'daily_limit');
assert.equal(out.dailyLimit.last.status, 429);
assert.equal(out.dailyLimit.llmCalls, 1);
assert.equal(out.busy429.last.error, 'provider_busy');
assert.equal(out.busy429.last.status, 429);
assert.equal(out.busy429.llmCalls, 1);
assert.equal(out.busy503.last.error, 'provider_busy');
assert.equal(out.busy503.last.status, 503);
assert.equal(out.busy503.llmCalls, 1);
assert.equal(out.sse503.last.error, 'provider_busy');
assert.equal(out.sse503.last.status, 503);
assert.equal(out.sse503.llmCalls, 1);
assert.equal(out.err402.last.error, 'insufficient_credits');
assert.equal(out.err402.last.status, 402);
assert.equal(out.err401.last.error, 'server_key');
assert.equal(out.err401.last.status, 401);
assert.equal(out.err404.last.error, 'model_unavailable');
assert.equal(out.err404.last.status, 404);
assert.equal(out.timeout.last.error, 'server_timeout');
assert.equal(out.timeout.last.status, 504);
assert.equal(typeof out.timeout.last.elapsedMs, 'number');
assert.ok(!String(out.timeout.last.detail || '').includes('This operation was aborted'));
assert.equal(out.timeout.llmCalls, 1);
assert.equal(out.legacyCalls, 0);
assert.equal(out.shortCircuit.tierHeader, 'short_circuit');
assert.equal(out.shortCircuit.llmCalls, 0);
assert.ok(out.shortCircuit.text.includes('[未驗證—缺來源]'));
assert.equal(out.userTextBranch.tierHeader, 'user_text');
assert.equal(out.userTextBranch.s1Calls, 0);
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
assert.equal(out.modeBCoverPromptHint.tierHeader, 'cover+L0+L1(ddg+jina)');
assert.equal(out.modeBTextOnly.tierHeader, 'L0+L1(ddg+jina)');
assert.equal(out.modeBTextOnly.llmCalls, 1);
assert.equal(out.modeBTextOnly.hasInlineImage, false);
assert.equal(out.modeBNoTitleNoLeak.tierHeader, 'user_text');
assert.equal(out.modeBNoTitleNoLeak.s1Calls, 0);
assert.equal(out.modeBCoverMissFallback.tierHeader, 'user_text');
assert.equal(out.modeBCoverMissFallback.llmCalls, 1);

console.log(JSON.stringify(out));
