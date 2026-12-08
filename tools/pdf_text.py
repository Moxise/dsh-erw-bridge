#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把 PDF 抽成纯文本，供 dsh-erw-bridge 的文献拆解使用。

用法: python -X utf8 pdf_text.py <文件路径> [字符上限]
优先用 PyMuPDF（快、版面准确），没装则回退 pypdf；两者都没有时以非 0 退出并在 stderr 说明原因。
只把正文写到 stdout——调用方会直接把它喂给模型。
"""
import sys


def extract_with_pymupdf(path: str, limit: int) -> str:
    module = None
    for name in ("pymupdf", "fitz"):
        try:
            module = __import__(name)
            break
        except Exception:  # noqa: BLE001 - 两种导入名都试一遍
            module = None
    if module is None:
        return ""
    doc = module.open(path)
    try:
        parts = []
        total = 0
        for page in doc:
            chunk = page.get_text("text") or ""
            if chunk:
                parts.append(chunk)
                total += len(chunk)
            if total >= limit:
                break
        return "\n".join(parts)
    finally:
        doc.close()


def extract_with_pypdf(path: str, limit: int) -> str:
    try:
        from pypdf import PdfReader
    except Exception:  # noqa: BLE001
        return ""
    reader = PdfReader(path)
    parts = []
    total = 0
    for page in reader.pages:
        chunk = page.extract_text() or ""
        if chunk:
            parts.append(chunk)
            total += len(chunk)
        if total >= limit:
            break
    return "\n".join(parts)


def squeeze(text: str) -> str:
    """压掉多余空行：模型不需要原排版，空白只会烧 token。"""
    out = []
    blank = 0
    for raw in text.splitlines():
        line = raw.rstrip()
        if line:
            blank = 0
            out.append(line)
        else:
            blank += 1
            if blank <= 1:
                out.append("")
    return "\n".join(out).strip()


def main() -> int:
    if len(sys.argv) < 2:
        print("缺少 PDF 路径", file=sys.stderr)
        return 2
    target = sys.argv[1]
    try:
        limit = int(sys.argv[2]) if len(sys.argv) > 2 else 80000
    except ValueError:
        limit = 80000

    text = ""
    errors = []
    try:
        text = extract_with_pymupdf(target, limit)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"PyMuPDF: {exc}")
    if not text.strip():
        try:
            text = extract_with_pypdf(target, limit)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"pypdf: {exc}")
    if not text.strip():
        reason = "；".join(errors) or "没有可抽取的文本层（可能是扫描件）"
        print(f"PDF 文本抽取失败 - {reason}", file=sys.stderr)
        return 1

    sys.stdout.write(squeeze(text[:limit]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
