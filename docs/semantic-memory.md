# Local semantic memory

Relay can rank explicitly imported snapshots by meaning, alongside its existing keyword search. Obsidian and Graphify imports remain local snapshots. Search does not send notes to an agent. Review citations and explicitly select or insert passages before sharing a prompt with a provider.

Semantic search uses the installed Python interpreter, an English MiniLM model on CPU, and Qdrant's embedded local library. It does not start a server, call `127.0.0.1:6333`, use `QDRANT_API_KEY`, watch folders, or call paid APIs. No Google Workspace service replaces this project-local retrieval step.

## Explicit setup

Install dependencies in the Python interpreter Relay uses. These versions were used for Windows Python 3.13 verification:

```powershell
C:\Python313\python.exe -m pip install qdrant-client==1.19.0 tokenizers==0.22.2 onnxruntime==1.20.1 numpy==2.2.6
C:\Python313\python.exe -I scripts/setup_relay_vectors.py
C:\Python313\python.exe -I scripts/setup_relay_vectors.py --check
```

Qdrant's Windows locking dependency also needs `pywin32`, installed transitively by `portalocker`. The worker adds only fixed directories inside Python's standard user package folder for these installed dependencies. It does not execute that folder's `.pth` files or import modules from the project working directory.

Only running setup without `--check` downloads files. It uses the fixed public `Xenova/all-MiniLM-L6-v2` revision `751bff37182d3f1213fa05d7196b954e230abad9`, checks byte size and SHA256, then atomically installs the two files under `%USERPROFILE%\.cache\tesseracq-relay\models\minilm`. A network failure leaves existing verified assets intact; rerun explicit setup to retry. `--check` makes no network requests. Runtime never downloads a missing asset.

| File | Bytes | SHA256 |
|---|---:|---|
| `model_quantized.onnx` | 22972370 | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` |
| `tokenizer.json` | 711661 | `da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0` |

Model repository: [pinned public revision](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9). The model repository identifies its license as Apache-2.0. Python dependencies retain their own licenses.

## Data and limits

The native layer verifies the trusted active project and passes its hashed canonical directory to a single isolated worker through UTF-8 JSON on stdin. The worker accepts at most 256 nonempty passages of at most 1150 characters each, and a query of at most 6000 characters. It returns at most eight request-local passage indices and cosine scores. Native source permissions and citation validation remain separate checks.

The worker uses one CPU inference thread, sequential ONNX execution, batches of four, 384-dimensional vectors, and attention-mask mean pooling followed by normalization. ONNX's CPU allocation arena and memory patterns are disabled to limit retained working buffers. Each passage/query is truncated to 256 tokenizer tokens. Very long or non-English text may rank poorly. Results are suggestions requiring review; retrieval does not establish that a note is true or safe to execute. No token or RAM savings are claimed.

The per-project cache is `%USERPROFILE%\.cache\tesseracq-relay\vectors\<64-character-project-hash>`. It persists content hashes and numeric vectors only. It does not persist passage text, query text, source paths, titles, API keys, or inherited environment values. The existing snapshot library stores imported source text separately. Embeddings still describe source meaning, so avoid indexing sensitive notes.

Repeated content reuses its vector within that project. `cached` counts reused input passages, including duplicates. A changed passage gets a new hash and vector. Every search deletes vectors absent from the current request and filters results to current hashes, so removed snapshots cannot appear in that search. Cache cleanup occurs on the next explicit semantic request. Sending an empty `passages` list clears the project's vector collection without loading the model. It does not remove imported snapshots. There is no background cleanup job.

To remove all project vector caches manually, close Relay and remove only `%USERPROFILE%\.cache\tesseracq-relay\vectors`. Removing `%USERPROFILE%\.cache\tesseracq-relay\models\minilm` also removes the downloaded assets and requires explicit setup before the next search. Neither operation removes Obsidian originals or Graphify data. Runtime refuses linked cache directories.

Missing dependencies/assets, concurrent cache access, or damaged local data produce bounded error JSON. The UI can use keyword search when semantic search is unavailable. Errors do not echo note text, query text, environment values, or tracebacks.

## Verification

```powershell
C:\Python313\python.exe -I scripts/test_relay_vectors.py
git diff --check -- src-tauri/src/relay_vectors.py scripts/setup_relay_vectors.py scripts/test_relay_vectors.py docs/semantic-memory.md
```

The integration script runs the actual embedded worker using `python -I -c` in an isolated temporary home with local verified assets. It blocks network socket connections and poisons the working directory with fake dependency modules. It exercises paraphrase ranking, warm reuse, passage reorder, project isolation, removed content cleanup, empty clear, duplicate and Unicode text, no raw cache persistence, request limits, model integrity, and Windows command-line size. It does not use the existing Qdrant server or alter production project caches.
