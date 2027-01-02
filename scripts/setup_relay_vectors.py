"""Explicit one-time download. Runtime semantic search never calls this script."""
import argparse
import hashlib
import importlib.util
from pathlib import Path
import site
import sys
import tempfile
import urllib.request

sys.path.append(site.getusersitepackages())
REVISION = "751bff37182d3f1213fa05d7196b954e230abad9"
BASE = "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/" + REVISION + "/"
ASSETS = (
    ("model_quantized.onnx", "onnx/model_quantized.onnx", 22972370,
     "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"),
    ("tokenizer.json", "tokenizer.json", 711661,
     "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"),
)


def verify(path, size, digest):
    return (path.is_file() and not path.is_symlink() and path.stat().st_size == size
            and hashlib.sha256(path.read_bytes()).hexdigest() == digest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify local assets only; no network.")
    args = parser.parse_args()
    missing = [name for name in ("numpy", "onnxruntime", "tokenizers", "qdrant_client")
               if importlib.util.find_spec(name) is None]
    if missing:
        print("Missing Python dependencies: " + ", ".join(missing) + ". See docs/semantic-memory.md.", file=sys.stderr)
        return 1
    root = Path.home() / ".cache" / "tesseracq-relay" / "models" / "minilm"
    current = Path.home()
    for component in root.relative_to(current).parts:
        current = current / component
        if current.is_symlink() or (hasattr(current, "is_junction") and current.is_junction()):
            print("Model directories must not be links.", file=sys.stderr)
            return 1
        if not args.check:
            current.mkdir(exist_ok=True)
    for name, remote, size, digest in ASSETS:
        target = root / name
        if verify(target, size, digest):
            print("Verified " + name + " (" + str(size) + " bytes, SHA256 " + digest + ")")
            continue
        if args.check:
            print("Missing or invalid " + name + "; run setup without --check.", file=sys.stderr)
            return 1
        temporary = None
        try:
            request = urllib.request.Request(BASE + remote + "?download=true", headers={"User-Agent": "TesseracqRelay-Setup/1"})
            with urllib.request.urlopen(request, timeout=60) as response, tempfile.NamedTemporaryFile(
                    dir=root, prefix=".download-", delete=False) as output:
                temporary = Path(output.name)
                actual_hash = hashlib.sha256()
                total = 0
                while chunk := response.read(1024 * 1024):
                    total += len(chunk)
                    if total > size:
                        raise ValueError("Asset is too large")
                    actual_hash.update(chunk)
                    output.write(chunk)
            if total != size or actual_hash.hexdigest() != digest:
                raise ValueError("Asset integrity mismatch")
            temporary.replace(target)
            print("Installed " + name + " (" + str(size) + " bytes, SHA256 " + digest + ")")
        except Exception:
            print("Could not install verified " + name + ". Retry explicit setup; no runtime download occurs.", file=sys.stderr)
            return 1
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    print("Ready: offline CPU embeddings and embedded Qdrant. No server or account required.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except OSError:
        print("Local semantic setup could not access its cache directory.", file=sys.stderr)
        sys.exit(1)
