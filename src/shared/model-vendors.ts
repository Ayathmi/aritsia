import type { ApiEndpointConfig, AppSettings } from './types'

/** Local artwork is shared by the desktop renderer and Android WebView. */
export const VENDOR_BRANDS = {
  chatgpt: ['OpenAI', 'openai'],
  anthropic: ['Anthropic', 'claude-color'],
  gemini: ['Google Gemini', 'gemini-color'],
  gemma: ['Google Gemma', 'gemma-color'],
  google: ['Google', 'google-color'],
  deepseek: ['DeepSeek', 'deepseek-color'],
  glm: ['Zhipu AI', 'zhipu-color'],
  kimi: ['Kimi', 'kimi-color'],
  minimax: ['MiniMax', 'minimax-color'],
  qwen: ['Qwen', 'qwen-color'],
  step: ['StepFun', 'stepfun-color'],
  doubao: ['Doubao', 'doubao-color'],
  bailian: ['Alibaba Cloud Model Studio', 'bailian-color'],
  grok: ['xAI', 'grok'],
  mistral: ['Mistral AI', 'mistral-color'],
  meta: ['Meta', 'meta-color'],
  microsoft: ['Microsoft', 'microsoft-color'],
  cohere: ['Cohere', 'cohere-color'],
  perplexity: ['Perplexity', 'perplexity-color'],
  ai21: ['AI21', 'ai21'],
  ai2: ['Allen Institute for AI', 'ai2-color'],
  nvidia: ['NVIDIA', 'nvidia-color'],
  ibm: ['IBM', 'ibm'],
  amazon: ['Amazon', 'aws-color'],
  nousresearch: ['Nous Research', 'nousresearch'],
  liquid: ['Liquid AI', 'liquid'],
  arcee: ['Arcee AI', 'arcee-color'],
  aion: ['Aion Labs', 'aionlabs-color'],
  reflection: ['Reflection AI', 'reflection-color'],
  perceptron: ['Perceptron', 'perceptron'],
  sakana: ['Sakana AI', 'sakana-color'],
  relace: ['Relace', 'relace'],
  morph: ['Morph', 'morph-color'],
  reka: ['Reka', 'reka'],
  dolphin: ['Dolphin', 'dolphin'],
  typesafe: ['TypeSafe', 'typesafeai'],
  upstage: ['Upstage', 'upstage-color'],
  tii: ['TII', 'tii'],
  hunyuan: ['Tencent Hunyuan', 'hunyuan-color'],
  ernie: ['Baidu ERNIE', 'wenxin-color'],
  mimo: ['Xiaomi MiMo', 'xiaomimimo'],
  longcat: ['Meituan LongCat', 'longcat-color'],
  ling: ['Ant Ling', 'ling-color'],
  spark: ['iFlytek Spark', 'spark-color'],
  baichuan: ['Baichuan', 'baichuan-color'],
  internlm: ['InternLM', 'internlm-color'],
  yi: ['01.AI', 'yi-color'],
  rwkv: ['RWKV', 'rwkv-color'],
  jina: ['Jina AI', 'jina'],
  voyage: ['Voyage AI', 'voyage-color'],
  flux: ['Black Forest Labs', 'flux'],
  stability: ['Stability AI', 'stability-color'],
  ideogram: ['Ideogram', 'ideogram'],
  krea: ['Krea', 'krea'],
  recraft: ['Recraft', 'recraft'],
  midjourney: ['Midjourney', 'midjourney'],
  firefly: ['Adobe Firefly', 'adobefirefly-color'],
  kolors: ['Kolors', 'kolors-color'],
  kling: ['Kling', 'kling-color'],
  luma: ['Luma AI', 'luma-color'],
  runway: ['Runway', 'runway'],
  bria: ['Bria', 'briaai-color'],
  openrouter: ['OpenRouter', 'openrouter'],
  siliconflow: ['SiliconFlow', 'siliconcloud-color'],
  groq: ['Groq', 'groq'],
  together: ['Together AI', 'together-color'],
  fireworks: ['Fireworks AI', 'fireworks-color'],
  deepinfra: ['DeepInfra', 'deepinfra-color'],
  huggingface: ['Hugging Face', 'huggingface-color'],
  replicate: ['Replicate', 'replicate'],
  cloudflare: ['Cloudflare', 'cloudflare-color'],
  vercel: ['Vercel AI Gateway', 'vercel'],
  github: ['GitHub Models', 'github'],
  novita: ['Novita AI', 'novita-color'],
  cerebras: ['Cerebras', 'cerebras-color'],
  azure: ['Microsoft Azure', 'azure-color'],
  vertexai: ['Google Vertex AI', 'vertexai-color'],
  bedrock: ['Amazon Bedrock', 'bedrock-color'],
  volcengine: ['Volcengine', 'volcengine-color'],
  modelscope: ['ModelScope', 'modelscope-color'],
  aihubmix: ['AiHubMix', 'aihubmix-color'],
  ai302: ['302.AI', 'ai302-color'],
  aimlapi: ['AI/ML API', 'aimlapi'],
  cometapi: ['CometAPI', 'cometapi-color'],
  zenmux: ['ZenMux', 'zenmux'],
  ppio: ['PPIO', 'ppio-color'],
  gitee: ['Gitee AI', 'giteeai'],
  chutes: ['Chutes', 'chutes'],
  nebius: ['Nebius', 'nebius'],
  fal: ['fal', 'fal-color'],
  poe: ['Poe', 'poe-color'],
  sambanova: ['SambaNova', 'sambanova-color'],
  wavespeed: ['WaveSpeedAI', 'wavespeed'],
  opencode: ['OpenCode Zen', 'opencode']
} as const

