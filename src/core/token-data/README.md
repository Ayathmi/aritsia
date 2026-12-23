# Offline token counters

The desktop and Android clients use these dictionaries locally. No prompt or attachment is sent to a separate counting service. A reported token total from the current provider takes precedence over local estimates, including zero. Repeated usage frames within one stream do not add extra charges. Input and output counts are summed across tool rounds, whereas context occupancy refers to the last round or a local projection of the next request while editing a draft.

## Rebuilding the tables

Place these upstream files under `tmp/tokens/`, then run `python scripts/build-token-vocabs.py` with the Python packages `sentencepiece` and `protobuf`. The script validates the pinned source hashes. Building or running Aritsia does not require these packages or a network connection.

| Local source file | Upstream source | License text |
| --- | --- | --- |
| `o200k.tiktoken` | [OpenAI o200k_base](https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken) | OpenAI.txt |
| `cl100k.tiktoken` | [OpenAI cl100k_base](https://openaipublic.blob.core.windows.net/encodings/cl100k_base.tiktoken) | OpenAI.txt |
| `claude.json` | [Anthropic legacy tokenizer](https://github.com/anthropics/anthropic-tokenizer-typescript/blob/main/claude.json) | Anthropic.txt |
| `deepseek_v4_tokenizer/tokenizer.json` | [DeepSeek tokenizer ZIP](https://api-docs.deepseek.com/quick_start/token_usage/) | DeepSeek.txt |
| `qwen.json` | [Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B/blob/main/tokenizer.json) | Apache-2.0.txt |
| `GLM.json` | [GLM-5](https://huggingface.co/zai-org/GLM-5/blob/main/tokenizer.json) | GLM.txt |
| `gemma3.model` | [Google Gemma 3 SentencePiece](https://github.com/google/gemma_pytorch/blob/014acb7ac4563a5f77c76d7ff98f31b568c16508/tokenizer/gemma3_cleaned_262144_v2.spiece.model) | Apache-2.0.txt |
| `gemma4.json` | [Google Gemma 4 E4B IT](https://huggingface.co/google/gemma-4-E4B-it/blob/main/tokenizer.json) | Apache-2.0.txt |

Each gzip file contains a little-endian 16-bit license length, the UTF-8 license notice, and count-only BPE records. Each record stores its byte length and split position as two little-endian 16-bit integers followed by the raw token. Only active dictionaries are inflated. The original token IDs, model weights, decoder and special token mappings are unnecessary for ordinary text estimates.

## Accuracy boundaries

- See the [OpenAI encoding map](https://github.com/openai/tiktoken/blob/main/tiktoken/model.py) and [Google Gen AI SDK mapping](https://github.com/googleapis/python-genai/blob/main/google/genai/_local_tokenizer_loader.py) for model families. A namespace and routing tag such as `openrouter/openai/gpt-4o:free` do not select a different tokenizer.
- The [Anthropic library](https://github.com/anthropics/anthropic-tokenizer-typescript) approximates Claude 3 and later only roughly. The [Claude token counting endpoint](https://platform.claude.com/docs/en/build-with-claude/token-counting) requires authenticated requests and is not contacted. Models without a dedicated table use the multilingual o200k vocabulary.
- Local results are estimates. Tokenizer revisions, routing aliases, handling of rare Unicode and special tokens, long runs split at 8,192 UTF-16 units, server chat templates, reasoning, tool schemas, image sizing and provider-side caching can change usage. The client marks estimated totals with ≈. Local counts cannot establish billing.
- For image inputs the local estimate uses the provider's published [OpenAI](https://developers.openai.com/api/docs/guides/images-vision), [Gemini](https://ai.google.dev/gemini-api/docs/tokens) and [Claude](https://platform.claude.com/docs/en/build-with-claude/vision) sizing conventions where available. Raw base64, identifiers and signatures are excluded from prose token counts.
