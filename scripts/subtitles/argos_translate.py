#!/usr/bin/env python3
"""Traduction locale des sous-titres : modèles Argos Translate (OPUS-MT, libres et gratuits) lancés
directement avec CTranslate2 et SentencePiece, sur le serveur, sans PyTorch ni service en ligne.

Modèles : dossiers décompressés des paquets .argosmodel (ex. translate-fr_en-1_9/ avec metadata.json,
sentencepiece.model et model/), dans ARGOS_PACKAGES_DIR.

Appelé par l'API (src/subtitles/local-translator.ts) :
  entrée standard : {"from": "fr", "to": "en", "texts": ["phrase 1", "phrase 2", ...]}
  sortie standard : {"texts": ["sentence 1", "sentence 2", ...]} (même nombre, même ordre)
Codes de sortie : 0 succès, 2 entrée illisible, 3 paire de langues non installée, 4 erreur de traduction.
Avec --check FROM TO : 0 si la paire est installée et se charge, 3 sinon.
"""
import json
import os
import sys

BATCH = 32


def find_package(src, dst):
    root = os.environ.get("ARGOS_PACKAGES_DIR", "")
    if not root or not os.path.isdir(root):
        return None
    for name in sorted(os.listdir(root)):
        path = os.path.join(root, name)
        try:
            with open(os.path.join(path, "metadata.json"), encoding="utf-8") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            continue
        if meta.get("from_code") == src and meta.get("to_code") == dst:
            if os.path.isdir(os.path.join(path, "model")) and os.path.isfile(
                os.path.join(path, "sentencepiece.model")
            ):
                return path
    return None


def load(src, dst):
    path = find_package(src, dst)
    if path is None:
        return None
    import ctranslate2
    import sentencepiece

    threads = int(os.environ.get("ARGOS_THREADS", "4"))
    translator = ctranslate2.Translator(
        os.path.join(path, "model"), device="cpu", inter_threads=1, intra_threads=threads
    )
    sp = sentencepiece.SentencePieceProcessor(
        model_file=os.path.join(path, "sentencepiece.model")
    )
    return translator, sp


def translate(model, texts):
    translator, sp = model
    out = [""] * len(texts)
    todo = [(i, t.strip()) for i, t in enumerate(texts) if t.strip()]
    for k in range(0, len(todo), BATCH):
        chunk = todo[k : k + BATCH]
        tokens = [sp.encode(t, out_type=str) for _, t in chunk]
        results = translator.translate_batch(
            tokens, beam_size=4, max_decoding_length=256, replace_unknowns=True
        )
        for (i, _), r in zip(chunk, results):
            out[i] = "".join(r.hypotheses[0]).replace("\u2581", " ").strip()
    return out


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "--check":
        try:
            return 0 if load(sys.argv[2], sys.argv[3]) else 3
        except Exception as error:  # noqa: BLE001
            print(f"chargement : {error}", file=sys.stderr)
            return 3
    try:
        data = json.load(sys.stdin)
        src, dst, texts = data["from"], data["to"], data["texts"]
        if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
            raise ValueError("texts")
    except Exception as error:  # noqa: BLE001
        print(f"entrée illisible : {error}", file=sys.stderr)
        return 2
    try:
        model = load(src, dst)
    except Exception as error:  # noqa: BLE001
        print(f"chargement : {error}", file=sys.stderr)
        return 3
    if model is None:
        print(f"paire {src}->{dst} non installée", file=sys.stderr)
        return 3
    try:
        out = translate(model, texts)
    except Exception as error:  # noqa: BLE001
        print(f"traduction : {error}", file=sys.stderr)
        return 4
    json.dump({"texts": out}, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
