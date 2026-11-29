"""Send a reel to @drive.cgovind's TikTok inbox as a draft.

    python3 drive/tools/post_tiktok.py daily-62

Runs **on the box**, beside `post_reel.py` and `post_youtube.py`, on the mp4
already in `drive/static/reels/`. Needs TT_CLIENT_KEY and TT_CLIENT_SECRET in
the environment (GitHub secrets for the "Drive Reels" TikTok app's sandbox).

**It lands as a draft, not a post.** The app is unaudited, and TikTok only lets
an unaudited app either post privately or drop a video in the creator's inbox;
the inbox is the one that ends public. TikTok notifies the phone, and posting is
a couple of taps there. An inbox upload carries no caption - TikTok's API has
nowhere to put one - so the caption is printed here and is in `<slug>.txt`.

**The token lives in `/home/ubuntu/data/tiktok_token.json`**, Instagram's
pattern: an access token lasts a day and the refresh token a year, and every
refresh can hand back a new refresh token, which an Action cannot write to its
own secrets. Minted once by `~/Scripts/Drive/tt_auth.py`.

Writes `<slug>.tt` so a re-run never sends it twice.
Stdlib only: the box's system python runs this, not a venv.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "https://open.tiktokapis.com/v2"
REELS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "reels")
TOKEN_FILE = os.environ.get("TT_TOKEN_FILE", "/home/ubuntu/data/tiktok_token.json")
MB = 1024 * 1024


def access_token():
    with open(TOKEN_FILE) as f:
        refresh = json.load(f)["refresh_token"]
    body = urllib.parse.urlencode({
        "client_key": os.environ["TT_CLIENT_KEY"],
        "client_secret": os.environ["TT_CLIENT_SECRET"],
        "grant_type": "refresh_token", "refresh_token": refresh}).encode()
    got = json.load(urllib.request.urlopen(urllib.request.Request(
        API + "/oauth/token/", data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"})))
    if "access_token" not in got:
        raise SystemExit("  tiktok refused the refresh token: %s" % got)
    tmp = TOKEN_FILE + ".new"
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(got, f)
    os.replace(tmp, TOKEN_FILE)
    return got["access_token"]


def chunks(size):
    """TikTok's rule: chunks of 5-64MB, the last one taking the remainder (up to
    128MB); a video under one chunk goes whole. Returns (chunk_size, count)."""
    chunk = min(size, 64 * MB)
    return chunk, size // chunk


def main():
    slug = sys.argv[1]
    mark = os.path.join(REELS, slug + ".tt")
    if os.path.exists(mark):
        print("  %s already sent to tiktok" % slug)
        return
    with open(os.path.join(REELS, slug + ".mp4"), "rb") as f:
        video = f.read()
    size = len(video)
    chunk, count = chunks(size)
    auth = {"Authorization": "Bearer " + access_token(),
            "Content-Type": "application/json; charset=UTF-8"}
    init = json.load(urllib.request.urlopen(urllib.request.Request(
        API + "/post/publish/inbox/video/init/", headers=auth, method="POST",
        data=json.dumps({"source_info": {"source": "FILE_UPLOAD", "video_size": size,
                                         "chunk_size": chunk, "total_chunk_count": count}}).encode())))
    if init.get("error", {}).get("code") not in (None, "ok"):
        raise SystemExit("  tiktok init failed: %s" % init["error"])
    url = init["data"]["upload_url"]
    for i in range(count):
        start = i * chunk
        end = size if i == count - 1 else start + chunk
        urllib.request.urlopen(urllib.request.Request(
            url, data=video[start:end], method="PUT",
            headers={"Content-Type": "video/mp4",
                     "Content-Range": "bytes %d-%d/%d" % (start, end - 1, size)}), timeout=600)
    print("  sent %s to the tiktok inbox (%s)" % (slug, init["data"]["publish_id"]))
    with open(mark, "w") as f:
        f.write(init["data"]["publish_id"])


if __name__ == "__main__":
    assert chunks(9 * MB) == (9 * MB, 1)
    assert chunks(76 * MB) == (64 * MB, 1)
    assert chunks(140 * MB) == (64 * MB, 2)
    try:
        main()
    except urllib.error.HTTPError as e:
        raise SystemExit("  tiktok said %d: %s" % (e.code, e.read().decode(errors="replace")[:500]))
