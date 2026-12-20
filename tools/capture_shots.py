#!/usr/bin/env python3
"""Capture the preview pages for the demo video and the submission screenshots.

Runs headless Chromium through Playwright at device scale 2 so the captures stay
sharp when the video pushes into them.

  python3 tools/capture_shots.py --out docs/shots

Shots:
  mcp-tools     preview/mcp-live.html?step=2   tools/list as an agent sees it
  mcp-verdict   preview/mcp-live.html?step=4   the readiness answer with attestation
  mcp-blockers  preview/mcp-live.html?step=5   what stands in the way
  mcp-explain   preview/mcp-live.html?step=6   the rule behind a check
  mcp-guard     preview/mcp-live.html?step=8   an argument typo refused
  mcp-full      preview/mcp-live.html          the whole session
  app-*         the product UI pages
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
PREVIEW = ROOT / "preview"

SHOTS = [
    ("mcp-tools", "mcp-live.html?step=2", None),
    ("mcp-verdict", "mcp-live.html?step=4", "#trace .x:nth-child(4)"),
    ("mcp-blockers", "mcp-live.html?step=5", "#trace .x:nth-child(5)"),
    ("mcp-explain", "mcp-live.html?step=6", "#trace .x:nth-child(6)"),
    ("mcp-guard", "mcp-live.html?step=7", "#trace .x:nth-child(7)"),
    ("mcp-full", "mcp-live.html", None),
    ("app-verdict", "index.html", None),
    ("app-partial", "partial.html", None),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(ROOT / "docs" / "shots"))
    ap.add_argument("--video", default=None, help="also write flat-named copies here")
    ap.add_argument("--width", type=int, default=1600)
    ap.add_argument("--height", type=int, default=1000)
    args = ap.parse_args()

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    video_dir = pathlib.Path(args.video) if args.video else None
    if video_dir:
        video_dir.mkdir(parents=True, exist_ok=True)

    report = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=2)
        for name, rel, selector in SHOTS:
            page.goto((PREVIEW / rel).as_uri() if "?" not in rel else (PREVIEW / rel.split("?")[0]).as_uri() + "?" + rel.split("?")[1])
            page.wait_for_timeout(350)
            target = out / f"{name}.png"
            if selector:
                element = page.query_selector(selector)
                if element:
                    element.screenshot(path=str(target))
                else:
                    page.screenshot(path=str(target))
            else:
                page.screenshot(path=str(target), full_page=True)
            size = target.stat().st_size
            report.append({"shot": name, "file": str(target), "bytes": size})
            if video_dir:
                (video_dir / f"{name}.png").write_bytes(target.read_bytes())
        browser.close()

    (out / "capture-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    for row in report:
        print(f"{row['shot']:<14} {row['bytes'] / 1024:8.1f} KB  {row['file']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
