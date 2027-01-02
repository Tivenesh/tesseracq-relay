"""Embedded offline worker. Run with Python -I -c; one UTF-8 JSON request on stdin."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import site
import sys
import uuid

# Explicit installed package paths, without .pth execution or project imports.
installed_site = Path(site.getusersitepackages())
sys.path.append(str(installed_site))
_dll_directories = []
if os.name == "nt":
    for suffix in ("win32", "win32/lib", "pywin32_system32"):
        installed_path = installed_site / suffix
        if installed_path.is_dir():
            sys.path.append(str(installed_path))
    dll_path = installed_site / "pywin32_system32"
    if dll_path.is_dir():
        _dll_directories.append(os.add_dll_directory(str(dll_path)))
for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[name] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

MODEL_SHA = "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"
TOKENIZER_SHA = "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"
COLLECTION = "minilm_751bff3_v1"
MAX_INPUT = 2 * 1024 * 1024
BATCH_SIZE = 4


class MemoryError(Exception):
    pass


def safe_directory(path):
    """Never follow a replaced cache directory outside this user's cache."""
    home = Path.home()
    for part in path.relative_to(home).parts:
        home = home / part
        if home.is_symlink() or (hasattr(home, "is_junction") and home.is_junction()):
            raise MemoryError("Semantic cache directories must not be links.")
        home.mkdir(exist_ok=True)
    return path


def validate(data):
    if not isinstance(data, dict) or set(data) != {"project", "query", "passages"}:
        raise MemoryError("Invalid semantic request fields.")
    project, query, passages = data["project"], data["query"], data["passages"]
    if not isinstance(project, str) or not re.fullmatch(r"[0-9a-f]{64}", project):
        raise MemoryError("Invalid semantic project identifier.")
    if not isinstance(query, str) or len(query) > 6000:
        raise MemoryError("Semantic query must contain at most 6000 characters.")
    if not isinstance(passages, list) or len(passages) > 256:
        raise MemoryError("Semantic search accepts at most 256 passages.")
    if any(not isinstance(p, str) or not p.strip() or len(p) > 1150 for p in passages):
        raise MemoryError("Each semantic passage must contain 1 to 1150 characters.")
    if passages and not query.strip():
        raise MemoryError("Enter a semantic search query.")
    try:
        query.encode("utf-8")
        for passage in passages:
            passage.encode("utf-8")
    except UnicodeEncodeError:
        raise MemoryError("Semantic search requires valid Unicode text.") from None
    return project, query, passages


def embedder(root):
    model = root / "models" / "minilm"
    for name, size, expected in (("model_quantized.onnx", 22972370, MODEL_SHA),
                                 ("tokenizer.json", 711661, TOKENIZER_SHA)):
        path = model / name
        if (not path.is_file() or path.is_symlink() or path.stat().st_size != size
                or hashlib.sha256(path.read_bytes()).hexdigest() != expected):
            raise MemoryError("Semantic model missing or invalid. Run scripts/setup_relay_vectors.py first.")
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(model / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.log_severity_level = 3
    session = ort.InferenceSession(str(model / "model_quantized.onnx"), sess_options=options,
                                  providers=["CPUExecutionProvider"])
    names = {item.name for item in session.get_inputs()}

    def embed(texts):
        result = []
        for start in range(0, len(texts), BATCH_SIZE):
            encoded = tokenizer.encode_batch(texts[start:start + BATCH_SIZE])
            ids = np.asarray([item.ids for item in encoded], dtype=np.int64)
            mask = np.asarray([item.attention_mask for item in encoded], dtype=np.int64)
            inputs = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in names:
                inputs["token_type_ids"] = np.asarray([item.type_ids for item in encoded], dtype=np.int64)
            states = session.run(None, inputs)[0]
            weights = mask[..., None].astype(np.float32)
            vectors = (states * weights).sum(axis=1) / weights.sum(axis=1).clip(min=1)
            vectors /= np.linalg.norm(vectors, axis=1, keepdims=True).clip(min=1e-12)
            if vectors.shape[1] != 384 or not np.isfinite(vectors).all():
                raise MemoryError("Semantic model returned invalid vectors.")
            result.extend(vectors.tolist())
        return result
    return embed


def search(project, query, passages):
    root = safe_directory(Path.home() / ".cache" / "tesseracq-relay")
    cache = safe_directory(root / "vectors" / project)
    from qdrant_client import QdrantClient, models

    # Supplying only path selects Qdrant's embedded implementation; no server or URL.
    client = QdrantClient(path=str(cache), cloud_inference=False, check_compatibility=False)
    try:
        exists = client.collection_exists(COLLECTION)
        if not passages:
            if exists:
                client.delete_collection(COLLECTION)
            return {"matches": [], "cached": 0}
        if not exists:
            client.create_collection(COLLECTION, vectors_config=models.VectorParams(size=384, distance=models.Distance.COSINE))
        digests = [hashlib.sha256(p.encode("utf-8")).hexdigest() for p in passages]
        ids = {digest: str(uuid.UUID(hex=digest[:32])) for digest in digests}
        points = client.retrieve(COLLECTION, ids=list(ids.values()), with_payload=True, with_vectors=False)
        cached = {p.payload["digest"] for p in points if p.payload and p.payload.get("digest") in ids
                  and str(p.id) == ids[p.payload["digest"]]}
        # Delete removed/changed passages. Query also filters current hashes defensively.
        active = models.Filter(must=[models.FieldCondition(key="digest", match=models.MatchAny(any=list(ids)))])
        stale = models.Filter(must_not=active.must)
        client.delete(COLLECTION, points_selector=models.FilterSelector(filter=stale), wait=True)
        embed = embedder(root)
        missing = list(dict.fromkeys(digest for digest in digests if digest not in cached))
        text_by_digest = dict(zip(digests, passages))
        for start in range(0, len(missing), BATCH_SIZE):
            batch = missing[start:start + BATCH_SIZE]
            vectors = embed([text_by_digest[digest] for digest in batch])
            client.upsert(COLLECTION, points=[models.PointStruct(id=ids[digest], vector=vector,
                          payload={"digest": digest}) for digest, vector in zip(batch, vectors)], wait=True)
        result = client.query_points(COLLECTION, query=embed([query])[0], query_filter=active,
                                     limit=8, with_payload=True, with_vectors=False)
        scores = {point.payload["digest"]: max(-1.0, min(1.0, float(point.score)))
                  for point in result.points if point.payload and math.isfinite(point.score)}
        matches = [{"index": index, "score": scores[digest]} for index, digest in enumerate(digests) if digest in scores]
        matches.sort(key=lambda match: (-match["score"], match["index"]))
        return {"matches": matches[:8], "cached": sum(digest in cached for digest in digests)}

    finally:
        client.close()


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise MemoryError("Semantic request is too large.")
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise MemoryError("Semantic request must be UTF-8 JSON.") from None
        result = search(*validate(data))
    except MemoryError as error:
        result = {"error": str(error)}
    except ImportError:
        result = {"error": "Semantic dependencies missing. See docs/semantic-memory.md for setup."}
    except Exception:
        # Never echo request text, inherited environment values, or filesystem paths.
        result = {"error": "Local semantic search failed. Check setup and close other users of this project cache."}
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=True, allow_nan=False) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