type Brand = keyof typeof VENDOR_BRANDS
export type ModelVendor = Brand | 'unknown'

// Match whole family prefixes. For example "swan" and "stepwise" are not Wan or Step.
const families: [Brand, RegExp][] = [
  ['deepseek', /^deepseek/],
  ['glm', /^(?:chatglm|glm|zhipu|z-ai|z\.ai|cogview|cogvideo|codegeex)/],
  ['kimi', /^(?:kimi|moonshot)/],
  ['minimax', /^(?:minimax|abab|hailuo)/],
  ['qwen', /^(?:qwen|qwq|qvq|qwenmt|tongyi)/],
  ['chatgpt', /^(?:openai|chatgpt|gpt|o[134]|codex|dall-?e|sora)(?=$|[-.\d])/],
  ['anthropic', /^(?:anthropic|claude)(?=$|[-.\d])/],
  ['gemini', /^(?:gemini|nano-?banana|imagen|veo)(?=$|[-.\d])/],
  ['gemma', /^(?:code|shield|pali|med|recurrent)?gemma/],
  ['step', /^step(?:fun)?(?=$|[-.\d])/],
  ['doubao', /^(?:doubao|bytedance|seedream|seedance|seededit|seed-|jimeng)/],
  ['bailian', /^(?:wanx?|happyhorse|bailian)(?=$|[-.\d])/],
  ['grok', /^(?:grok|x-?ai)(?=$|[-.\d])/],
  ['mistral', /^(?:mistral|mixtral|magistral|ministral|codestral|devstral|pixtral|voxtral|open-mistral|open-mixtral)/],
  ['meta', /^(?:meta(?:$|-)|llama|codellama|l[234]-)/],
  ['microsoft', /^(?:microsoft|phi|mai)(?=$|[-.\d])/],
  ['cohere', /^(?:cohere|command|aya)(?=$|[-.\d])/],
  ['perplexity', /^(?:perplexity|sonar|pplx)/],
  ['ai21', /^(?:ai21|jamba|j2-)/],
  ['ai2', /^(?:allenai|olmo|molmo)/],
  ['nvidia', /^(?:nvidia|nemotron)/],
  ['ibm', /^(?:ibm|granite)/],
  ['amazon', /^(?:amazon|titan|nova-)/],
  ['nousresearch', /^(?:nousresearch|nous-|hermes)/],
  ['liquid', /^(?:liquid|lfm)/],
  ['arcee', /^(?:arcee|trinity-)/],
  ['aion', /^aion-/],
  ['reflection', /^reflection/],
  ['perceptron', /^perceptron/],
  ['sakana', /^sakana/],
  ['relace', /^relace/],
  ['morph', /^morph/],
  ['reka', /^reka/],
  ['dolphin', /^(?:cognitivecomputations|dolphin)/],
  ['typesafe', /^typesafe/],
  ['fireworks', /^fireworks/],
  ['google', /^google$/],
  ['upstage', /^(?:upstage|solar-)/],
  ['tii', /^(?:tiiuae|falcon-)/],
  ['hunyuan', /^(?:tencent|hunyuan|hy3-|hy-)/],
  ['ernie', /^(?:baidu|ernie|wenxin)/],
  ['mimo', /^(?:xiaomi|mimo-)/],
  ['longcat', /^(?:meituan|longcat)/],
  ['ling', /^(?:inclusionai|ling-|ring-)/],
  ['spark', /^(?:iflytek|spark)/],
  ['baichuan', /^baichuan/],
  ['internlm', /^intern(?:lm|vl)/],
  ['yi', /^(?:01-ai|zero-one-ai|yi-)/],
  ['rwkv', /^rwkv/],
  ['jina', /^jina/],
  ['voyage', /^voyage/],
  ['flux', /^(?:flux|black-forest-labs|bfl-)/],
  ['stability', /^(?:stability|stable-diffusion|stable-image|sdxl|sd[23][-.])/],
  ['ideogram', /^ideogram/],
  ['krea', /^krea/],
  ['recraft', /^recraft/],
  ['midjourney', /^(?:midjourney|mj-)/],
  ['firefly', /^(?:adobe|firefly)/],
  ['kolors', /^kolors/],
  ['kling', /^kling/],
  ['luma', /^(?:luma|dream-machine)/],
  ['runway', /^runway/],
  ['bria', /^bria/]
]

