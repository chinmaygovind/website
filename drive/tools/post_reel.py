"""Post a daily's reel to Instagram, as @drive.cgovind.

    python3 drive/tools/post_reel.py daily-26

Runs **on the box**, from the daily-reel Action, after `shoot_daily.py`'s mp4 and
caption have been copied to `drive/static/reels/`. Instagram fetches the video
itself, which is why the file has to be on a public URL first.

**The token is the Drive.cgovind Page token in `/home/ubuntu/data/ig_page_token`**,
the one `/admin/social` reads. It never expires and, unlike the Instagram-login
token this used before, a Meta session reset does not kill it (that took the
reels down on Nov 28 and again Dec 3-7, 2026). It stops working when Meta's
data-access window ends (~2027-03-03): re-mint it as in the DailyDigest notes.

Stdlib only: the box's system python runs this, not a venv.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://graph.facebook.com/v23.0"
IG_USER = "17841467813421899"  # drive.cgovind
REELS = "https://drive.cgovind.com/static/reels/"
HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.environ.get("IG_TOKEN_FILE", "/home/ubuntu/data/ig_page_token")


def call(method, path, **params):
    data = urllib.parse.urlencode(params).encode()
    url = API + path if path.startswith("/") else path
    if method == "GET":
        req = urllib.request.Request(url + "?" + data.decode())
    else:
        req = urllib.request.Request(url, data=data, method="POST")
    # A dev-mode app's hourly request limit came up 21 posts into the backlog;
    # Instagram marks that transient, so wait it out rather than give up.
    for wait in (60, 120, 300, 600, 900, None):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read().decode()
            if wait is None or '"is_transient":true' not in body:
                raise SystemExit("%s %s: %s" % (method, path, body[:500]))
            print("  rate limited, retrying in %ds" % wait)
            time.sleep(wait)


def main():
    slug = sys.argv[1]
    with open(TOKEN_FILE) as f:
        token = f.read().strip()
    with open(os.path.join(os.path.dirname(HERE), "static", "reels", slug + ".txt")) as f:
        caption = f.read()
    me = call("GET", "/" + IG_USER, fields="username", access_token=token)
    print("  posting %s as @%s" % (slug, me["username"]))

    box = call("POST", "/%s/media" % IG_USER, media_type="REELS",
               video_url=REELS + slug + ".mp4", caption=caption, share_to_feed="true",
               access_token=token)["id"]
    # Instagram downloads and transcodes it before it can be published.
    for _ in range(60):
        status = call("GET", "/" + box, fields="status_code,status", access_token=token)
        if status["status_code"] == "FINISHED":
            break
        if status["status_code"] in ("ERROR", "EXPIRED"):
            raise SystemExit("  instagram rejected the video: %s" % status.get("status"))
        time.sleep(10)
    else:
        raise SystemExit("  instagram still processing after 10 minutes")
    post = call("POST", "/%s/media_publish" % IG_USER, creation_id=box,
                access_token=token)
    link = call("GET", "/" + post["id"], fields="permalink", access_token=token)
    print("  posted: %s" % link.get("permalink"))
    # What `wr_queue.posted_already` looks for, so a re-run never posts it twice.
    with open(os.path.join(os.path.dirname(HERE), "static", "reels", slug + ".posted"), "w") as f:
        f.write(link.get("permalink") or "")
    if not slug.startswith("daily-"):
        return
    # Where `shoot_daily.next_up` resumes. Never backwards, so re-posting an old
    # one by hand does not send the queue round again.
    mark = os.path.join(os.path.dirname(HERE), "static", "reels", "last-posted.txt")
    try:
        with open(mark) as f:
            last = int(f.read().strip() or 0)
    except FileNotFoundError:
        last = 0
    with open(mark, "w") as f:
        f.write(str(max(last, int(slug.rsplit("-", 1)[1]))))


if __name__ == "__main__":
    main()
