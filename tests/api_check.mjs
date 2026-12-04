// 測試 api/ask.js：用本機假 Stage 1 檢索端點與假 Gemini / Mistral / Groq / OpenRouter 伺服器（SSE），全程離線不花額度。
// 由 tests/test_local.py 或 node tests/api_check.mjs 直接執行；輸出 JSON 結果並自我斷言核心契約。
import assert from 'node:assert/strict';
import http from 'node:http';

const seen = [];
let mode = 'ok';
let s1Mode = 'rich'; // 'rich' | 'huge' | 'l0only' | 'empty' | 'ddg429' | 'serper'

const chunk = (text, finishReason) => `data: ${JSON.stringify({candidates: [{content: {role: 'model', parts: [{text}]}, ...(finishReason ? {finishReason} : {})}]})}\r\n\r\n`;
const safeJson = s => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const entry = {
      title: req.headers['x-title'] || '',
      ua: req.headers['user-agent'] || '',
      path: req.url,
      method: req.method,
      body: safeJson(body),
      key: req.headers['x-goog-api-key'] || '',
      serperKey: req.headers['x-api-key'] || '',
      auth: req.headers.authorization || ''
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

    // ==================== Stage 2 假推理供應商 ====================
    if (req.url.startsWith('/openrouter/')) {
      if (mode === 'or429') { res.writeHead(429, {'content-type': 'application/json'}); return res.end('{"error":{"message":"Rate limit exceeded: free-models-per-day","code":429}}'); }
      res.writeHead(200, {'content-type': 'text/event-stream'});
      res.write(': OPENROUTER PROCESSING\n\n');
      res.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {content: '書名：《OR》'}, finish_reason: null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
      return res.end();
    }

    if (req.url.startsWith('/groq/')) {
      if (mode === 'groq429' || mode === 'quota' || mode === 'alldown') {
        res.writeHead(429, {'content-type': 'application/json'});
        return res.end('{"error":{"message":"Rate limit reached for model on tokens per minute (TPM)","code":"rate_limit_exceeded"}}');
      }
      if (mode === 'groq_noreason' && entry.body.reasoning_effort) {
        res.writeHead(400, {'content-type': 'application/json'});
        return res.end('{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}');
      }
      res.writeHead(200, {'content-type': 'text/event-stream'});
      res.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {content: '書名：《GQ》\n[未驗證-缺來源]'}, finish_reason: null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
      return res.end();
    }

    if (req.url.startsWith('/mistral/')) {
      if (mode === 'mitimeout') {
        setTimeout(() => { try { res.writeHead(504); res.end('timeout'); } catch (e) {} }, 280);
        return;
      }
      if (mode === 'noreason' && entry.body.reasoning_effort) { res.writeHead(400, {'content-type': 'application/json'}); return res.end('{"message":"reasoning_effort is not supported for this model"}'); }
      if (mode === 'alldown') { res.writeHead(500, {'content-type': 'application/json'}); return res.end('{"error":{"message":"internal error"}}'); }
      if (mode === 'ghempty') {
        res.writeHead(200, {'content-type': 'text/event-stream'});
        res.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
        return res.end();
      }
      if (mode === 'ghjson') {
        res.writeHead(200, {'content-type': 'application/json'});
        return res.end(JSON.stringify({choices: [{index: 0, message: {role: 'assistant', content: '書名：《JSON》'}, finish_reason: 'stop'}]}));
      }
      if (mode === 'ghstreamerr') {
        res.writeHead(200, {'content-type': 'text/event-stream'});
        res.write(`data: ${JSON.stringify({error: {code: 'server_error', message: 'stream failed'}})}\n\n`);
        return res.end();
      }
      if (mode === 'gh429' || mode === 'quota_chain' || mode === 'quota') { res.writeHead(429, {'content-type': 'application/json'}); return res.end('{"error":{"code":"RateLimitReached"}}'); }
      res.writeHead(200, {'content-type': 'text/event-stream'});
      const d = (content, finish_reason = null) => `data: ${JSON.stringify({choices: [{index: 0, delta: content ? {content} : {}, finish_reason}]})}\n\n`;
      res.write(d([{type: 'thinking', thinking: [{type: 'text', text: '內部思考'}]}]));
      res.write(d([{type: 'thinking', thinking: [{type: 'text', text: '。'}]}, {type: 'text', text: '書名：《GH》\n'}]));
      res.write(d('【核對】甲。'));
      res.write(d('', mode === 'ghlen' ? 'length' : mode === 'ghfilter' ? 'content_filter' : 'stop'));
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    // Gemini 模擬端點
    if (mode === 'quota' || mode === 'quota_chain') {
      res.writeHead(429, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 429, message: 'You exceeded your current quota, please check your plan.', status: 'RESOURCE_EXHAUSTED'}}));
    }
    if (mode === 'alldown' || (mode === 'pro503' && req.url.includes('gemini-3.1-pro-preview'))) {
      res.writeHead(503, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE'}}));
    }
    if (mode === 'nopro' && req.url.includes('gemini-3.1-pro-preview')) {
      res.writeHead(404, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 404, message: 'models/gemini-3.1-pro-preview is not found', status: 'NOT_FOUND'}}));
    }
    if (mode === 'nothink' && entry.body.generationConfig?.thinkingConfig) {
      res.writeHead(400, {'content-type': 'application/json'});
      return res.end(JSON.stringify({error: {code: 400, message: 'thinking_level is not supported by this model', status: 'INVALID_ARGUMENT'}}));
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    if (mode === 'blocked') { res.write(chunk('', 'SAFETY')); return res.end(); }
    res.write(chunk('書名：《測試》\n'));
    res.write(chunk('【核對】一。', mode === 'long' ? 'MAX_TOKENS' : 'STOP'));
    res.end();
  });
});