export function detectModelVendor(modelId: string): ModelVendor {
  // OpenRouter/Hugging Face namespaces, Bedrock region prefixes, Ollama/routing tags.
  const parts = modelId.trim().toLowerCase().replace(/[ _]+/g, '-').split('/')
  const name = parts.pop()!.split(':')[0].replace(/^(?:us|eu|apac|global)\./, '')
  const match = (id: string) => families.find(([, pattern]) => pattern.test(id))?.[0]
  const owner = parts.pop()?.replace(/^~/, '')
  return match(name) ?? (owner ? match(owner) : undefined) ?? 'unknown'
}

// Only the configured API host establishes a relay. Never infer it from a display
// name, the URL path, the credentials, or a model namespace.
const relayDomains = {
  'openrouter.ai': 'openrouter',
  'siliconflow.cn': 'siliconflow',
  'siliconflow.com': 'siliconflow',
  'groq.com': 'groq',
  'together.ai': 'together',
  'together.xyz': 'together',
  'fireworks.ai': 'fireworks',
  'deepinfra.com': 'deepinfra',
  'router.huggingface.co': 'huggingface',
  'api-inference.huggingface.co': 'huggingface',
  'replicate.com': 'replicate',
  'gateway.ai.cloudflare.com': 'cloudflare',
  'ai-gateway.vercel.sh': 'vercel',
  'models.github.ai': 'github',
  'models.inference.ai.azure.com': 'github',
  'novita.ai': 'novita',
  'cerebras.ai': 'cerebras',
  'openai.azure.com': 'azure',
  'services.ai.azure.com': 'azure',
  'models.ai.azure.com': 'azure',
  'aiplatform.googleapis.com': 'vertexai',
  'integrate.api.nvidia.com': 'nvidia',
  'dashscope.aliyuncs.com': 'bailian',
  'dashscope-intl.aliyuncs.com': 'bailian',
  'dashscope-us.aliyuncs.com': 'bailian',
  'ark.cn-beijing.volces.com': 'volcengine',
  'modelscope.cn': 'modelscope',
  'aihubmix.com': 'aihubmix',
  '302.ai': 'ai302',
  'aimlapi.com': 'aimlapi',
  'cometapi.com': 'cometapi',
  'zenmux.ai': 'zenmux',
  'ppinfra.com': 'ppio',
  'ppio.com': 'ppio',
  'ai.gitee.com': 'gitee',
  'chutes.ai': 'chutes',
  'tokenfactory.nebius.com': 'nebius',
  'studio.nebius.ai': 'nebius',
  'fal.ai': 'fal',
  'fal.run': 'fal',
  'api.poe.com': 'poe',
  'sambanova.ai': 'sambanova',
  'wavespeed.ai': 'wavespeed',
  'opencode.ai': 'opencode'
} as const satisfies Record<string, Brand>

export type RelayVendor = (typeof relayDomains)[keyof typeof relayDomains] | 'bedrock'
const hosts = new Map<string, RelayVendor>(Object.entries(relayDomains))

export function detectRelayVendor(baseUrl: string): RelayVendor | undefined {
  let url: URL
  try { url = new URL(baseUrl) } catch { return }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return
  let host = url.hostname.replace(/\.$/, '')
  if (/^bedrock-(?:runtime|mantle)\.[a-z\d-]+\.amazonaws\.com(?:\.cn)?$/.test(host)) return 'bedrock'
  if (/^[a-z\d-]+-aiplatform\.googleapis\.com$/.test(host)) return 'vertexai'
  while (host.includes('.')) {
    const vendor = hosts.get(host)
    if (vendor) return vendor
    host = host.slice(host.indexOf('.') + 1)
  }
}

export function providerRelay(config?: Pick<ApiEndpointConfig, 'useCustomBaseUrl' | 'customBaseUrl'> | null) {
  return config?.useCustomBaseUrl && config.customBaseUrl ? detectRelayVendor(config.customBaseUrl) : undefined
}

/** Keep only a brand identifier in conversation history, never a gateway URL or key. */
export function requestRelay(settings: AppSettings, kind: 'text' | 'image', providerId?: string) {
  const text = kind === 'text'
  const id = providerId || (text ? settings.defaultTextProviderId : settings.defaultImageProviderId)
  const provider = settings.providers?.find((p) =>
    id ? p.id === id : (text ? p.enableTextModels : p.enableImageModels) !== false)
  return providerRelay(provider ?? (text || settings.useSameApiKey ? settings.textApi : settings.imageApi))
}
