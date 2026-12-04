#!/usr/bin/env python3
"""Verify relative local links in markdown docs and docker-compose comments resolve."""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

PRUNE_DIRS = {".git", "node_modules", ".next", ".venv", "__pycache__"}
# Match standard markdown links, linked badges like [![alt](img)](target),
# nested images, and reference-style link definitions (`[label]: target`,
# including next-line and blockquoted destinations, excluding footnotes `[^1]:`).
_LINK_RE = re.compile(r"\[(?:[^\[\]]|\[[^\]]*\])*\]\(([^)]+)\)")
_IMAGE_LINK_RE = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")
_REF_LINK_RE = re.compile(
    r"^[ \t]{0,3}(?:>[ \t]?)*\[(?!\^)[^\]]+\]:[ \t]*(?:\n[ \t]{0,3}(?:>[ \t]?)*[ \t]*)?(<[^>]+>|\S+)",
    re.MULTILINE,
)
_SINGLE_BQ_RE = re.compile(r"[ \t]{0,3}>[ \t]?")
_FENCE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})")
_LIST_MARKER_RE = re.compile(r"^([ \t]*)(?:[-+*]|\d{1,9}[.)])([ \t]+)")
_ATX_HEADING_RE = re.compile(r"^[ \t]{0,3}#{1,6}(?:[ \t]|$)")
_INLINE_CODE_RE = re.compile(r"(`+)(?:(?!\1).)+\1")
_HTML_COMMENT_RE = re.compile(r"(?<!\\)<!--.*?-->")
_MD_REF_RE = re.compile(r"\b([A-Za-z0-9_./-]+\.md)(?:#[^\s)]+)?\b")


def _strip_bq(line: str, max_count: int | None = None) -> tuple[int, str]:
    """Strip up to `max_count` leading blockquote markers (`>`), or all when None."""
    depth = 0
    pos = 0
    while max_count is None or depth < max_count:
        m = _SINGLE_BQ_RE.match(line, pos)
        if not m:
            break
        depth += 1
        pos = m.end()
    return depth, line[pos:]


def _leading_indent(s: str) -> int:
    expanded = s.expandtabs(4)
    return len(expanded) - len(expanded.lstrip(" "))