await new Promise(r => fake.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${fake.address().port}`;
process.env.GEMINI_BASE_URL = base;
process.env.GOOGLE_BOOKS_URL = `${base}/gbooks`;
process.env.OPENLIBRARY_URL = `${base}/openlib`;
process.env.WIKIPEDIA_ZH_URL = `${base}/wikizh`;
process.env.WIKIPEDIA_EN_URL = `${base}/wikien`;
process.env.DDG_HTML_URL = `${base}/ddg`;
process.env.SERPER_URL = `${base}/serper`;
process.env.SERPAPI_URL = `${base}/serpapi`;
process.env.JINA_BASE_URL = `${base}/jina/`;

for (const k of ['GEMINI_API_KEY', 'MISTRAL_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_BOOKS_API_KEY', 'SERPER_API_KEY', 'SERPAPI_API_KEY', 'ENGINE_ORDER', 'APP_PASSCODE']) {
  delete process.env[k];
}

const isStage1Path = p => /^\/(gbooks|openlib|wikizh|wikien|ddg|serper|serpapi|jina\/)/.test(p);
const isLlmPath = p => !isStage1Path(p);

const out = {};
const api = await import('../api/ask.js');
const post = body => api.POST(new Request('http://x/api/ask', {method: 'POST', body: JSON.stringify(body)}));
const readLines = async res => (await res.text()).trim().split('\n').map(l => JSON.parse(l));
const last = async b => readLines(await post(b));

out.unconfiguredGet = (await api.GET().json()).configured;
out.unconfiguredPost = (await post({pass: 'x', prompt: 'p'})).status;

process.env.GEMINI_API_KEY = 'test-key';
process.env.APP_PASSCODE = ' secret\n';
const cfgJson = await api.GET().json();
out.configuredGet = cfgJson.configured;
out.maxDuration = cfgJson.maxDuration;
out.wrongPass = (await post({pass: 'nope', prompt: 'p'})).status;
out.noPrompt = (await post({pass: 'secret', prompt: ''})).status;
out.tooMany = (await post({pass: 'secret', prompt: 'p', images: Array(5).fill({type: 'image/png', data: 'AA=='})})).status;
out.badType = (await post({pass: 'secret', prompt: 'p', images: [{type: 'image/gif', data: 'AA=='}]})).status;

const r = await post({pass: 'secret', prompt: '提問', images: [{type: 'image/png', data: 'AAAA'}]});
out.okStatus = r.status;
out.okHeaders = {
  tier: r.headers.get('x-retrieval-tier'),
  provider: r.headers.get('x-reasoning-provider'),
  model: r.headers.get('x-reasoning-model')
};
out.lines = await readLines(r);
const req = seen[0] || {body: {}};
out.path = req.path;
out.key = req.key;
out.parts = (req.body.contents || [{}])[0].parts;
out.config = req.body.generationConfig;

mode = 'long';
out.long = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'nothink';
out.nothink = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'nopro';
const before = seen.length;
out.nopro = (await last({pass: 'secret', prompt: 'p'})).pop();
out.noproPaths = seen.slice(before).map(x => x.path);
mode = 'pro503';
out.pro503 = (await last({pass: 'secret', prompt: 'p'})).pop();

// search=true 時：Gemini 絕不綁定 googleSearch（tools 為 null），改由 Stage 1 獨立檢索注入證據並對來源去重
mode = 'ok';
s1Mode = 'rich';
const b2 = seen.length;
const srRes = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
out.searchHeaders = {
  tier: srRes.headers.get('x-retrieval-tier'),
  provider: srRes.headers.get('x-reasoning-provider')
};
out.search = (await readLines(srRes)).pop();
const srLlm = seen.slice(b2).find(x => isLlmPath(x.path));
out.searchTools = (srLlm && srLlm.body.tools) || null;
out.plainTools = seen[0].body.tools || null;
out.openlibUa = (seen.slice(b2).find(x => x.path.startsWith('/openlib')) || {}).ua || '';

mode = 'ok';
let bl = seen.length;
await (await post({pass: 'secret', prompt: 'p', light: true})).text();
out.lightPath = seen[bl] ? seen[bl].path : '';
mode = 'blocked';
out.blocked = (await last({pass: 'secret', prompt: 'p'})).pop();

// ---- Mistral 做主引擎，Gemini 做後備（用 ENGINE_ORDER 指定次序，缺 GROQ/OPENROUTER Key 靜默跳過）----
process.env.ENGINE_ORDER = 'openrouter,mistral,gemini';
process.env.MISTRAL_API_KEY = 'mi-test';
process.env.MISTRAL_URL = `${base}/mistral/chat/completions`;
out.ghGet = await api.GET().json();
mode = 'gh';
let b3 = seen.length;
out.gh = await last({pass: 'secret', prompt: '提問', images: [{type: 'image/png', data: 'AAAA'}]});
out.ghReq = seen.slice(b3).map(x => ({path: x.path, auth: x.auth, model: x.body.model, stream: x.body.stream, effort: x.body.reasoning_effort, content: x.body.messages && x.body.messages[0].content}));
mode = 'gh429';
b3 = seen.length;
out.ghFallback = (await last({pass: 'secret', prompt: 'p'})).pop();
out.ghFallbackPaths = seen.slice(b3).map(x => x.path.split('?')[0] + (x.body.model ? ' ' + x.body.model : ''));
mode = 'ghlen';
out.ghLen = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'ghfilter';
out.ghFilter = (await last({pass: 'secret', prompt: 'p'})).pop();

// Stage 1 獨立檢索下，即使 ENGINE_ORDER 把 Mistral 排第一，Mistral 也能直接收到同樣的 Stage 1 證據包完成回答（不再硬綁 Gemini）
mode = 'gh';
s1Mode = 'rich';
b3 = seen.length;
out.searchBoth = (await last({pass: 'secret', prompt: '《刻意練習》提問', search: true})).pop();
out.searchBothFirst = seen.slice(b3).find(x => isLlmPath(x.path)).path.split('?')[0];

mode = 'ghstreamerr';
out.ghStreamErr = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'noreason';
let b4 = seen.length;
out.noReason = (await last({pass: 'secret', prompt: 'p'})).pop();
out.noReasonReq = seen.slice(b4).map(x => String(x.body.reasoning_effort));
mode = 'ghempty';
out.ghEmpty = (await last({pass: 'secret', prompt: 'p'})).pop();
mode = 'ghjson';
out.ghJson = await last({pass: 'secret', prompt: 'p'});
mode = 'alldown';
out.allDown = (await last({pass: 'secret', prompt: 'p'})).pop();
delete process.env.MISTRAL_API_KEY;
mode = 'quota';
out.quota = (await last({pass: 'secret', prompt: 'p'})).pop();
process.env.MISTRAL_API_KEY = 'mi-test';

// ---- OpenRouter 做主引擎 ----
process.env.OPENROUTER_API_KEY = 'or-test';
process.env.OPENROUTER_URL = `${base}/openrouter/chat/completions`;
out.orGet = (await api.GET().json()).providers;
mode = 'or';
b4 = seen.length;
out.or = await last({pass: 'secret', prompt: '提問', images: [{type: 'image/png', data: 'AAAA'}]});
out.orReq = seen.slice(b4).map(x => ({path: x.path, auth: x.auth, title: x.title, model: x.body.model, reasoning: x.body.reasoning, content: x.body.messages && x.body.messages[0].content}));
mode = 'or429';
b4 = seen.length;
out.or429 = (await last({pass: 'secret', prompt: 'p'})).pop();
out.or429Models = seen.slice(b4).map(x => x.body.model || x.path.split('?')[0]);

// 環境變數列了中國模型也會略過（含 Groq）
process.env.GROQ_API_KEY = 'gq-test';
process.env.GROQ_URL = `${base}/groq/chat/completions`;
process.env.ENGINE_ORDER = 'openrouter,mistral,groq,gemini';
process.env.OPENROUTER_MODELS = 'deepseek/deepseek-v4:free,qwen/qwen3.8-27b:free,openrouter/free,baidu/ernie-5.5-flash-preview:free,z-ai/glm-5.3,moonshotai/kimi-k3,google/gemma-4-31b-it:free';
process.env.MISTRAL_MODELS = 'zai-glm-5-3,mistral-large-4-0';
process.env.GROQ_MODELS = 'deepseek-r1-distill-llama-70b,qwen-qwq-32b,openai/gpt-oss-120b';
b4 = seen.length;
await last({pass: 'secret', prompt: 'p'});
out.filtered = seen.slice(b4).map(x => x.body.model || 'gemini');
delete process.env.OPENROUTER_MODELS;
delete process.env.MISTRAL_MODELS;
delete process.env.GROQ_MODELS;

// ---- 預設次序：ORDER_DEFAULT = gemini,mistral,groq,openrouter ----
delete process.env.ENGINE_ORDER;
out.defaultOrder = (await api.GET().json()).providers;
delete process.env.GROQ_API_KEY;
out.defaultOrderNoGroq = (await api.GET().json()).providers;
process.env.GROQ_API_KEY = 'gq-test';

mode = 'ok';
b4 = seen.length;
out.defaultFirst = (await last({pass: 'secret', prompt: 'p'})).pop();
out.defaultFirstPath = seen[b4].path.split('?')[0];

// Gemini 429 + Mistral 429 → 自動切換到第 3 順位 Groq（並將短橫線正規化為長破折號 [未驗證—缺來源]）
mode = 'quota_chain';
b4 = seen.length;
const gqLines = await last({pass: 'secret', prompt: 'p'});
out.groqFallbackText = gqLines.map(x => x.t || '').join('');
out.groqFallback = gqLines.pop();
out.groqFallbackPaths = seen.slice(b4).map(x => x.body.model || x.path.split('?')[0]);

// Gemini 429 + Mistral 429 + Groq 429 → 自動切換到第 4 順位 OpenRouter
mode = 'quota';
b4 = seen.length;
out.geminiQuota = (await last({pass: 'secret', prompt: 'p'})).pop();
out.geminiQuotaPaths = seen.slice(b4).map(x => x.body.model || x.path.split('?')[0]);

// Stage 1 檢索後，Gemini / Mistral / Groq 全部 429 時，OpenRouter 收到完整 FALLBACK_CHECK ＋ Stage 1 [已檢索確認] 證據包
s1Mode = 'rich';
b4 = seen.length;
out.searchFallback = (await last({pass: 'secret', prompt: '《刻意練習》提問', search: true})).pop();
const orq = seen.slice(b4).find(x => x.path.startsWith('/openrouter/'));
out.searchFallbackPrompt = orq ? orq.body.messages[0].content.slice(-1)[0].text : '';

// light=true 視覺筆記：後備引擎不加 FALLBACK_CHECK，也不跑外部 Stage 1 搜尋
b4 = seen.length;
out.lightFallback = (await last({pass: 'secret', prompt: '整理提問', light: true})).pop();
const lorq = seen.slice(b4).find(x => x.path.startsWith('/openrouter/'));
out.lightFallbackPrompt = lorq ? lorq.body.messages[0].content.slice(-1)[0].text : '';

// 逾時自動切換：Mistral 逾時（280ms > 120ms）→ 自動切去 Groq
process.env.ENGINE_ORDER = 'mistral,groq';
process.env.PROVIDER_TIMEOUT_MS = '120';
mode = 'mitimeout';
const toRes = await post({pass: 'secret', prompt: 'p'});
out.timeoutHeaderProvider = toRes.headers.get('x-reasoning-provider');
out.timeoutFallback = (await readLines(toRes)).pop();
delete process.env.PROVIDER_TIMEOUT_MS;
delete process.env.ENGINE_ORDER;

// ==================== Stage 1 專項驗證 ====================
mode = 'ok';

// 1. 零來源確定性短路（short_circuit）：不呼叫任何 Stage 2 LLM，直接回傳 [未驗證—缺來源]
s1Mode = 'empty';
b4 = seen.length;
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

// 2. 分流 A（user_text）：足夠長度的貼入原文或附圖跳過外部搜尋，標 [讀者貼入原文]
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
  sentPrompt: utLlm ? utLlm.body.contents[0].parts.slice(-1)[0].text : ''
};

// 3. 分流 B（url_jina）：輸入含 https:// 書評網址時經 r.jina.ai 擷取正文並標註 [已檢索確認]
b4 = seen.length;
const urlRes = await post({pass: 'secret', prompt: '請核對這篇書評 https://example.com/book-review-abc', search: true});
const urlLines = await readLines(urlRes);
const urlLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.urlJinaBranch = {
  tierHeader: urlRes.headers.get('x-retrieval-tier'),
  done: urlLines[urlLines.length - 1],
  jinaPaths: seen.slice(b4).filter(x => x.path.startsWith('/jina/')).map(x => x.path),
  sentPrompt: urlLlm ? urlLlm.body.contents[0].parts.slice(-1)[0].text : ''
};

// 4. L0 + L1 超長來源硬壓縮：證據包嚴格截斷於 <= 3,500 字元
s1Mode = 'huge';
b4 = seen.length;
const hugeRes = await post({pass: 'secret', prompt: '《刻意練習》提問與批評', search: true});
const hugeLines = await readLines(hugeRes);
const hugeDone = hugeLines[hugeLines.length - 1];
const hugeLlm = seen.slice(b4).find(x => isLlmPath(x.path));
const hugePrompt = hugeLlm ? hugeLlm.body.contents[0].parts.slice(-1)[0].text : '';
const packEnd = hugePrompt.indexOf('\n\n《刻意練習》提問與批評');
const evidencePack = packEnd >= 0 ? hugePrompt.slice(0, packEnd) : '';
out.evidenceCompression = {
  tierHeader: hugeRes.headers.get('x-retrieval-tier'),
  providerHeader: hugeRes.headers.get('x-reasoning-provider'),
  packLength: evidencePack.length,
  debugChars: hugeDone.debug && hugeDone.debug.evidenceChars,
  hasVerifiedTag: evidencePack.includes('[已檢索確認]') && evidencePack.includes('[來源1]'),
  hasRefusalRule: evidencePack.includes('[未驗證—缺來源]')
};

// 5. 僅命中 L0（L1 無結果或被限流）：注入 L0 書目並強制其餘標 [未驗證—缺來源] 及提示補拍目錄／貼書評網址
s1Mode = 'l0only';
b4 = seen.length;
const l0Res = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
const l0Lines = await readLines(l0Res);
const l0Llm = seen.slice(b4).find(x => isLlmPath(x.path));
out.l0OnlyGate = {
  tierHeader: l0Res.headers.get('x-retrieval-tier'),
  done: l0Lines[l0Lines.length - 1],
  sentPrompt: l0Llm ? l0Llm.body.contents[0].parts.slice(-1)[0].text : ''
};

// 6. DDG 429 / 驗證碼封鎖時靜默放棄不拋錯，平滑退回 L0；以及可選 SERPER_API_KEY 優先使用
s1Mode = 'ddg429';
const ddg429Lines = await last({pass: 'secret', prompt: '《刻意練習》提問', search: true});
out.ddgBlockedGraceful = ddg429Lines[ddg429Lines.length - 1];

process.env.SERPER_API_KEY = 'sp-test';
s1Mode = 'serper';
const spLines = await last({pass: 'secret', prompt: '《刻意練習》提問', search: true});
out.serperPreferred = spLines[spLines.length - 1];
delete process.env.SERPER_API_KEY;

// 7. L0 已足夠深厚（>= 1,200 字）時，條件式跳過 L1（不查 DDG / Jina），但仍硬截斷於 <= 3,500 字元
s1Mode = 'l0rich';
b4 = seen.length;
const l0rRes = await post({pass: 'secret', prompt: '《刻意練習》提問', search: true});
const l0rLines = await readLines(l0rRes);
out.l0RichSkipL1 = {
  tierHeader: l0rRes.headers.get('x-retrieval-tier'),
  ddgCalls: seen.slice(b4).filter(x => x.path.startsWith('/ddg') || x.path.startsWith('/jina/')).length,
  evidenceChars: l0rLines[l0rLines.length - 1].debug.evidenceChars
};

// 8. 區分模式 A（內文頁圖片 → 跳過網頁搜尋）與模式 B（僅拍封面的篩書圖片＋附帶書名 → 走 L0＋SerpApi / DDG+Jina 補證據包）
s1Mode = 'serpapi';
process.env.SERPAPI_API_KEY = 'sa-test';

// 8a. 模式 A（內文頁圖片）：即使帶有上一張書名或 query，仍嚴格跳過外部搜尋，只用 [讀者貼入原文]
b4 = seen.length;
const maPrompt = '你是閱讀協作者\n上一張圖的書名：刻意練習；章節：第一章\n這是內文頁。用戶已合上書，先自己寫了重述：\n「練習需要即時回饋與明確目標。」\n開頭五行固定格式，每行一項：';
const maRes = await post({pass: 'secret', prompt: maPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'A', query: '刻意練習'});
const maLines = await readLines(maRes);
const maLlm = seen.slice(b4).find(x => isLlmPath(x.path));
out.modeAImageSkip = {
  tierHeader: maRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length,
  done: maLines[maLines.length - 1],
  sentPrompt: maLlm ? maLlm.body.contents[0].parts.slice(-1)[0].text : ''
};

// 8b. 模式 B（僅拍封面圖片＋前端同時送出 query 書名，配置 SERPAPI_API_KEY）：走 L0＋SerpApi＋Jina 補齊證據包，並同時保留封面圖送入 Stage 2
b4 = seen.length;
const mbPrompt = '你是閱讀協作者\n上一張圖的書名：舊書甲；章節：沒有\n這是封面、目錄或前言，用途是篩書。用戶未讀內文，沒有重述。\n用戶指明的篩書書名／線索：刻意練習\n開頭三行固定格式，每行一項：';
const mbRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '刻意練習'});
const mbLines = await readLines(mbRes);
const mbLlm = seen.slice(b4).find(x => isLlmPath(x.path));
const mbParts = mbLlm ? mbLlm.body.contents[0].parts : [];
out.modeBCoverSerpApi = {
  tierHeader: mbRes.headers.get('x-retrieval-tier'),
  done: mbLines[mbLines.length - 1],
  serpApiCalled: seen.slice(b4).some(x => x.path.startsWith('/serpapi')),
  hasInlineImage: !!(mbParts[0] && mbParts[0].inlineData && mbParts[0].inlineData.data === 'AAAA'),
  sentPrompt: mbParts.length ? mbParts[mbParts.length - 1].text : ''
};
delete process.env.SERPAPI_API_KEY;

// 8c. 模式 B（無付費搜尋 Key，僅靠提示詞「用戶指明的篩書書名／線索」）：自動走免 Key L0＋DDG＋Jina 補齊證據包
s1Mode = 'rich';
b4 = seen.length;
const mbDdgRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true});
out.modeBCoverPromptHint = {
  tierHeader: mbDdgRes.headers.get('x-retrieval-tier'),
  done: (await readLines(mbDdgRes)).pop()
};

// 8d. 模式 B（拍詳細目錄但未填本次書名，且存在「上一張圖的書名：刻意練習」）：絕不誤搜上一本書，直接走 user_text 分析附圖
b4 = seen.length;
const mbNoTitlePrompt = '你是閱讀協作者\n上一張圖的書名：刻意練習；章節：第一章\n這是封面、目錄或前言，用途是篩書。用戶未讀內文，沒有重述。\n開頭三行固定格式，每行一項：';
const mbNoTitleRes = await post({pass: 'secret', prompt: mbNoTitlePrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B'});
await mbNoTitleRes.text();
out.modeBNoTitleNoLeak = {
  tierHeader: mbNoTitleRes.headers.get('x-retrieval-tier'),
  s1Calls: seen.slice(b4).filter(x => isStage1Path(x.path)).length
};

// 8e. 模式 B（拍封面＋附書名，但外部檢索全數零命中）：不觸發 short_circuit 丟棄圖片，平滑退回 user_text 交 Stage 2 讀圖
s1Mode = 'empty';
b4 = seen.length;
const mbMissRes = await post({pass: 'secret', prompt: mbPrompt, images: [{type: 'image/png', data: 'AAAA'}], search: true, mode: 'B', query: '不存在的冷門自費出版2099'});
const mbMissLines = await readLines(mbMissRes);
out.modeBCoverMissFallback = {
  tierHeader: mbMissRes.headers.get('x-retrieval-tier'),
  llmCalls: seen.slice(b4).filter(x => isLlmPath(x.path)).length,
  done: mbMissLines[mbMissLines.length - 1]
};

delete process.env.OPENROUTER_API_KEY;
delete process.env.GROQ_API_KEY;
delete process.env.GEMINI_API_KEY;
out.ghOnlyGet = (await api.GET().json()).providers;

fake.close();

// 執行獨立執行的核心斷言（確保單獨跑 node tests/api_check.mjs 亦直接驗證所有關鍵不變量）
assert.equal(out.maxDuration, 60);
assert.equal(out.searchTools, null);
assert.deepEqual(out.defaultOrder, ['gemini', 'mistral', 'groq', 'openrouter']);
assert.deepEqual(out.defaultOrderNoGroq, ['gemini', 'mistral', 'openrouter']);
assert.equal(out.shortCircuit.tierHeader, 'short_circuit');
assert.equal(out.shortCircuit.providerHeader, 'none');
assert.equal(out.shortCircuit.llmCalls, 0);
assert.ok(out.shortCircuit.text.includes('[未驗證—缺來源]'));
assert.equal(out.userTextBranch.tierHeader, 'user_text');
assert.equal(out.userTextBranch.s1Calls, 0);
assert.ok(out.userTextBranch.sentPrompt.includes('[讀者貼入原文]'));
assert.equal(out.urlJinaBranch.tierHeader, 'url_jina');
assert.ok(out.urlJinaBranch.sentPrompt.includes('[已檢索確認]'));
assert.equal(out.evidenceCompression.tierHeader, 'L0+L1(ddg+jina)');
assert.ok(out.evidenceCompression.packLength > 1000 && out.evidenceCompression.packLength <= 3500);
assert.equal(out.evidenceCompression.packLength, out.evidenceCompression.debugChars);
assert.ok(out.evidenceCompression.hasVerifiedTag && out.evidenceCompression.hasRefusalRule);
assert.equal(out.l0OnlyGate.tierHeader, 'L0');
assert.ok(out.l0OnlyGate.sentPrompt.includes('僅命中 L0 公共書目底盤') && out.l0OnlyGate.sentPrompt.includes('[未驗證—缺來源]'));
assert.equal(out.ddgBlockedGraceful.done, true);
assert.equal(out.serperPreferred.retrieval, 'L0+L1(serper+jina)');
assert.equal(out.l0RichSkipL1.tierHeader, 'L0');
assert.equal(out.l0RichSkipL1.ddgCalls, 0);
assert.ok(out.l0RichSkipL1.evidenceChars <= 3500);
assert.equal(out.modeAImageSkip.tierHeader, 'user_text');
assert.equal(out.modeAImageSkip.s1Calls, 0);
assert.equal(out.modeBCoverSerpApi.tierHeader, 'cover+L0+L1(serpapi+jina)');
assert.equal(out.modeBCoverSerpApi.serpApiCalled, true);
assert.equal(out.modeBCoverSerpApi.hasInlineImage, true);
assert.ok(out.modeBCoverSerpApi.sentPrompt.includes('[已檢索確認]'));
assert.equal(out.modeBCoverPromptHint.tierHeader, 'cover+L0+L1(ddg+jina)');
assert.equal(out.modeBNoTitleNoLeak.tierHeader, 'user_text');
assert.equal(out.modeBNoTitleNoLeak.s1Calls, 0);
assert.equal(out.modeBCoverMissFallback.tierHeader, 'user_text');
assert.equal(out.modeBCoverMissFallback.llmCalls, 1);
assert.ok(out.groqFallbackText.includes('[未驗證—缺來源]'));

console.log(JSON.stringify(out));
