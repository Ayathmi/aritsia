import { describe, expect, it } from 'vitest'
import { encodingForModel, loadTokenCounter } from '../src/core/tokenizer'
import { computeStepUsageMetrics, estimateRequestTokens, InvocationCounters } from '../src/core/token-usage'

describe('offline token counts', () => {
  it('reconciles cache hits using totals without double-counting cached prompts', () => {
    const usage = { completion_tokens: 21, total_tokens: 2021, prompt_tokens_details: { cached_tokens: 1800 } }
    for (const prompt_tokens of [2000, 200]) {
      expect(new InvocationCounters().read({ ...usage, prompt_tokens })).toMatchObject({ input: 2000, output: 21 })
    }
    expect(new InvocationCounters().read({
      prompt_tokens: 200, prompt_cache_hit_tokens: 1800, prompt_cache_miss_tokens: 200, completion_tokens: 21
    })).toMatchObject({ input: 2000, output: 21 })
  })

  it('combines cumulative counters within a response only and accepts genuinely smaller new requests', () => {
    const first = new InvocationCounters()
    first.read({ prompt_tokens: 1500, completion_tokens: 80 })
    expect(first.read({ prompt_tokens: 16, completion_tokens: 2 })).toMatchObject({ input: 1500, output: 80 })
    expect(first.read({ total_tokens: 0, prompt_tokens: 0, completion_tokens: 0 })).toMatchObject({ input: 1500, output: 80 })
    expect(new InvocationCounters().read({ total_tokens: 490, output_tokens: 10 })).toMatchObject({ input: 480, output: 10 })
  })

  it('keeps provider counts, including zero, separate from estimated usage in other rounds', () => {
    const estimate = { input: () => 120, visible: () => 200, reasoning: () => 80 }
    const first = computeStepUsageMetrics(undefined, {}, estimate, 1000)
    const final = computeStepUsageMetrics(first, { input: 50, output: 3, reasoning: 0 }, estimate, 1200)
    expect(final).toMatchObject({
      inputTokens: 170, outputTokens: 283, reasoningTokens: 80, contextTokens: 53,
      estimated: true, contextEstimated: false
    })
  })

  it('counts tool schemas and results without tokenizing the image payload', async () => {
    const count = await loadTokenCounter('gpt-4o')
    const cost = (image: string, toolOutput: string, tools?: unknown[]) => estimateRequestTokens({
      tools, messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: image } }] },
        { role: 'tool', content: toolOutput }
      ]
    }, 'gpt-4o', count)
    expect(cost('data:image/png;base64,' + 'A'.repeat(20000), '')).toBe(cost('https://example.test/x.png', ''))
    expect(cost('x', 'hello')).toBeGreaterThan(cost('x', ''))
    expect(cost('x', '', [{ name: 'generate_image' }])).toBeGreaterThan(cost('x', ''))
  })
  // Reference encodings from tiktoken, SentencePiece and HF Tokenizers, without BOS/EOS.
  const texts = [
    'Hello, world!', '你好，世界！今天是星期几？🎨', '2 + 2 = 4',
    'def paint(x):\n    return {"标题": x + 1234}', 'お誕生日おめでとう',
    'Aritsia should not merge telemetry and context.'
  ]
  it.each([
    ['openrouter/openai/gpt-5:free', [4, 11, 7, 15, 8, 10]],
    ['gpt-4-turbo', [4, 18, 7, 15, 9, 11]],
    ['z-ai/glm-5', [4, 9, 7, 15, 8, 11]],
    ['google/gemini-3.1-pro-preview', [4, 9, 7, 19, 4, 10]],
    ['qwen/qwen3-32b', [4, 10, 7, 17, 7, 11]],
    ['deepseek/deepseek-v4-flash', [4, 10, 7, 15, 7, 11]],
    ['google/gemini-2.5-pro', [4, 9, 7, 19, 4, 10]],
    ['anthropic/claude-2', [4, 17, 5, 14, 10, 11]]
  ] as const)('matches the reference samples for %s', async (model, expected) => {
    const count = await loadTokenCounter(model)
    expect(texts.map(count)).toEqual(expected)
    expect(count('')).toBe(0)
  })
  it('resolves family through a route, dated model or fine tune', () => {
    expect(encodingForModel('Pro/openai/gpt-4o-mini:free')).toBe('o200k')
    expect(encodingForModel('ft:gpt-4.1-2025-04-14:id')).toBe('o200k')
    expect(encodingForModel('gpt-4-0613')).toBe('cl100k')
    expect(encodingForModel('google/gemini-3-flash-preview')).toBe('gemma3')
  })
})
