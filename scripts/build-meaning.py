"""Genera src/main/memory/meaning.txt: la tabla con la que Lemo busca recuerdos por significado sin usar la red.

Un modelo de lenguaje local dice cómo entiende cada palabra (el promedio de lo que «piensa» al leer «Sinónimos de
perro: perro»). De esos 2.560 números se quitan los que comparten todas las palabras, se dejan los 128 que más
distinguen y se comprimen a 64 bytes por palabra. Ver src/main/memory/meaning.ts para cómo se usa.

La tabla actual se hizo con Gemma 4 E4B (licencia Apache 2.0). Uso, con numpy y un llama-server de llama.cpp:
  llama-server -m gemma-4-E4B-it-Q4_K_M.gguf --embedding --pooling mean --port 18099 -ngl 99 -c 16384 -b 4096 -ub 4096 -np 64
  python scripts/build-meaning.py
Las palabras están en scripts/meaning-words.txt: una por línea, de más a menos frecuente y con acentos. Tarda unos
30 ms por palabra; lo calculado se guarda en la carpeta temporal y no se repite si la lista no cambia.
"""
import base64
import concurrent.futures
import hashlib
import json
import os
import re
import tempfile
import time
import unicodedata
import urllib.request

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORDS = os.path.join(ROOT, "scripts", "meaning-words.txt")
OUT = os.path.join(ROOT, "src", "main", "memory", "meaning.txt")
URL = "http://127.0.0.1:18099/v1/embeddings"
PROMPT = "Sinónimos de {0}: {0}"
DIMS, PARTS = 128, 64
# Direcciones que comparten todas las palabras (idioma, longitud…): no dicen nada del significado.
COMMON = 8
# Cuánto se igualan las demás: 0 las deja como están, 1 les da a todas el mismo peso.
WHITEN = 0.6


def embed(words):
    def one(chunk):
        body = json.dumps({"input": [PROMPT.format(w) for w in chunk], "model": "x"}).encode()
        req = urllib.request.Request(URL, body, {"content-type": "application/json"})
        data = sorted(json.load(urllib.request.urlopen(req, timeout=180))["data"], key=lambda e: e["index"])
        return np.array([e["embedding"] for e in data], dtype=np.float32)

    chunks = [words[i : i + 256] for i in range(0, len(words), 256)]
    started, out = time.time(), []
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        for n, part in enumerate(pool.map(one, chunks)):
            out.append(part.astype(np.float16))
            if n % 10 == 0:
                print(f"{n * 256}/{len(words)} palabras, {time.time() - started:.0f} s", flush=True)
    return np.concatenate(out)


def fold(word):
    word = word.lower().replace("ñ", "\1")
    word = "".join(c for c in unicodedata.normalize("NFD", word) if unicodedata.category(c) != "Mn")
    return word.replace("\1", "ñ")


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-9)


def reduce(x):
    x = x.astype(np.float32)
    x -= x.mean(0)
    values, axes = np.linalg.eigh(x.T @ x)
    order = np.argsort(values)[::-1][COMMON : COMMON + DIMS]
    return unit((x @ axes[:, order]) / np.power(values[order], WHITEN / 2))


def compress(x, seed=0):
    """Cuantización por partes: cada 2 números se cambian por el par más parecido de 256."""
    rng, size = np.random.default_rng(seed), DIMS // PARTS
    # Repartir la importancia de los ejes entre las partes.
    x = x[:, np.argsort(np.tile(np.arange(PARTS), size), kind="stable")]
    book, codes = np.zeros((PARTS, 256, size), np.float32), np.zeros((len(x), PARTS), np.uint8)
    for p in range(PARTS):
        part = x[:, p * size : (p + 1) * size]
        centers = part[rng.choice(len(part), 256, replace=False)].copy()
        for _ in range(12):
            near = ((part**2).sum(1)[:, None] - 2 * part @ centers.T + (centers**2).sum(1)).argmin(1)
            total = np.stack([np.bincount(near, part[:, k], 256) for k in range(size)], 1)
            count = np.bincount(near, minlength=256)
            centers[count > 0] = total[count > 0] / count[count > 0, None]
        codes[:, p] = ((part**2).sum(1)[:, None] - 2 * part @ centers.T + (centers**2).sum(1)).argmin(1)
        book[p] = centers
    return np.clip(np.round(book / np.abs(book).max() * 127), -127, 127).astype(np.int8), codes


def main():
    words, seen = [], set()
    for line in open(WORDS, encoding="utf-8"):
        word = line.strip().lower()
        if re.fullmatch(r"[a-záéíóúüñ]{2,24}", word) and fold(word) not in seen:
            seen.add(fold(word))
            words.append(word)
    key = hashlib.sha256("\n".join([PROMPT, *words]).encode()).hexdigest()[:16]
    cache = os.path.join(tempfile.gettempdir(), f"lemo-meaning-{key}.npy")
    if os.path.exists(cache):
        vectors = np.load(cache)
    else:
        vectors = embed(words)
        np.save(cache, vectors)
    book, codes = compress(reduce(vectors))
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"{PARTS} {DIMS // PARTS}\n{' '.join(map(fold, words))}\n")
        f.write(base64.b64encode(book.tobytes()).decode() + "\n" + base64.b64encode(codes.tobytes()).decode() + "\n")
    print(f"{len(words)} palabras, {os.path.getsize(OUT) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
