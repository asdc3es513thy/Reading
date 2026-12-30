// 集中模型設定檔：Vercel 網頁版僅使用 Google 官方 Gemini API 的 gemini-4-hydrogen（單一引擎，嚴格排除中國 AI、OpenRouter／NVIDIA／Mistral 與靜默切換）。
export const VERCEL_REGION = 'iad1';

export const GEMINI_MODEL = Object.freeze({
  id: 'gemini-4-hydrogen',
  label: 'Gemini 4 Hydrogen',
  provider: 'gemini',
  endpoint: 'https://generativelanguage.googleapis.com/v1/models/gemini-4-hydrogen:streamGenerateContent?alt=sse',
  modalities: Object.freeze(['text', 'image']),
  supportsImages: true,
  maxImages: 3,
  // 思考檔位集中在此（預設 'LOW' 確保速度，日後可單獨改為 'MEDIUM'）；gemini-4-hydrogen 不支援 'MINIMAL' 或關閉思考
  defaultThinking: 'LOW',
  digestThinking: 'LOW',
  validThinkingLevels: Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'XHIGH']),
  // 官方單次同步／串流輸出上限為 65536（思考與正文共用此上限，足夠完整輸出 6 個核心概念＋五步閱讀管線＋2 條蘇格拉底提問不被截斷）
  maxOutputTokens: 65536,
  digestMaxOutputTokens: 65536,
  // Vercel Fluid Compute Hobby 上限 300s；放寬至 200s，留出 20s 餘裕讓後端 180s 逾時先回傳結構化 504
  maxDuration: 200,
  serverTimeoutMs: 180000,
  totalBudgetMs: 190000,
  fetchTimeoutMs: 185000,
  // 十種視覺筆記防撞牆節奏（純手動觸發）：循序分批（4 + 4 + 2 共 3 批），批間冷卻間隔 15 秒
  digestBatchSize: 4,
  digestGapMs: 15000
});

export const ALLOWED_MODEL_IDS = Object.freeze([GEMINI_MODEL.id]);

// 黑名單：封鎖中國 AI 與中國權重衍生模型（含 Z.ai/GLM、DeepSeek、Qwen、Kimi、MiniMax、Particle-1 等）
const CHINESE_MODEL_RE = /(^|[/:])(deepseek|qwen|qwq|alibaba|ali-|z-ai|zai|glm|thudm|zhipu|chatglm|moonshot|kimi|minimax|baidu|ernie|tencent|hunyuan|bytedance|seed|doubao|stepfun|step-?\d|inclusionai|ling-|ring-|xiaomi|mimo|meituan|longcat|kwaipilot|kwai|kling|01-ai|yi-|internlm|intern-|shanghai|baichuan|iflytek|spark-|xingchen|telechat|dots|rednote|xiaohongshu|particle-ai|particle-|sensetime|sensenova|skywork|kunlun|openbmb|minicpm|huawei|pangu|ant-|bailing|openrouter\/(free|auto)$)/i;

// 明確排除：停用 OpenRouter、NVIDIA、Nemotron、Mistral、Gemma 與所有 :free 路由
const EXCLUDED_MODEL_RE = /(^|[/:])(openrouter|nvidia|nemotron|mistral|gemma)|:free$/i;

export function isChineseModel(modelId) {
  return CHINESE_MODEL_RE.test(String(modelId || '').trim());
}

export function assertAllowedModel(modelId) {
  const id = String(modelId || '').trim();
  if (!id) throw new Error('Empty model ID');
  if (isChineseModel(id)) throw new Error(`Chinese AI blocked: ${id}`);
  if (EXCLUDED_MODEL_RE.test(id)) throw new Error(`Excluded model blocked: ${id}`);
  if (!ALLOWED_MODEL_IDS.includes(id)) throw new Error(`Model not in allowlist: ${id}`);
  return id;
}

export function resolveThinkingLevel(raw, light = false) {
  const normalized = String(raw || '').trim().toUpperCase();
  if (GEMINI_MODEL.validThinkingLevels.includes(normalized)) return normalized;
  return light ? GEMINI_MODEL.digestThinking : GEMINI_MODEL.defaultThinking;
}
