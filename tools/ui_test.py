#!/usr/bin/env python3
"""Browser check for the Shipwright UI, run against the local preview bundle.

The preview is the same UI code as the deployed app: the only difference is the
bridge, which is replaced by a generated mock. Everything asserted here is a
real DOM state the judges would see.

Usage:
  python3 tools/ui_test.py [--shots DIR] [--json OUT]
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
PREVIEW = ROOT / "preview" / "index.html"
PARTIAL = ROOT / "preview" / "partial.html"
MCP_LIVE = ROOT / "preview" / "mcp-live.html"

results: list[dict] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append({"name": name, "ok": bool(ok), "detail": detail})


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shots", default="", help="directory for screenshots")
    parser.add_argument("--json", default="", help="write results JSON here")
    args = parser.parse_args()
    shots = pathlib.Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        console: list[str] = []
        external: list[str] = []
        page.on("console", lambda msg: console.append(f"{msg.type}: {msg.text}") if msg.type == "error" else None)
        page.on("request", lambda req: external.append(req.url) if not req.url.startswith(("file:", "data:")) else None)

        page.goto(PREVIEW.as_uri())
        page.wait_for_selector(".verdict", timeout=15000)
        page.wait_for_timeout(400)

        body = page.inner_text("body")
        check("verdict block renders", page.locator(".verdict").count() == 1)
        check("verdict is BLOCKED", "BLOCKED" in page.inner_text(".verdict .pill"))
        score = page.inner_text(".score-num").strip()
        check("score is 35/100", score.startswith("35"), score)
        check("headline names blockers", "blocker" in page.inner_text(".verdict h2").lower())
        check("no partial banner on a full read", page.locator(".partial-banner").count() == 0)

        proj = page.locator(".projection-list li")
        check("projection lists three options", proj.count() == 3, str(proj.count()))
        check("projection shows a positive delta", "+" in page.inner_text(".projection-list"))
        check("projection explains the method", "re-runs the same engine" in body)

        hash_text = page.inner_text(".provenance-list .hash")
        check("attestation hash is shown", bool(re.match(r"^[0-9a-f]{12}…$", hash_text)), hash_text)
        check("story points field is named", "Story Points" in page.inner_text(".provenance-list"))
        check("development panel coverage is shown", "17 / 17" in page.inner_text(".provenance-list"))

        rows = page.locator(".check-row")
        check("ten checks are rendered", rows.count() == 10, str(rows.count()))
        rows.first.click()
        page.wait_for_timeout(200)
        check("expanded check shows the rule", "How this is measured" in body or "How this is measured:" in page.content())
        check("expanded check is marked expanded", rows.first.get_attribute("aria-expanded") == "true")

        page.click("#how-button")
        page.wait_for_timeout(200)
        how = page.inner_text("#how-modal")
        check("how modal lists ten checks", "Ten checks" in how)
        check("how modal documents the agent tools", "Rovo MCP tools" in how)
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        check("escape closes the how modal", page.locator("#how-modal").is_visible() is False)

        if shots:
            page.screenshot(path=str(shots / "01-desktop-verdict.png"), full_page=False)
            page.locator(".checks").first.scroll_into_view_if_needed()
            page.wait_for_timeout(200)
            page.screenshot(path=str(shots / "02-desktop-checks.png"), full_page=False)
            page.locator(".provenance-list").first.scroll_into_view_if_needed()
            page.wait_for_timeout(200)
            page.screenshot(path=str(shots / "03-desktop-projection.png"), full_page=False)
            page.click("#how-button")
            page.wait_for_timeout(250)
            page.screenshot(path=str(shots / "04-how-modal.png"), full_page=False)
            page.keyboard.press("Escape")

        # Mobile layout
        mobile = browser.new_page(viewport={"width": 390, "height": 844})
        mobile.goto(PREVIEW.as_uri())
        mobile.wait_for_selector(".verdict", timeout=15000)
        mobile.wait_for_timeout(400)
        overflow = mobile.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        check("mobile has no horizontal overflow", overflow <= 0, f"overflow={overflow}")
        if shots:
            mobile.screenshot(path=str(shots / "05-mobile-verdict.png"), full_page=False)
        mobile.close()

        # Partial read preview: every check passes, yet the verdict is capped.
        part = browser.new_page(viewport={"width": 1440, "height": 1000})
        part.goto(PARTIAL.as_uri())
        part.wait_for_selector(".verdict", timeout=15000)
        part.wait_for_timeout(400)
        check("partial read shows the banner", part.locator(".partial-banner").count() == 1)
        check("partial read caps the verdict", "ALMOST READY" in part.inner_text(".verdict .pill"))
        check("partial read still scores 100", part.inner_text(".score-num").strip().startswith("100"))
        check("partial banner names the cap", "capped at Almost ready" in part.inner_text(".partial-banner"))
        if shots:
            part.screenshot(path=str(shots / "06-partial-read.png"), full_page=False)
        part.close()

        # The agent session page, generated from a recorded MCP session.
        tool_page = browser.new_page(viewport={"width": 1440, "height": 1200})
        tool_page.goto(MCP_LIVE.as_uri())
        tool_page.wait_for_selector("#trace .x", timeout=15000)
        tool_page.wait_for_timeout(300)
        cards = tool_page.locator("#trace .x")
        check("mcp page renders every exchange", cards.count() == 10, str(cards.count()))
        ttext = tool_page.inner_text("body")
        check("mcp page names the transport", "newline-delimited JSON-RPC 2.0" in ttext)
        check("mcp page shows the module", "rovo:mcp" in ttext)
        check("mcp page lists three tools", ttext.count("check-release-readiness") >= 1 and "list-release-blockers" in ttext and "explain-readiness-check" in ttext)
        check("mcp page agrees a protocol version", "2025-06-18" in ttext)
        check("mcp page reports the verdict", "BLOCKED" in ttext)
        check("mcp page reports the score", "35" in tool_page.inner_text("#trace"))
        check("mcp page carries the input hash", bool(re.search(r"inputHash\s+[0-9a-f]{64}", ttext)))
        check("mcp page shows the Jira fan-out", "Jira requests" in ttext)
        check("mcp page shows the refused argument", "unexpected-argument" in ttext)
        check("mcp page shows the unknown tool error", "Unknown tool" in ttext)

        # A stepped view reveals the same session piece by piece (used for the video).
        step_page = browser.new_page(viewport={"width": 1440, "height": 1200})
        step_page.goto((ROOT / "preview" / "mcp-live.html").as_uri() + "?step=4")
        step_page.wait_for_selector("#trace .x", timeout=15000)
        step_page.wait_for_timeout(250)
        check("stepped view shows only the exchanges up to the step", step_page.locator("#trace .x").count() == 4, str(step_page.locator("#trace .x").count()))
        check("stepped view marks the current exchange", step_page.locator("#trace .x.hot").count() == 1)
        check("stepped view has the verdict at the step", "BLOCKED" in step_page.inner_text("#trace"))
        if shots:
            step_page.screenshot(path=str(shots / "07-agent-tools.png"), full_page=False)
        step_page.close()

        if shots:
            tool_page.screenshot(path=str(shots / "08-mcp-live.png"), full_page=True)
        tool_page.close()

        check("no console errors", not console, "; ".join(console[:3]))
        check("no external requests", not external, "; ".join(external[:3]))

        browser.close()

    passed = sum(1 for r in results if r["ok"])
    payload = {"passed": passed, "failed": len(results) - passed, "total": len(results), "checks": results}
    if args.json:
        pathlib.Path(args.json).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    for r in results:
        print(("PASS " if r["ok"] else "FAIL ") + r["name"] + (f"  [{r['detail']}]" if r["detail"] and not r["ok"] else ""))
    print(f"\n{passed}/{len(results)} UI checks passed")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
