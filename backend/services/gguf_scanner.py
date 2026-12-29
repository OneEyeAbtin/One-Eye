"""Pure-Python binary GGUF v2/v3 header & tensor-name scanner with multi-shard grouping."""
from __future__ import annotations

import json
import os
import re
import struct
import threading
import time
from pathlib import Path
from typing import Any

from backend.config import DRIVE_CRITICAL_FREE_GB, MODEL_SCAN_DIRS, VISION_EXTRA_DIRS
from backend.schemas import IncompatibleMmproj, MmprojCard, ModelCard, ModelsResponse

GGUF_MAGIC = b"GGUF"

# GGUF metadata value types
_TYPE_UINT8 = 0
_TYPE_INT8 = 1
_TYPE_UINT16 = 2
_TYPE_INT16 = 3
_TYPE_UINT32 = 4
_TYPE_INT32 = 5
_TYPE_FLOAT32 = 6
_TYPE_BOOL = 7
_TYPE_STRING = 8
_TYPE_ARRAY = 9
_TYPE_UINT64 = 10
_TYPE_INT64 = 11
_TYPE_FLOAT64 = 12

_FIXED_SIZES = {
    _TYPE_UINT8: 1,
    _TYPE_INT8: 1,
    _TYPE_UINT16: 2,
    _TYPE_INT16: 2,
    _TYPE_UINT32: 4,
    _TYPE_INT32: 4,
    _TYPE_FLOAT32: 4,
    _TYPE_BOOL: 1,
    _TYPE_UINT64: 8,
    _TYPE_INT64: 8,
    _TYPE_FLOAT64: 8,
}

# llama.cpp general.file_type mapping
_FILE_TYPE_MAP = {
    0: "F32",
    1: "F16",
    2: "Q4_0",
    3: "Q4_1",
    7: "Q8_0",
    8: "Q5_0",
    9: "Q5_1",
    10: "Q2_K",
    11: "Q3_K_S",
    12: "Q3_K_M",
    13: "Q3_K_L",
    14: "Q4_K_S",
    15: "Q4_K_M",
    16: "Q5_K_S",
    17: "Q5_K_M",
    18: "Q6_K",
    19: "IQ2_XXS",
    20: "IQ2_XS",
    21: "Q2_K_S",
    22: "IQ3_XS",
    23: "IQ3_XXS",
    24: "IQ1_S",
    25: "IQ4_NL",
    26: "IQ3_S",
    27: "IQ3_M",
    28: "IQ2_S",
    29: "IQ2_M",
    30: "IQ4_XS",
    31: "IQ1_M",
    32: "BF16",
}

_SHARD_RE = re.compile(r"^(.*?)-(\d{5})-of-(\d{5})\.gguf$", re.IGNORECASE)
_QUANT_FILENAME_RE = re.compile(
    r"(UD-)?(IQ[1-4]_[A-Z0-9]+|Q[2-8]_[A-Z0-9_]+|PTQ1_0|BF16|FP16|F16|F32|NVFP4)",
    re.IGNORECASE,
)

# Metadata keys we keep values for (others are skipped without allocating large arrays)
_WANTED_EXACT = {
    "general.architecture",
    "general.name",
    "general.file_type",
    "split.no",
    "split.count",
    "clip.vision.projection_dim",
    "clip.projector_type",
}
_WANTED_SUFFIXES = (
    ".embedding_length",
    ".context_length",
    ".block_count",
    ".expert_count",
    ".expert_used_count",
    ".nextn_predict_layers",
)


def _read_u32(f) -> int:
    b = f.read(4)
    if len(b) != 4:
        raise EOFError("Truncated u32")
    return struct.unpack("<I", b)[0]


def _read_u64(f) -> int:
    b = f.read(8)
    if len(b) != 8:
        raise EOFError("Truncated u64")
    return struct.unpack("<Q", b)[0]


def _read_string(f) -> str:
    n = _read_u64(f)
    if n > 16 * 1024 * 1024:
        raise ValueError(f"Unreasonable GGUF string length: {n}")
    return f.read(n).decode("utf-8", errors="replace")


def _skip_string(f) -> None:
    n = _read_u64(f)
    if n > 64 * 1024 * 1024:
        raise ValueError(f"Unreasonable GGUF string length: {n}")
    f.seek(n, os.SEEK_CUR)


