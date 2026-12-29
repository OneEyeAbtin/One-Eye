"""Skills Vault browser (D:\\models\\Skills-Vault\\) + 12 curated templates + STACKED-AGENTS.md composer."""
from __future__ import annotations

import os
from pathlib import Path

from backend.config import SKILLS_VAULT_DIR, STACKED_AGENTS_PATH, is_protected_path
from backend.schemas import SkillItem, SkillsResponse
from backend.services.config_sync import ProtectedPathError, atomic_write_utf8, get_profile, save_profile


def estimate_tokens(text: str) -> int:
    return max(0, (len(text) + 3) // 4)


BUILTIN_TEMPLATES: list[dict[str, str]] = [
    {
        "id": "tpl-ponytail",
        "name": "Ponytail Minimalism",
        "category": "discipline",
        "description": "Concise surgical diffs, zero fluff, verify before claiming.",
        "content": "## Ponytail Discipline\n- Prefer the smallest surgical edit that solves the root cause.\n- Never rewrite unrelated files or invent speculative abstractions.\n- Run exact verification commands before claiming completion.",
    },
    {
        "id": "tpl-llm-council",
        "name": "LLM Council Critique",
        "category": "reasoning",
        "description": "Multi-perspective stress testing for high-stakes architecture choices.",
        "content": "## LLM Council Protocol\n- Examine tradeoffs from 3 lenses: Systems Performance, Reliability/Safety, and Maintainability.\n- Explicitly surface blind spots and unverified assumptions.",
    },
    {
        "id": "tpl-matt-pocock",
        "name": "Matt Pocock Type Safety",
        "category": "coding",
        "description": "Strict TypeScript inference, discriminated unions, zero any.",
        "content": "## TypeScript Craft\n- Model illegal states as unrepresentable with discriminated unions.\n- Avoid `any` and unsafe casts; derive types from runtime schemas.",
    },
    {
        "id": "tpl-taste-skill",
        "name": "Taste-Skill UI Polish",
        "category": "design",
        "description": "High-craft typography, spatial rhythm, and restrained color accents.",
        "content": "## UI Craft\n- Use strong typographic hierarchy, crisp hairlines, and tabular numbers for telemetry.\n- Reserve saturated colors strictly for live semantic state.",
    },
    {
        "id": "tpl-ui-ux-pro-max",
        "name": "UI/UX Pro Max",
        "category": "design",
        "description": "WCAG AA+ contrast, responsive density, zero clutter defaults.",
        "content": "## UX Standards\n- Keep primary workflows visible above the fold with progressive disclosure for advanced knobs.\n- Guarantee WCAG AA+ contrast across both dark and daylight themes.",
    },
    {
        "id": "tpl-obra-superpowers",
        "name": "Obra Superpowers Workflow",
        "category": "workflow",
        "description": "Plan -> verify -> execute -> review loop with explicit acceptance gates.",
        "content": "## Engineering Workflow\n- Break complex tasks into independent, testable milestones.\n- Confirm real evidence (exit codes, logs, measurements) at every gate.",
    },
    {
        "id": "tpl-impeccable",
        "name": "Impeccable Craft",
        "category": "design",
        "description": "Zero visual jitter, GPU-composited motion, deliberate micro-interactions.",
        "content": "## Motion & Finish\n- Animate only transform/opacity with dt-normalized physics.\n- Respect prefers-reduced-motion and pause work when tab is hidden.",
    },
    {
        "id": "tpl-archify",
        "name": "Archify Systems Map",
        "category": "architecture",
        "description": "Clear module boundaries, data flow diagrams, and single-source contracts.",
        "content": "## Architecture Hygiene\n- Keep schemas as the single source of truth across backend and frontend.\n- Document data ownership and failure boundaries explicitly.",
    },
    {
        "id": "tpl-understand-anything",
        "name": "Understand-Anything",
        "category": "analysis",
        "description": "Forensic root-cause tracing before editing unfamiliar codebases.",
        "content": "## Forensic Reading\n- Trace real execution paths, types, and edge cases from disk before proposing fixes.\n- Cite exact file paths and symbol names.",
    },
    {
        "id": "tpl-trail-of-bits",
        "name": "Trail of Bits Security",
        "category": "security",
        "description": "Path traversal checks, loopback binding, no silent shell injection.",
        "content": "## Security Guardrails\n- Bind local daemons strictly to 127.0.0.1.\n- Validate write allowlists and never interpolate untrusted input into shells.",
    },
    {
        "id": "tpl-humanizer",
        "name": "Humanizer Clarity",
        "category": "writing",
        "description": "Direct, plain-spoken technical prose without filler phrases.",
        "content": "## Communication Style\n- Lead with the answer and concrete metrics.\n- Cut boilerplate intros and redundant summaries.",
    },
    {
        "id": "tpl-unlazy",
        "name": "Unlazy Completeness",
        "category": "discipline",
        "description": "No TODO placeholders, complete error handling, verify edge cases.",
        "content": "## Completeness Bar\n- Implement full working logic with real error paths — never leave stubs or fake mock data.\n- Handle offline, empty, and degraded hardware states gracefully.",
    },
]


def _scan_vault_files() -> list[SkillItem]:
    items: list[SkillItem] = []
    if not SKILLS_VAULT_DIR.exists():
        return items
    count = 0
    for root, dirs, files in os.walk(SKILLS_VAULT_DIR):
        dirs[:] = [d for d in sorted(dirs) if d not in (".git", "node_modules", "__pycache__", ".venv")]
        depth = len(Path(root).relative_to(SKILLS_VAULT_DIR).parts)
        if depth > 4:
            dirs.clear()
            continue
        for fn in sorted(files):
            if fn.upper() == "SKILL.MD" or (depth <= 1 and fn.lower().endswith(".md") and fn.upper() != "STACKED-AGENTS.MD"):
                p = Path(root) / fn
                try:
                    st = p.stat()
                    rel = p.relative_to(SKILLS_VAULT_DIR)
                    cat = rel.parts[0] if len(rel.parts) > 1 else "vault"
                    label = rel.parent.name if fn.upper() == "SKILL.MD" and rel.parent != Path(".") else p.stem
                    items.append(
                        SkillItem(
                            id=f"vault:{str(rel).replace(os.sep, '/')}",
                            name=label,
                            category=cat,
                            description=str(rel).replace(os.sep, "/"),
                            source="vault",
                            path=str(p),
                            content=None,
                            token_est=max(0, int(st.st_size // 4)),
                        )
                    )
                    count += 1
                    if count >= 120:
                        return items
                except OSError:
                    pass
    return items


def read_vault_file(path_str: str) -> tuple[str, int]:
    p = Path(path_str).resolve()
    vault_root = SKILLS_VAULT_DIR.resolve()
    norm_p = os.path.normcase(str(p))
    norm_v = os.path.normcase(str(vault_root))
    if not (norm_p == norm_v or norm_p.startswith(norm_v + os.sep)):
        raise ProtectedPathError("Skill file must live inside D:\\models\\Skills-Vault\\")
    if is_protected_path(p) or not p.is_file():
        raise FileNotFoundError(f"Skill file not found: {path_str}")
    text = p.read_text(encoding="utf-8-sig", errors="replace")
    return text, estimate_tokens(text)


def get_skills_payload() -> SkillsResponse:
    templates = [
        SkillItem(
            id=t["id"],
            name=t["name"],
            category=t["category"],
            description=t["description"],
            source="template",
            path=None,
            content=t["content"],
            token_est=estimate_tokens(t["content"]),
        )
        for t in BUILTIN_TEMPLATES
    ]
    stacked_exists = STACKED_AGENTS_PATH.exists()
    stacked_content = ""
    if stacked_exists:
        try:
            stacked_content = STACKED_AGENTS_PATH.read_text(encoding="utf-8-sig", errors="replace")
        except OSError:
            pass
    return SkillsResponse(
        vault_dir=str(SKILLS_VAULT_DIR),
        stacked_path=str(STACKED_AGENTS_PATH),
        stacked_exists=stacked_exists,
        stacked_content=stacked_content,
        stacked_tokens_est=estimate_tokens(stacked_content),
        templates=templates,
        vault_files=_scan_vault_files(),
    )


def compose_and_save_stack(
    selected_ids: list[str],
    custom_markdown: str | None = None,
    save: bool = True,
    arm_profile_id: str | None = None,
) -> dict:
    tpl_map = {t["id"]: t for t in BUILTIN_TEMPLATES}
    sections: list[str] = ["# STACKED-AGENTS.md\n\n> Generated by Field Console Cockpit\n"]

    for sid in selected_ids:
        if sid in tpl_map:
            sections.append(tpl_map[sid]["content"].strip())
        elif sid.startswith("vault:"):
            rel = sid[len("vault:") :]
            target = SKILLS_VAULT_DIR / Path(rel)
            if target.is_file():
                try:
                    txt, _ = read_vault_file(str(target))
                    sections.append(f"## {target.parent.name if target.name.upper() == 'SKILL.MD' else target.stem}\n\n{txt.strip()}")
                except Exception:
                    pass

    if custom_markdown and custom_markdown.strip():
        sections.append(custom_markdown.strip())

    markdown = "\n\n---\n\n".join(sections).strip() + "\n"
    saved_path: str | None = None
    backup_path: str | None = None
    if save:
        bp = atomic_write_utf8(STACKED_AGENTS_PATH, markdown, create_backup=True)
        saved_path = str(STACKED_AGENTS_PATH)
        backup_path = str(bp) if bp else None

    if arm_profile_id:
        rec = get_profile(arm_profile_id)
        if rec:
            new_cfg = dict(rec.config)
            new_cfg["system_prompt_file"] = str(STACKED_AGENTS_PATH)
            save_profile(arm_profile_id, new_cfg)

    return {
        "ok": True,
        "markdown": markdown,
        "char_count": len(markdown),
        "token_est": estimate_tokens(markdown),
        "saved_path": saved_path,
        "backup_path": backup_path,
    }
