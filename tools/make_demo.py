#!/usr/bin/env python3
"""Build the Codegeist demo video from the local preview.

Steps
  1. Speak each line of tools/demo_script.json (edge-tts) and measure it.
  2. Record the preview pages with Playwright while performing the actions the
     line talks about, holding each shot for the length of its line.
  3. Concatenate the narration, mux it with the recording, and print the specs.

The recorded footage is the real UI running; no frame is edited afterwards.

Usage:
  python3 tools/make_demo.py --out demo.mp4
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
PREVIEW = ROOT / "preview"
SCRIPT = pathlib.Path(__file__).resolve().parent / "demo_script.json"
VOICE = "en-US-AndrewNeural"
PAD_SECONDS = 0.45

TITLE_HTML = """<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Shipwright</title>
<style>
 html,body{margin:0;height:100%;background:#0b1c33;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
 .wrap{height:100%;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:18px;text-align:center;padding:40px}
 .mark{width:96px;height:96px;border-radius:22px;background:#0c66e4;display:grid;place-items:center}
 .mark svg{width:60px;height:60px;color:#fff}
 h1{font-size:56px;margin:0;letter-spacing:-0.02em}
 p{margin:0;color:#9fb3cc;font-size:20px}
 .kicker{color:#7cb3ff;font-size:16px;letter-spacing:.16em;text-transform:uppercase}
</style></head><body><div class="wrap">
 <div class="mark"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 22.5h22l-3.2 4.1a3 3 0 0 1-2.4 1.2H10.6a3 3 0 0 1-2.4-1.2L5 22.5Z" fill="currentColor"/><path d="M16 4.2 18 9l5 .6-3.7 3.4 1 4.9-4.3-2.4-4.3 2.4 1-4.9L9 9.6 14 9l2-4.8Z" fill="currentColor" opacity=".55"/><path d="M10.5 18.2h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".7"/></svg></div>
 <span class="kicker">Codegeist 2026 · Apps for Software Teams</span>
 <h1>Shipwright</h1>
 <p>Release readiness with receipts · built on Atlassian Forge</p>
</div></body></html>
"""


def run(cmd: list[str]) -> None:
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def duration_of(path: pathlib.Path) -> float:
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        text=True,
    )
    return float(out.strip())


def speak(lines: list[dict], workdir: pathlib.Path) -> list[pathlib.Path]:
    files = []
    for line in lines:
        target = workdir / f"{line['id']}.mp3"
        run(["edge-tts", "--voice", VOICE, "--text", line["text"], "--write-media", str(target)])
        files.append(target)
    return files


def perform(page, actions: list[str]) -> None:
    for action in actions:
        if action == "wait-verdict":
            page.wait_for_selector(".verdict", timeout=20000)
        elif action == "scroll-fix":
            page.locator(".fix-list").first.scroll_into_view_if_needed()
        elif action.startswith("open-"):
            check_id = action.split("-", 1)[1]
            rows = page.locator(".check-row")
            index = {"blockers": 0, "dependencies": 1, "duesweep": 7}.get(check_id, 0)
            if rows.count() > index:
                rows.nth(index).click()
                page.locator(".check").nth(index).scroll_into_view_if_needed()
        elif action == "scroll-projection":
            page.locator(".panel--projection").first.scroll_into_view_if_needed()
        elif action == "scroll-provenance":
            page.locator(".provenance-list").first.scroll_into_view_if_needed()
        elif action == "copy-attestation":
            button = page.locator("#copy-attestation")
            if button.count():
                button.first.click()
        elif action == "scroll-tools":
            page.mouse.wheel(0, 620)
        elif action == "scroll-tools-end":
            page.mouse.wheel(0, 5200)
        page.wait_for_timeout(450)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--keep", default="", help="keep intermediate files in this directory")
    args = parser.parse_args()
    out = pathlib.Path(args.out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    lines = json.loads(SCRIPT.read_text(encoding="utf-8"))
    work = (pathlib.Path(args.keep) if args.keep else pathlib.Path(tempfile.mkdtemp(prefix="shipwright-demo-"))).resolve()
    work.mkdir(parents=True, exist_ok=True)

    title = work / "title.html"
    title.write_text(TITLE_HTML, encoding="utf-8")

    audio = speak(lines, work)
    durations = [duration_of(path) for path in audio]

    pages = {
        "title": title.as_uri(),
        "index": (PREVIEW / "index.html").as_uri(),
        "partial": (PREVIEW / "partial.html").as_uri(),
        "mcp": (PREVIEW / "mcp-transcript.html").as_uri(),
    }

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(
            viewport={"width": 1280, "height": 720},
            record_video_dir=str(work / "video"),
            record_video_size={"width": 1280, "height": 720},
        )
        page = context.new_page()
        current = None
        for line, seconds in zip(lines, durations):
            target = pages[line["page"]]
            if current != target:
                page.goto(target)
                page.wait_for_timeout(700)
                current = target
            perform(page, line.get("actions", []))
            page.wait_for_timeout(int(seconds * 1000) + int(PAD_SECONDS * 1000))
        video = page.video
        context.close()
        recorded = pathlib.Path(video.path())
        browser.close()

    # Narration track: each line, then a short silence matching the held shot.
    silence = work / "silence.mp3"
    run(["ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", str(PAD_SECONDS), "-q:a", "9", str(silence)])
    concat_list = work / "audio.txt"
    with concat_list.open("w", encoding="utf-8") as handle:
        for path in audio:
            handle.write(f"file '{path}'\n")
            handle.write(f"file '{silence}'\n")
    narration = work / "narration.mp3"
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_list), "-c:a", "libmp3lame", "-q:a", "4", str(narration)])

    run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(recorded),
            "-i",
            str(narration),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-r",
            "30",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11",
            "-shortest",
            str(out),
        ]
    )

    total = duration_of(out)
    print(f"video: {out}")
    print(f"duration: {total:.2f}s ({int(total // 60)}:{int(total % 60):02d})")
    print(f"narration segments: {len(lines)} · audio {duration_of(narration):.2f}s")
    if not args.keep:
        shutil.rmtree(work, ignore_errors=True)
    return 0 if total < 300 else 1


if __name__ == "__main__":
    sys.exit(main())