def _strip_markdown_code(text: str) -> str:
    """Remove fenced code blocks (including blockquoted/list-indented fences),
    standalone 4-space indented code blocks, inline code spans, and HTML comments
    so non-rendered examples are skipped without swallowing subsequent links."""
    out_lines: list[str] = []
    in_fence_char: str | None = None
    in_fence_len = 0
    in_fence_bq = 0
    in_fence_max_indent = 3
    in_fence_list_indent: int | None = None
    in_fence_inner_bq = 0
    in_html_comment = False
    in_comment_bq = 0
    in_comment_list_indent: int | None = None
    in_comment_inner_bq = 0
    list_indent: int | None = None
    prev_bq_depth = 0
    prev_blank_or_indented = True

    for line in text.splitlines():
        # 1. Inside an open fenced code block: only strip up to the fence's own
        # opening blockquote depth so literal `>` lines inside a list-item fence
        # are never misclassified as blockquote markers that dedent the list.
        if in_fence_char is not None:
            f_bq, f_rest = _strip_bq(line, in_fence_bq)
            exited_bq = f_bq < in_fence_bq
            exited_list = (
                in_fence_list_indent is not None
                and bool(f_rest.strip())
                and _leading_indent(f_rest) < in_fence_list_indent
            )
            exited_inner_bq = False
            if not exited_bq and not exited_list and in_fence_inner_bq > 0:
                f_after_list = f_rest.expandtabs(4)[in_fence_list_indent or 0 :]
                ibq, f_rest = _strip_bq(f_after_list, in_fence_inner_bq)
                exited_inner_bq = ibq < in_fence_inner_bq
            if exited_bq or exited_list or exited_inner_bq:
                in_fence_char = None
                in_fence_len = 0
                in_fence_bq = 0
                in_fence_list_indent = None
                in_fence_inner_bq = 0
                if exited_list:
                    list_indent = None
            else:
                f_match = _FENCE_RE.match(f_rest)
                if (
                    f_bq == in_fence_bq
                    and f_match
                    and _leading_indent(f_rest) <= in_fence_max_indent
                    and f_match.group(1)[0] == in_fence_char
                    and len(f_match.group(1)) >= in_fence_len
                    and f_rest[f_match.end() :].strip() == ""
                ):
                    in_fence_char = None
                    in_fence_len = 0
                    in_fence_bq = 0
                    in_fence_list_indent = None
                    in_fence_inner_bq = 0
                    prev_blank_or_indented = True
                out_lines.append("")
                continue

        # 2. Inside a multiline HTML comment block: strip only up to the comment's
        # own opening blockquote depth until `-->` or exiting its container (CommonMark §4.6).
        if in_html_comment:
            c_bq, c_rest = _strip_bq(line, in_comment_bq)
            exited_comment_bq = c_bq < in_comment_bq
            exited_comment_list = (
                in_comment_list_indent is not None
                and bool(c_rest.strip())
                and _leading_indent(c_rest) < in_comment_list_indent
            )
            exited_comment_inner_bq = False
            if not exited_comment_bq and not exited_comment_list and in_comment_inner_bq > 0:
                c_after_list = c_rest.expandtabs(4)[in_comment_list_indent or 0 :]
                ibq, c_rest = _strip_bq(c_after_list, in_comment_inner_bq)
                exited_comment_inner_bq = ibq < in_comment_inner_bq
            if exited_comment_bq or exited_comment_list or exited_comment_inner_bq:
                in_html_comment = False
                in_comment_bq = 0
                in_comment_list_indent = None
                in_comment_inner_bq = 0
                if exited_comment_list:
                    list_indent = None
            else:
                if "-->" in c_rest:
                    in_html_comment = False
                    in_comment_bq = 0
                    in_comment_list_indent = None
                    in_comment_inner_bq = 0
                out_lines.append("")
                continue

        # If currently inside a list item, resolve list indentation before stripping
        # additional `>` markers so a quoted continuation line (`  > ``` `) binds to the
        # list item instead of becoming a top-level blockquote.
        if list_indent is not None:
            cur_bq, cur_rest = _strip_bq(line, prev_bq_depth)
            if cur_bq == prev_bq_depth and cur_rest.strip() and _leading_indent(cur_rest) >= list_indent:
                bq_depth, rest = cur_bq, cur_rest
            else:
                bq_depth, rest = _strip_bq(line)
        else:
            bq_depth, rest = _strip_bq(line)
        if bq_depth != prev_bq_depth:
            list_indent = None
            prev_bq_depth = bq_depth

        if not rest.strip():
            prev_blank_or_indented = True
            out_lines.append("")
            continue

        indent = _leading_indent(rest)
        if list_indent is not None and indent < list_indent and not _LIST_MARKER_RE.match(rest):
            list_indent = None

        max_fence_indent = (list_indent + 3) if list_indent is not None else 3

        # 3. 4-space indented code block (CommonMark §4.4: >= 4 spaces, or >= list_indent + 4 inside a list).
        indented_code_threshold = (list_indent + 4) if list_indent is not None else 4
        if indent >= indented_code_threshold and prev_blank_or_indented:
            prev_blank_or_indented = True
            out_lines.append("")
            continue

        # Peel leading list marker(s) (`- ...`, `1. ...`) so fences or HTML comments
        # opened on the list-marker line itself (`- ``` `, `- <!--`) are tracked properly.
        rest_exp = rest.expandtabs(4)
        block_rest = rest_exp
        block_indent = indent
        block_max_indent = max_fence_indent
        peeled_col = 0
        while block_indent <= block_max_indent:
            list_match = _LIST_MARKER_RE.match(block_rest)
            if not list_match:
                break
            marker_end = (
                list_match.start(2) + 1
                if len(list_match.group(2)) >= 5
                else list_match.end()
            )
            peeled_col += marker_end
            list_indent = peeled_col
            block_rest = block_rest[marker_end:]
            block_indent = _leading_indent(block_rest)
            block_max_indent = 3

        inner_bq = 0
        if list_indent is not None and (peeled_col > 0 or indent >= list_indent):
            after_list = block_rest if peeled_col > 0 else block_rest[list_indent:]
            ibq, after_ibq = _strip_bq(after_list)
            if ibq > 0:
                inner_bq = ibq
                block_rest = after_ibq
                block_indent = _leading_indent(block_rest)
                block_max_indent = 3

        # 4. CommonMark §4.6 HTML comment block opener: must start with unescaped `<!--`
        # at block start (after optional blockquote/list markers and <= block_max_indent spaces).
        stripped_rest = block_rest.lstrip(" ")
        if block_indent <= block_max_indent and stripped_rest.startswith("<!--"):
            if stripped_rest.find("-->", 4) == -1:
                in_html_comment = True
                in_comment_bq = bq_depth
                in_comment_list_indent = list_indent
                in_comment_inner_bq = inner_bq
            prev_blank_or_indented = True
            out_lines.append("")
            continue

        # 5. Fenced code block opener (requires <= 3 spaces, or <= list_indent + 3 inside a list).
        block_fence_match = _FENCE_RE.match(block_rest)
        if block_fence_match and block_indent <= block_max_indent:
            ch = block_fence_match.group(1)[0]
            info = block_rest[block_fence_match.end() :]
            # CommonMark §4.5: backtick fence info strings cannot contain backticks.
            if ch != "`" or "`" not in info:
                in_fence_char = ch
                in_fence_len = len(block_fence_match.group(1))
                in_fence_bq = bq_depth
                in_fence_max_indent = 3 if inner_bq > 0 else ((list_indent + 3) if list_indent is not None else 3)
                in_fence_list_indent = list_indent
                in_fence_inner_bq = inner_bq
                prev_blank_or_indented = False
                out_lines.append("")
                continue

        prev_blank_or_indented = bool(_ATX_HEADING_RE.match(block_rest))

        # 6. Normal text line: strip inline code spans and same-line unescaped HTML comments.
        # Bare mid-line or escaped `\<!--` never opens a multiline comment block.
        cleaned = _INLINE_CODE_RE.sub("", line)
        cleaned = _HTML_COMMENT_RE.sub("", cleaned)
        out_lines.append(cleaned)

    return "\n".join(out_lines)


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
            text = _strip_markdown_code(md.read_text(encoding="utf-8"))
            seen_raw: set[str] = set()
            for pattern in (_LINK_RE, _IMAGE_LINK_RE, _REF_LINK_RE):
                for match in pattern.finditer(text):
                    raw_target = match.group(1).strip()
                    if raw_target in seen_raw:
                        continue
                    seen_raw.add(raw_target)
                    # CommonMark angle-bracket destinations may contain spaces; otherwise strip optional title.
                    if raw_target.startswith("<") and ">" in raw_target:
                        target = raw_target[1 : raw_target.index(">")].strip()
                    else:
                        target = raw_target.split(None, 1)[0] if raw_target else ""
                    if not target or target.startswith(("http://", "https://", "mailto:", "#")):
                        continue
                    rel_path = target.split("#", 1)[0]
                    if not rel_path:
                        continue
                    if not (md.parent / rel_path).resolve().exists():
                        broken.append(f"{md.relative_to(root)} -> {target}")

    for compose in sorted(root.glob("docker-compose*.yml")):
        text = compose.read_text(encoding="utf-8")
        for match in _MD_REF_RE.finditer(text):
            ref = match.group(1)
            if not (root / ref).exists():
                broken.append(f"{compose.relative_to(root)} -> {ref}")

    return broken


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    broken = find_broken_doc_links(root)
    if broken:
        print("Broken local doc links:\n" + "\n".join(broken), file=sys.stderr)
        return 1
    print("All local markdown and compose doc links resolved.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