def _read_value(f, vtype: int) -> Any:
    if vtype == _TYPE_STRING:
        return _read_string(f)
    if vtype == _TYPE_UINT8:
        return struct.unpack("<B", f.read(1))[0]
    if vtype == _TYPE_INT8:
        return struct.unpack("<b", f.read(1))[0]
    if vtype == _TYPE_UINT16:
        return struct.unpack("<H", f.read(2))[0]
    if vtype == _TYPE_INT16:
        return struct.unpack("<h", f.read(2))[0]
    if vtype == _TYPE_UINT32:
        return struct.unpack("<I", f.read(4))[0]
    if vtype == _TYPE_INT32:
        return struct.unpack("<i", f.read(4))[0]
    if vtype == _TYPE_FLOAT32:
        return struct.unpack("<f", f.read(4))[0]
    if vtype == _TYPE_BOOL:
        return bool(f.read(1)[0])
    if vtype == _TYPE_UINT64:
        return struct.unpack("<Q", f.read(8))[0]
    if vtype == _TYPE_INT64:
        return struct.unpack("<q", f.read(8))[0]
    if vtype == _TYPE_FLOAT64:
        return struct.unpack("<d", f.read(8))[0]
    if vtype == _TYPE_ARRAY:
        elem_type = _read_u32(f)
        count = _read_u64(f)
        _skip_array_body(f, elem_type, count)
        return None
    raise ValueError(f"Unknown GGUF value type: {vtype}")


def _skip_array_body(f, elem_type: int, count: int) -> None:
    if elem_type in _FIXED_SIZES:
        f.seek(_FIXED_SIZES[elem_type] * count, os.SEEK_CUR)
    elif elem_type == _TYPE_STRING:
        for _ in range(count):
            _skip_string(f)
    elif elem_type == _TYPE_ARRAY:
        for _ in range(count):
            sub_t = _read_u32(f)
            sub_n = _read_u64(f)
            _skip_array_body(f, sub_t, sub_n)
    else:
        raise ValueError(f"Unknown GGUF array elem type: {elem_type}")


def _skip_value(f, vtype: int) -> None:
    if vtype in _FIXED_SIZES:
        f.seek(_FIXED_SIZES[vtype], os.SEEK_CUR)
    elif vtype == _TYPE_STRING:
        _skip_string(f)
    elif vtype == _TYPE_ARRAY:
        elem_type = _read_u32(f)
        count = _read_u64(f)
        _skip_array_body(f, elem_type, count)
    else:
        raise ValueError(f"Unknown GGUF value type: {vtype}")


def parse_gguf_header(path: Path) -> dict[str, Any] | None:
    """Parse binary GGUF v2/v3 header & tensor names in <5 ms without loading weights."""
    try:
        with open(path, "rb") as f:
            if f.read(4) != GGUF_MAGIC:
                return None
            version = _read_u32(f)
            if version not in (2, 3):
                return None
            tensor_count = _read_u64(f)
            kv_count = _read_u64(f)

            meta: dict[str, Any] = {}
            for _ in range(min(kv_count, 4096)):
                key = _read_string(f)
                vtype = _read_u32(f)
                want = key in _WANTED_EXACT or any(key.endswith(sfx) for sfx in _WANTED_SUFFIXES)
                if want and vtype != _TYPE_ARRAY:
                    meta[key] = _read_value(f, vtype)
                else:
                    _skip_value(f, vtype)

            has_mtp = False
            has_ple = False
            # Scan tensor names only (cap at 20,000 tensors for safety)
            for _ in range(min(tensor_count, 20000)):
                name = _read_string(f)
                nl = name.lower()
                if not has_mtp and ("mtp" in nl or "nextn" in nl):
                    has_mtp = True
                if not has_ple and "per_layer_token_embd" in nl:
                    has_ple = True
                n_dims = _read_u32(f)
                f.seek(n_dims * 8 + 4 + 8, os.SEEK_CUR)

            arch = str(meta.get("general.architecture") or "unknown")
            file_type = meta.get("general.file_type")
            quant = _FILE_TYPE_MAP.get(int(file_type), "unknown") if isinstance(file_type, int) else "unknown"
            if quant == "unknown":
                qm = _QUANT_FILENAME_RE.search(path.name)
                if qm:
                    quant = qm.group(0).upper()
            elif "UD-" in path.name.upper() and not quant.startswith("UD-"):
                quant = f"UD-{quant}"

            def _arch_val(suffix: str) -> Any:
                return meta.get(f"{arch}.{suffix}")

            nextn = _arch_val("nextn_predict_layers")
            if isinstance(nextn, int) and nextn > 0:
                has_mtp = True

            return {
                "version": version,
                "arch": arch,
                "name": str(meta.get("general.name") or path.stem),
                "file_type": int(file_type) if isinstance(file_type, int) else None,
                "quant": quant,
                "split_no": int(meta["split.no"]) if isinstance(meta.get("split.no"), int) else None,
                "split_count": int(meta["split.count"]) if isinstance(meta.get("split.count"), int) else None,
                "embedding_length": _arch_val("embedding_length"),
                "context_length": _arch_val("context_length"),
                "block_count": _arch_val("block_count"),
                "expert_count": _arch_val("expert_count"),
                "expert_used_count": _arch_val("expert_used_count"),
                "nextn_predict_layers": nextn if isinstance(nextn, int) else None,
                "projection_dim": meta.get("clip.vision.projection_dim"),
                "projector_type": meta.get("clip.projector_type"),
                "has_mtp_tensors": has_mtp,
                "has_ple_table": has_ple,
            }
    except Exception:
        return None


