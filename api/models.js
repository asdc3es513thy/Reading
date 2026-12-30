// 集中模型設定檔：Vercel 網頁版僅使用 OpenRouter 的 NVIDIA 免費模型（嚴格維持「不用中國 AI」與禁付費模型原則）。
export const VERCEL_REGION = 'iad1';

export const OPENROUTER_CONFIG = Object.freeze({
  provider: 'openrouter',
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  // Vercel Fluid Compute Hobby 方案最高 300s；放寬至 180s 避開 Nemotron P95（~117s）90 秒逾時
  maxDuration: 180,
  serverTimeoutMs: 160000,
  totalBudgetMs: 170000,
  fetchTimeoutMs: 185000,
  // 十種視覺筆記防撞牆節奏：循序分批（4 + 4 + 2 共 3 批），批間冷卻間隔 4 秒
  digestBatchSize: 4,
  digestGapMs: 4000
});

export const MODELS = Object.freeze({
  primary: Object.freeze({
    key: 'primary',
    id: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'NVIDIA: Nemotron 3.5 Super VL (free)',
    shortLabel: 'Nemotron 3.5 Super VL (free)',
    provider: 'openrouter',
    modalities: Object.freeze(['text', 'image', 'video']),
    supportsImages: true,
    // 預設開啟推理；上限 20480 搭配 reasoning.max_tokens 4096，保留足夠正文空間
    maxTokens: 20480,
    defaultReasoningTokens: 4096
  }),
  fastText: Object.freeze({
    key: 'fastText',
    id: 'nvidia/nemotron-3.5-lightning:free',
    label: 'NVIDIA: Nemotron 3.5 Lightning (free)',
    shortLabel: 'Nemotron 3.5 Lightning (free)',
    provider: 'openrouter',
    modalities: Object.freeze(['text']),
    supportsImages: false,
    // 免費版不保證支援 response_format / structured_outputs，全程以純文字＋容錯解析處理
    maxTokens: 16384,
    defaultReasoningTokens: 2048,
    digestReasoningEnabled: false
  })
});

export const ALLOWED_MODEL_IDS = Object.freeze([MODELS.primary.id, MODELS.fastText.id]);

// 黑名單：封鎖中國 AI 與中國權重衍生模型（含 Z.ai/GLM、DeepSeek、Qwen、Kimi、MiniMax、Particle-1 等）
const CHINESE_MODEL_RE = /(^|[/:])(deepseek|qwen|qwq|alibaba|ali-|z-ai|zai|glm|thudm|zhipu|chatglm|moonshot|kimi|minimax|baidu|ernie|tencent|hunyuan|bytedance|seed|doubao|stepfun|step-?\d|inclusionai|ling-|ring-|xiaomi|mimo|meituan|longcat|kwaipilot|kwai|kling|01-ai|yi-|internlm|intern-|shanghai|baichuan|iflytek|spark-|xingchen|telechat|dots|rednote|xiaohongshu|particle-ai|particle-|sensetime|sensenova|skywork|kunlun|openbmb|minicpm|huawei|pangu|ant-|bailing|openrouter\/(free|auto)$)/i;

// 明確排除：nemotron-3-ultra-550b（可用率過低）、Gemini / Gemma、Mistral
const EXCLUDED_MODEL_RE = /(^|[/:])(nemotron-3-ultra-550b|gemini|gemma|mistral)/i;

export function isChineseModel(modelId) {
  return CHINESE_MODEL_RE.test(String(modelId || '').trim());
}

export function assertAllowedModel(modelId) {
  const id = String(modelId || '').trim();
  if (!id) throw new Error('Empty model ID');
  if (isChineseModel(id)) throw new Error(`Chinese AI blocked: ${id}`);
  if (EXCLUDED_MODEL_RE.test(id)) throw new Error(`Excluded model blocked: ${id}`);
  if (!id.endsWith(':free')) throw new Error(`Paid/non-free model blocked: ${id}`);
  if (!ALLOWED_MODEL_IDS.includes(id)) throw new Error(`Model not in allowlist: ${id}`);
  return id;
}

export function selectModel({light = false, requestedModel = '', hasImages = false} = {}) {
  const req = String(requestedModel || '').trim();
  if (req) {
    assertAllowedModel(req);
    const matched = req === MODELS.fastText.id ? MODELS.fastText : MODELS.primary;
    if (!matched.supportsImages && hasImages) {
      const err = new Error(`${matched.id} 僅支援純文字，不能處理圖片`);
      err.code = 'image_not_supported';
      throw err;
    }
    return matched;
  }
  if (light && !hasImages) return MODELS.fastText;
  return MODELS.primary;
}
