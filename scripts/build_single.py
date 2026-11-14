#!/usr/bin/env python3
"""Inline css, js and name data into one self-contained file for hosting.

Run:  python3 scripts/build_single.py
Out:  dist/index.html   (single file, works from file://, gist or any static host)
"""
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "dist", "index.html")


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


def main():
    html = read("index.html")
    css = read("styles.css")
    names = read("data", "names.js")
    app = read("app.js")

    html = html.replace(
        '<link rel="stylesheet" href="styles.css">',
        "<style>\n" + css + "\n</style>",
    )
    html = html.replace(
        '<script src="data/names.js"></script>\n<script src="app.js"></script>',
        "<script>\n" + names + "\n</script>\n<script>\n" + app + "\n</script>",
    )

    # any leftover local reference would break the single file
    left = re.findall(r'(?:src|href)="(?!data:|#|https?:)([^"]+)"', html)
    if left:
        raise SystemExit(f"unescaped local references: {left}")

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(html)
    print(f"wrote {OUT} ({os.path.getsize(OUT) / 1024:.0f} KB)")
    assert "window.NAME_DATA" in html and "countries" in html


if __name__ == "__main__":
    main()
