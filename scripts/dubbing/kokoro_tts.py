#!/usr/bin/env python3
"""Voix de synthèse du doublage automatique : modèle Kokoro v1.0 (Apache 2.0, gratuit) lancé avec
onnxruntime via kokoro-onnx, sur le serveur, sans service en ligne ni PyTorch.

Modèles dans KOKORO_MODELS_DIR : kokoro-v1.0.onnx et voices-v1.0.bin.
KOKORO_TMPDIR (facultatif) : dossier temporaire où l'on peut exécuter un fichier. La prononciation
(phonemizer) y copie la bibliothèque espeak-ng puis la charge : impossible dans un /tmp monté
« noexec » (cas du serveur).

Appelé par l'API (src/dubbing/ai-voice.ts) :
  entrée standard : {"lang": "fr-fr", "voices": [["ff_siwis", 0.5], ["am_michael", 0.5]],
                     "speed": 0.95, "out": "/tmp/dossier", "texts": ["phrase 1", "phrase 2", ...]}
  sortie : un fichier <out>/<n>.pcm par phrase (PCM 16 bits, mono, 24 000 Hz ; aucun pour une phrase vide)
           et sur la sortie standard {"items": [{"file": "/tmp/dossier/0.pcm", "seconds": 2.4}, ...]}
           (même nombre, même ordre ; file vaut null pour une phrase vide).
Codes de sortie : 0 succès, 2 entrée illisible, 3 modèle ou voix absents, 4 erreur de synthèse.
Avec --check : 0 si le modèle se charge, 3 sinon.
"""
import json
import os
import re
import sys
import tempfile

SAMPLE_RATE = 24000


def use_tmpdir():
    path = os.environ.get("KOKORO_TMPDIR", "")
    if path:
        os.makedirs(path, exist_ok=True)
        tempfile.tempdir = path


def load():
    root = os.environ.get("KOKORO_MODELS_DIR", "")
    model = os.path.join(root, "kokoro-v1.0.onnx")
    voices = os.path.join(root, "voices-v1.0.bin")
    if not (os.path.isfile(model) and os.path.isfile(voices)):
        return None
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    opts = rt.SessionOptions()
    threads = int(os.environ.get("KOKORO_THREADS", "4"))
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    session = rt.InferenceSession(model, sess_options=opts, providers=["CPUExecutionProvider"])
    return Kokoro.from_session(session, voices)


def style(kokoro, voices):
    """Voix simple ou mélange pondéré de voix (ex. 50 % ff_siwis + 50 % am_michael)."""
    total = sum(w for _, w in voices)
    mix = None
    for name, weight in voices:
        part = kokoro.get_voice_style(name) * (weight / total)
        mix = part if mix is None else mix + part
    return mix


def main():
    use_tmpdir()
    if "--check" in sys.argv:
        try:
            sys.exit(0 if load() is not None else 3)
        except Exception as error:  # noqa: BLE001
            print(f"kokoro: {error}", file=sys.stderr)
            sys.exit(3)
    try:
        request = json.load(sys.stdin)
        lang = str(request["lang"])
        voices = [(str(n), float(w)) for n, w in request["voices"]]
        speed = float(request.get("speed", 1.0))
        out = str(request["out"])
        texts = [str(t) for t in request["texts"]]
        if not voices or not os.path.isdir(out):
            raise ValueError("voix ou dossier manquant")
    except (ValueError, KeyError, TypeError) as error:
        print(f"entrée illisible : {error}", file=sys.stderr)
        sys.exit(2)
    try:
        kokoro = load()
        if kokoro is None:
            sys.exit(3)
        known = set(kokoro.get_voices())
        if any(name not in known for name, _ in voices):
            print("voix inconnue", file=sys.stderr)
            sys.exit(3)
        voice = style(kokoro, voices)
    except SystemExit:
        raise
    except Exception as error:  # noqa: BLE001
        print(f"kokoro: {error}", file=sys.stderr)
        sys.exit(3)

    import numpy as np

    items = []
    try:
        for i, text in enumerate(texts):
            text = text.strip()
            # Rien à prononcer : vide, ou ponctuation seule (« » », « … »)
            if not re.search(r"[^\W_]", text):
                items.append({"file": None, "seconds": 0})
                continue
            try:
                samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
            except Exception as error:  # noqa: BLE001
                # Ponctuation seule (« » ») : rien à prononcer, la phrase est passée
                message = str(error)
                if "no phonemes" in message or "Nothing to synthesize" in message or "at least one array" in message:
                    items.append({"file": None, "seconds": 0})
                    continue
                raise
            if rate != SAMPLE_RATE:
                raise RuntimeError(f"fréquence inattendue : {rate}")
            pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
            path = os.path.join(out, f"{i}.pcm")
            pcm.tofile(path)
            items.append({"file": path, "seconds": round(len(pcm) / SAMPLE_RATE, 3)})
    except Exception as error:  # noqa: BLE001
        print(f"synthèse : {error}", file=sys.stderr)
        sys.exit(4)
    json.dump({"items": items}, sys.stdout)


if __name__ == "__main__":
    main()
