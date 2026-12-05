#!/usr/bin/env python3
"""Verify relative local links in markdown docs and docker-compose comments resolve."""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

PRUNE_DIRS = {".git", "node_modules", ".next", ".venv", "__pycache__"}
_FENCE_RE = re.compile(r"```.*?```|~~~.*?~~~", re.DOTALL)
_INLINE_CODE_RE = re.compile(r"`[^`]+`")
_LINK_RE = re.compile(r"\[(?:[^\[\]]|\[[^\]]*\])*\]\(([^)]+)\)")
_MD_REF_RE = re.compile(r"(?<![:/\w])([A-Za-z0-9_./-]+\.md)(?:#[^\s)]+)?\b")


def find_broken_doc_links(root: Path) -> list[str]:
    root = root.resolve()
    broken: list[str] = []

    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in PRUNE_DIRS)
        base = Path(dirpath)
        for name in sorted(filenames):
            if not name.endswith(".md"):
                continue
            md = base / name
            text = _FENCE_RE.sub("", md.read_text(encoding="utf-8"))
            text = _INLINE_CODE_RE.sub("", text)
            for match in _LINK_RE.finditer(text):
                target = match.group(1).strip().split(None, 1)[0].strip("<>")
                if not target or target.startswith(("http://", "https://", "mailto:", "#")):
                    continue
                rel_path = target.split("#", 1)[0]
                if rel_path and not (md.parent / rel_path).resolve().exists():
                    broken.append(f"{md.relative_to(root)} -> {target}")

    for compose in sorted(root.glob("docker-compose*.yml")):
        for match in _MD_REF_RE.finditer(compose.read_text(encoding="utf-8")):
            ref = match.group(1)
            if not (root / ref).exists():
                broken.append(f"{compose.relative_to(root)} -> {ref}")

    return broken


def main() -> int:
    broken = find_broken_doc_links(Path(__file__).resolve().parent.parent)
    if broken:
        print("Broken local doc links:\n" + "\n".join(broken), file=sys.stderr)
        return 1
    print("All local markdown and compose doc links resolved.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
