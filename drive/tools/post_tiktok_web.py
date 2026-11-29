"""Post a reel to TikTok as @drive.cgovind by driving tiktok.com's own upload page.

    python drive/tools/post_tiktok_web.py reels/daily-62.mp4 reels/daily-62.txt

Runs **in the Action**, on the runner that has the mp4, with Playwright and the
TT_COOKIES secret (a logged-in tiktok.com session: the cookies of the
cgovind-work Chrome profile, where drive.cgovind is signed in).

**This is a robot browser, and that was a choice made knowing the cost.**
TikTok's API cannot post here: the free route only makes inbox drafts with no
caption, and TikTok's review refuses a tool that posts to its owner's own
account. Driving the website breaks TikTok's terms, so it can stop working on
any TikTok redesign, and the account carries the risk. It never solves a
CAPTCHA: one appearing is a failure, not something to get past.

When it fails it saves `tiktok-fail.png` beside the mp4, which the Action
uploads, because a selector that moved is only diagnosable by looking.
A session that has expired lands on the login page.
"""

import json
import os
import sys

from playwright.sync_api import sync_playwright

UPLOAD = "https://www.tiktok.com/tiktokstudio/upload?from=upload"


def decline_popups(page):
    """TikTok Studio throws one-off prompts over the form at unpredictable
    moments: "Turn on automatic content checks?" and a guided tour of the
    editor. Whenever one is in the way of an action, decline it - never
    accept, so nothing here changes the account's settings."""
    def end_tour(_):
        btn = page.locator("[data-test-id=button-skip], [data-test-id=button-primary]")
        btn = btn.locator("visible=true")
        if btn.count():
            btn.first.click()
        else:
            page.keyboard.press("Escape")

    page.add_locator_handler(
        page.locator(".TUXModal-overlay[data-transition-status=open]"),
        lambda modal: modal.get_by_role("button", name="Cancel").click())
    page.add_locator_handler(page.locator(".react-joyride__overlay"), end_tour)


def main(mp4, txt):
    with open(txt) as f:
        caption = f.read().strip()
    cookies = json.loads(os.environ["TT_COOKIES"])
    with sync_playwright() as p:
        b = p.chromium.launch(headless=os.environ.get("HEADED") != "1",
                              channel=os.environ.get("PW_CHANNEL"))
        ctx = b.new_context(viewport={"width": 1400, "height": 1000}, locale="en-US")
        ctx.add_cookies(cookies)
        page = ctx.new_page()
        decline_popups(page)
        try:
            page.goto(UPLOAD, wait_until="domcontentloaded")
            if "/login" in page.url:
                raise SystemExit("  tiktok session expired: refresh the TT_COOKIES secret")
            page.locator("input[type=file]").first.set_input_files(mp4, timeout=60000)
            editor = page.locator("div[contenteditable=true]").first
            # "attached", not visible: a prompt over the form can hide it, and
            # the handlers above only clear prompts when something is clicked.
            editor.wait_for(state="attached", timeout=120000)
            page.wait_for_timeout(3000)
            # The caption box starts with the file name in it.
            editor.scroll_into_view_if_needed()
            editor.click()
            page.keyboard.press("Control+A")
            page.keyboard.press("Backspace")
            # A hashtag opens a suggestion list that would eat the next key,
            # so each one is closed with Escape.
            for line_no, line in enumerate(caption.split("\n")):
                if line_no:
                    page.keyboard.press("Shift+Enter")
                for i, word in enumerate(line.split(" ")):
                    if i:
                        page.keyboard.type(" ")
                    page.keyboard.type(word, delay=5)
                    if word.startswith("#"):
                        page.wait_for_timeout(800)
                        page.keyboard.press("Escape")
            # Post is enabled once TikTok has the whole file.
            post = page.locator("button[data-e2e=post_video_button]")
            post.wait_for(timeout=60000)
            for _ in range(180):
                if post.is_enabled():
                    break
                page.wait_for_timeout(1000)
            post.click()
            # A "Continue to post?" check can appear; take it.
            try:
                page.get_by_role("button", name="Post now").click(timeout=8000)
            except Exception:
                pass
            page.wait_for_url("**/tiktokstudio/content**", timeout=120000)
            print("  posted %s to tiktok" % os.path.basename(mp4))
        except BaseException:
            page.screenshot(path=os.path.join(os.path.dirname(mp4) or ".", "tiktok-fail.png"))
            raise
        finally:
            b.close()


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
