"""Sprint 23 tests: English TTS speech normalizer."""
from backend.services.tts_normalizer import normalize_for_speech


def test_decimals_and_negatives():
    assert normalize_for_speech("6.7") == "six point seven"
    assert normalize_for_speech("score is -3.14 today") == "score is minus three point one four today"
    assert normalize_for_speech("ratio 0.85") == "ratio zero point eight five"


def test_hardware_and_llm_units():
    assert "eighty point four tokens per second" in normalize_for_speech("80.4 tok/s")
    assert "seventy seven point eight tokens per second" in normalize_for_speech("77.8 t/s")
    assert "seven point four seven gigabytes" in normalize_for_speech("7.47G VRAM")
    assert "eight gigabytes" in normalize_for_speech("8 GB")
    assert "zero megabytes" in normalize_for_speech("0 MiB")
    assert "five hundred twelve K" in normalize_for_speech("512K context")
    assert "sixty four degrees Celsius" in normalize_for_speech("64°C")
    assert "seventy four point two watts" in normalize_for_speech("74.2W")
    assert "ninety nine percent" in normalize_for_speech("99%")
    assert "one hundred forty two milliseconds" in normalize_for_speech("142ms")


def test_combined_gpu_sentence():
    out = normalize_for_speech("Your RTX 4060 is running at 6.7 GB VRAM and 80.4 tok/s.")
    assert "six point seven gigabytes vee ram" in out
    assert "eighty point four tokens per second" in out
    assert "dot" not in out.lower()


def test_acronyms_and_pause_segments():
    from backend.services.tts_normalizer import normalize_for_speech_segments

    norm = normalize_for_speech("MoE LLM on CUDA via CLI using GGUF Qwen4 VRAM")
    assert "M O E" in norm
    assert "kooda" in norm
    assert "C L I" in norm
    assert "G G U F" in norm
    assert "Quen four" in norm
    assert "vee ram" in norm

    segs = normalize_for_speech_segments("Your GPU has 6.7 GB of VRAM, running a fast MoE model - and honestly, it feels instant.")
    assert len(segs) == 1  # single continuous Kokoro pass for natural prosody
    assert segs[0][1] == 0
    assert "vee ram" in segs[0][0]
    assert "M O E" in segs[0][0]
    assert ";" not in segs[0][0]  # no forced semicolon hard-stop
    assert "model, and honestly, it feels instant." in segs[0][0]


def test_currency_versions_and_markdown():
    assert normalize_for_speech("$19.99") == "nineteen dollars and ninety nine cents"
    assert normalize_for_speech("$1.00") == "one dollar"
    assert normalize_for_speech("v1.12.0") == "version one point twelve point zero"
    assert normalize_for_speech("**Hello** [world](https://example.com) `ok`") == "Hello world ok"
    assert "https://" not in normalize_for_speech("Visit https://huggingface.co/models for info.")
    assert "code block" in normalize_for_speech("```python\nprint(1)\n```")


def test_persian_script_preserved():
    from backend.services.tts_normalizer import is_persian_text

    sample = "**سلام!** سیستم `وان آی` آماده است — چطور می‌توانم کمکتان کنم؟"
    assert is_persian_text(sample) is True
    assert is_persian_text("Your GPU has 6.7 GB VRAM.") is False
    out = normalize_for_speech(sample)
    assert "سلام!" in out
    assert "چطور می‌توانم کمکتان کنم؟" in out
    assert "**" not in out
    assert "`" not in out
