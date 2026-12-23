"""Rebuild offline counting tables from upstream tokenizer files.

Only required when updating the tables. Run with Python 3.11+ and sentencepiece,
protobuf installed. See src/core/token-data/README.md for sources and filenames.
"""
from base64 import b64decode
from gzip import compress
from hashlib import sha256
import json
from pathlib import Path
import struct

from sentencepiece import sentencepiece_model_pb2 as sp

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "src/core/token-data"


def source(name, digest):
    data = (ROOT / "tmp/tokens" / name).read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected tokenizer data: {name}")
    return data


def save(name, license_name, entries):
    # A record holds the length, the required split position (0 = any)
    # and raw bytes. Order is merge priority. No token IDs or decoder needed.
    notice = (DATA / (license_name + ".txt")).read_text(encoding="utf-8").encode()
    output = bytearray(struct.pack("<H", len(notice)) + notice)
    for piece, split in entries:
        output += struct.pack("<HH", len(piece), split) + piece
    path = DATA / (name + ".gz")
    path.write_bytes(compress(output, compresslevel=9, mtime=0))
    print(path.name, path.stat().st_size)


for name, digest in [
    ("cl100k", "223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7"),
    ("o200k", "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d"),
]:
    vocab = source(name + ".tiktoken", digest)
    save(name, "OpenAI", ((b64decode(s.split()[0]), 0) for s in vocab.splitlines()))

claude = json.loads(source("claude.json", "58dad83d85e9cd57be209172449ebfbc395df2b455c11fe8b7e5b661e6f462ad"))
save("claude", "Anthropic", ((b64decode(s), 0) for s in claude["bpe_ranks"].split()[2:]))

# ByteLevel BPE represents nonprintable bytes using extra Unicode characters.
visible = [*range(33, 127), *range(161, 173), *range(174, 256)]
byte_for = {chr(b): b for b in visible}
for i, b in enumerate(b for b in range(256) if b not in visible):
    byte_for[chr(256 + i)] = b


def byte_merges(vocab):
    for pair in vocab["model"]["merges"]:
        left, right = pair.split(" ") if isinstance(pair, str) else pair
        yield bytes(byte_for[c] for c in left + right), len(left)


qwen = json.loads(source("qwen.json", "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"))
save("qwen", "Apache-2.0", byte_merges(qwen))
deepseek = json.loads(source("deepseek_v4_tokenizer/tokenizer.json", "89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614"))
save("deepseek", "DeepSeek", byte_merges(deepseek))

gemma3 = sp.ModelProto.FromString(source("gemma3.model", "1299c11d7cf632ef3b4e11937501358ada021bbdf7c47638d13c0ee982f2e79c"))
ordinary = sorted((x for x in gemma3.pieces if x.type == 1), key=lambda x: -x.score)
save("gemma3", "Apache-2.0", ((x.piece.encode(), 0) for x in ordinary))

# GLM and Gemma 4 enumerate multiple valid splits of a piece, in priority
# order. Store the first occurrence for the count-only vocabulary.
glm = json.loads(source("GLM.json", "19e773648cb4e65de8660ea6365e10acca112d42a854923df93db4a6f333a82d"))
save("glm", "GLM", ((x, 0) for x in dict.fromkeys(k for k, _ in byte_merges(glm))))
gemma4 = json.loads(source("gemma4.json", "91d9cf86906f78e197021fda88214d448e5c120665d0243a8e776e046986c6bc"))["model"]
pieces = dict.fromkeys(left + right for left, right in gemma4["merges"])
pieces.update(dict.fromkeys(k for k in gemma4["vocab"] if len(k) == 1))
save("gemma4", "Apache-2.0", ((x.encode(), 0) for x in pieces))