def parse_strata_vision_header(path: Path) -> dict[str, Any] | None:
    """Parse STRATA\\x00\\x01 vision encoder container header & zstd manifest if available."""
    try:
        with open(path, "rb") as f:
            magic = f.read(8)
            if magic != b"STRATA\x00\x01":
                return None
            hdr_rest = f.read(0x20 + 6 * 64 - 8)
            if len(hdr_rest) < 6 * 64 + 0x18:
                return None
            sec: dict[int, tuple[int, int]] = {}
            for i in range(6):
                off = 0x18 + i * 64
                fo, bl, _sha, sid, _fl, _rs = struct.unpack_from("<QQ32sIIQ", hdr_rest, off)
                sec[sid] = (fo, bl)
            proj_dim: int | None = None
            arch_hint: str | None = "qwen4exp" if "qwen4" in path.name.lower() else None
            projector_type = "strata_vision"
            if 0 in sec:
                fo, bl = sec[0]
                if 0 < bl <= 16 * 1024 * 1024:
                    try:
                        import zstandard  # type: ignore[import-not-found]
                        f.seek(fo)
                        raw_z = f.read(bl)
                        man = json.loads(zstandard.ZstdDecompressor().decompressobj().decompress(raw_z))
                        if man.get("shard_role") != "vision_encoder":
                            return None
                        vc = man.get("vision_config") or {}
                        if isinstance(vc.get("out_hidden_size"), (int, float)):
                            proj_dim = int(vc["out_hidden_size"])
                        projector_type = f"strata_vision_{vc.get('depth', '?')}L"
                    except Exception:
                        if "qwen4" in path.name.lower() and "vision" in path.name.lower():
                            proj_dim = 2048
                        else:
                            return None
            return {
                "format": "strata",
                "arch_hint": arch_hint,
                "projection_dim": proj_dim,
                "projector_type": projector_type,
            }
    except Exception:
        return None


def _slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


