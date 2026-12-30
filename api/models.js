// 單一引擎集中設定檔：全站僅使用 Google 官方 Gemini API 的 Gemini 4 Hydrogen（無多模型路由或自動降級）。
export const VERCEL_REGION = 'iad1';

export const GEMINI_MODEL = Object.freeze({
  id: 'gemini-4-hydrogen',
  label: 'Gemini 4 Hydrogen',
  provider: 'gemini',
  // @google/genai 3.6.1 預設使用 v1（GOOGLE_AI_API_DEFAULT_VERSION = 'v1'）
  endpointBase: 'https://generativelanguage.googleapis.com/v1/models',
  streamEndpoint: 'https://generativelanguage.googleapis.com/v1/models/gemini-4-hydrogen:streamGenerateContent',
  modalities: Object.freeze(['text', 'image', 'audio', 'video', 'pdf']),
  defaultThinking: 'XHIGH',
  lightThinking: 'MEDIUM',
  maxOutputTokens: 65536,
  lightMaxOutputTokens: 32768,
  validThinkingLevels: Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'XHIGH', 'OFF']),
  // 十種視覺筆記防撞牆節奏：循序分批（4 + 4 + 2 共 3 批），批間冷卻間隔 4 秒
  digestBatchSize: 4,
  digestGapMs: 4000,
  // 逾時保護（Vercel Fluid Compute Hobby 方案最高 300s；設 maxDuration=120s）
  maxDuration: 120,
  serverTimeoutMs: 90000,
  totalBudgetMs: 110000,
  fetchTimeoutMs: 125000
});

// 保留「不用中國 AI」原則守門（即使只用單一官方 Gemini 模型，仍做啟動檢查）
const CHINESE_MODEL_RE = /(^|[/:])(deepseek|qwen|qwq|alibaba|ali-|z-ai|zai|glm|thudm|zhipu|chatglm|moonshot|kimi|minimax|baidu|ernie|tencent|hunyuan|bytedance|seed|doubao|stepfun|step-?\d|inclusionai|ling-|ring-|xiaomi|mimo|meituan|longcat|kwaipilot|kwai|kling|01-ai|yi-|internlm|intern-|shanghai|baichuan|iflytek|spark-|xingchen|telechat|dots|rednote|xiaohongshu|particle-ai|sensetime|sensenova|skywork|kunlun|openbmb|minicpm|huawei|pangu|ant-|bailing|openrouter\/(free|auto)$)/i;

export function assertAllowedModel(modelId) {
  const id = String(modelId || '').trim();
  if (!id || CHINESE_MODEL_RE.test(id)) {
    throw new Error(`Disallowed or empty model ID: ${id}`);
  }
  return id;
}