class GgufScanner:
    """Scans D:\\models and E:\\ for GGUF models & mmproj sidecars with stat-based caching."""

    def __init__(self, scan_dirs: list[Path] | None = None) -> None:
        self._scan_dirs = scan_dirs or MODEL_SCAN_DIRS
        self._lock = threading.Lock()
        self._file_cache: dict[tuple[str, int, int], dict[str, Any] | None] = {}
        self._last_response: ModelsResponse | None = None

    def _collect_gguf_paths(self) -> list[Path]:
        found: list[Path] = []
        seen: set[str] = set()
        for root in self._scan_dirs:
            if not root.exists():
                continue
            try:
                # Top-level + 1 subdir deep (avoid recursing into ComfyUI / Skills-Vault)
                candidates: list[Path] = []
                for entry in os.scandir(root):
                    if entry.is_file() and entry.name.lower().endswith(".gguf"):
                        candidates.append(Path(entry.path))
                    elif entry.is_dir():
                        dn = entry.name.lower()
                        if dn in ("skills-vault", "$recycle.bin", "system volume information", "comfyui_windows_portable", "windows", "program files"):
                            continue
                        try:
                            for sub in os.scandir(entry.path):
                                if sub.is_file() and sub.name.lower().endswith(".gguf"):
                                    candidates.append(Path(sub.path))
                        except OSError:
                            pass
                for p in candidates:
                    key = os.path.normcase(os.path.abspath(str(p)))
                    if key not in seen:
                        seen.add(key)
                        found.append(p)
            except OSError:
                pass
        found.sort(key=lambda p: str(p).lower())
        return found

    def _collect_vision_extra_paths(self) -> list[Path]:
        found: list[Path] = []
        seen: set[str] = set()
        for root in VISION_EXTRA_DIRS:
            if not root.exists():
                continue
            try:
                for entry in os.scandir(root):
                    if not entry.is_file():
                        continue
                    nl = entry.name.lower()
                    is_vis = (
                        (nl.endswith(".gguf") and ("mmproj" in nl or "clip" in nl))
                        or (nl.endswith(".strata") and "vision" in nl)
                    )
                    if is_vis:
                        p = Path(entry.path)
                        key = os.path.normcase(os.path.abspath(str(p)))
                        if key not in seen:
                            seen.add(key)
                            found.append(p)
            except OSError:
                pass
        found.sort(key=lambda p: str(p).lower())
        return found

    def _read_cached(self, path: Path) -> tuple[int, dict[str, Any] | None]:
        st = path.stat()
        key = (os.path.normcase(str(path)), st.st_size, st.st_mtime_ns)
        if key not in self._file_cache:
            self._file_cache[key] = parse_gguf_header(path)
        return st.st_size, self._file_cache[key]

    def _drive_free_critical(self, drive: str) -> bool:
        try:
            import psutil
            du = psutil.disk_usage(drive + "\\")
            return (du.free / (1024.0 ** 3)) < DRIVE_CRITICAL_FREE_GB or du.percent >= 98.0
        except Exception:
            return False

    def scan(self, force: bool = False) -> ModelsResponse:
        with self._lock:
            if self._last_response is not None and not force:
                return self._last_response
            t0 = time.perf_counter()
            paths = self._collect_gguf_paths()

            mmprojs: list[MmprojCard] = []
            model_groups: dict[str, list[tuple[Path, int, dict[str, Any], int]]] = {}
            drive_crit_cache: dict[str, bool] = {}

            for p in paths:
                try:
                    size, hdr = self._read_cached(p)
                except OSError:
                    continue
                if hdr is None:
                    continue
                is_clip = hdr["arch"] == "clip" or p.name.lower().startswith("mmproj")
                if is_clip:
                    mmprojs.append(
                        MmprojCard(
                            id=_slugify(f"{p.drive[:1]}-{p.stem}"),
                            name=p.name,
                            path=str(p),
                            size_mib=round(size / (1024.0 * 1024.0), 1),
                            projection_dim=hdr.get("projection_dim"),
                            projector_type=hdr.get("projector_type"),
                            compatible_models=[],
                        )
                    )
                    continue

                m = _SHARD_RE.match(p.name)
                if m:
                    base_key = os.path.normcase(str(p.parent / m.group(1)))
                    shard_no = int(m.group(2))
                else:
                    base_key = os.path.normcase(str(p))
                    shard_no = 1
                model_groups.setdefault(base_key, []).append((p, size, hdr, shard_no))

            models: list[ModelCard] = []
            for _, shards in sorted(model_groups.items()):
                shards.sort(key=lambda item: item[3])
                primary_path, _, primary_hdr, _ = shards[0]
                total_bytes = sum(s[1] for s in shards)
                has_mtp = any(s[2]["has_mtp_tensors"] for s in shards)
                has_ple = any(s[2]["has_ple_table"] for s in shards)
                drive = primary_path.drive.upper()
                if drive not in drive_crit_cache:
                    drive_crit_cache[drive] = self._drive_free_critical(drive)

                # Clean display stem without shard suffix
                sm = _SHARD_RE.match(primary_path.name)
                stem = sm.group(1) if sm else primary_path.stem

                models.append(
                    ModelCard(
                        id=_slugify(stem),
                        name=stem,
                        arch=primary_hdr["arch"],
                        quant=primary_hdr["quant"],
                        file_type=primary_hdr["file_type"],
                        primary_path=str(primary_path),
                        shard_paths=[str(s[0]) for s in shards],
                        shard_count=len(shards),
                        total_bytes=total_bytes,
                        total_gib=round(total_bytes / (1024.0 ** 3), 2),
                        embedding_length=primary_hdr["embedding_length"],
                        context_length=primary_hdr["context_length"],
                        block_count=primary_hdr["block_count"],
                        expert_count=primary_hdr["expert_count"],
                        expert_used_count=primary_hdr["expert_used_count"],
                        has_mtp_tensors=has_mtp,
                        has_ple_table=has_ple,
                        nextn_predict_layers=primary_hdr["nextn_predict_layers"],
                        compatible_mmprojs=[],
                        incompatible_mmprojs=[],
                        drive=drive,
                        is_drive_critical=drive_crit_cache[drive],
                    )
                )

            # Also include vision encoders in extra dirs (qwen4 strata, ComfyUI text_encoders)
            seen_mm_paths = {os.path.normcase(os.path.abspath(mm.path)) for mm in mmprojs}
            for vp in self._collect_vision_extra_paths():
                key = os.path.normcase(os.path.abspath(str(vp)))
                if key in seen_mm_paths:
                    continue
                try:
                    vsize = vp.stat().st_size
                except OSError:
                    continue
                if vp.suffix.lower() == ".strata":
                    vhdr = parse_strata_vision_header(vp)
                    if vhdr is None:
                        continue
                    seen_mm_paths.add(key)
                    mmprojs.append(
                        MmprojCard(
                            id=_slugify(f"{vp.drive[:1]}-{vp.stem}"),
                            name=vp.name,
                            path=str(vp),
                            size_mib=round(vsize / (1024.0 * 1024.0), 1),
                            projection_dim=vhdr.get("projection_dim"),
                            projector_type=vhdr.get("projector_type"),
                            format="strata",
                            arch_hint=vhdr.get("arch_hint"),
                            compatible_models=[],
                        )
                    )
                else:
                    _, ghdr = self._read_cached(vp)
                    if ghdr is None:
                        continue
                    seen_mm_paths.add(key)
                    nl = vp.name.lower()
                    ah = "qwen3vl" if "qwen3vl" in nl else ("qwen4exp" if "qwen4" in nl else None)
                    mmprojs.append(
                        MmprojCard(
                            id=_slugify(f"{vp.drive[:1]}-{vp.stem}"),
                            name=vp.name,
                            path=str(vp),
                            size_mib=round(vsize / (1024.0 * 1024.0), 1),
                            projection_dim=ghdr.get("projection_dim"),
                            projector_type=ghdr.get("projector_type"),
                            format="gguf",
                            arch_hint=ah,
                            compatible_models=[],
                        )
                    )

            # Compute real binary-header vision mmproj compatibility matrix
            for mm in mmprojs:
                if not isinstance(mm.projection_dim, int):
                    continue
                for mdl in models:
                    if not isinstance(mdl.embedding_length, int):
                        continue
                    if mm.projection_dim == mdl.embedding_length:
                        mdl.compatible_mmprojs.append(mm.path)
                        mm.compatible_models.append(mdl.primary_path)
                    else:
                        mdl.incompatible_mmprojs.append(
                            IncompatibleMmproj(
                                path=mm.path,
                                reason=f"mmproj dim {mm.projection_dim} != model embedding_length {mdl.embedding_length}",
                            )
                        )

            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            resp = ModelsResponse(
                models=models,
                mmprojs=mmprojs,
                scan_ms=elapsed_ms,
                scanned_dirs=[str(d) for d in self._scan_dirs],
            )
            self._last_response = resp
            return resp

    def find_model_by_path(self, path: str | None) -> ModelCard | None:
        if not path:
            return None
        target = os.path.normcase(os.path.abspath(path))
        for m in self.scan().models:
            if os.path.normcase(os.path.abspath(m.primary_path)) == target:
                return m
            if any(os.path.normcase(os.path.abspath(sp)) == target for sp in m.shard_paths):
                return m
        return None

    def find_mmproj_by_path(self, path: str | None) -> MmprojCard | None:
        if not path:
            return None
        target = os.path.normcase(os.path.abspath(path))
        for mm in self.scan().mmprojs:
            if os.path.normcase(os.path.abspath(mm.path)) == target:
                return mm
        return None
