"""Upload a reel to YouTube as a Short on @drive.cgovind.

    python3 drive/tools/post_youtube.py daily-62

Runs **on the box**, beside `post_reel.py`, on the mp4 and caption already in
`drive/static/reels/`. Needs YT_CLIENT_ID, YT_CLIENT_SECRET and
YT_REFRESH_TOKEN in the environment (GitHub secrets, minted once by
`~/Scripts/Drive/yt_auth.py`). A Google refresh token does not rotate, so
unlike Instagram's nothing is written back.

Uploads ask for public, but until the Cloud project ("Drive Reels",
decent-answer-516223-j0) passes YouTube's API audit, YouTube locks every
API upload to private. Asking for public now means nothing changes here when
the audit lands.

Writes `<slug>.yt` holding the video URL, so a re-run never uploads it twice.
Stdlib only: the box's system python runs this, not a venv.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

REELS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "reels")


def access_token():
    body = urllib.parse.urlencode({
        "client_id": os.environ["YT_CLIENT_ID"],
        "client_secret": os.environ["YT_CLIENT_SECRET"],
        "refresh_token": os.environ["YT_REFRESH_TOKEN"],
        "grant_type": "refresh_token"}).encode()
    return json.load(urllib.request.urlopen("https://oauth2.googleapis.com/token", body))["access_token"]


def metadata(caption):
    """First line is the title (YouTube caps it at 100), the whole caption the description."""
    title = caption.split("\n", 1)[0].strip()
    tag = " #Shorts"
    if len(title) + len(tag) > 100:
        title = title[:100 - len(tag) - 1].rstrip() + "…"
    # Tags weigh little on YouTube (title and description do the work), but
    # they are free: the caption's own hashtags plus what someone would search.
    tags = [w[1:] for w in caption.split() if w.startswith("#") and w[1:2].isalpha()]
    tags += ["racing game", "browser game", "free online racing game", "drive cgovind"]
    return {
        "snippet": {"title": title + tag, "description": caption, "categoryId": "20", "tags": tags},
        "status": {"privacyStatus": "public", "selfDeclaredMadeForKids": False},
    }


def main():
    slug = sys.argv[1]
    mark = os.path.join(REELS, slug + ".yt")
    if os.path.exists(mark):
        print("  %s already on youtube" % slug)
        return
    with open(os.path.join(REELS, slug + ".txt")) as f:
        meta = metadata(f.read())
    with open(os.path.join(REELS, slug + ".mp4"), "rb") as f:
        video = f.read()
    auth = {"Authorization": "Bearer " + access_token()}

    start = urllib.request.Request(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        data=json.dumps(meta).encode(), method="POST",
        headers={**auth, "Content-Type": "application/json; charset=UTF-8",
                 "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": str(len(video))})
    where = urllib.request.urlopen(start).headers["Location"]
    put = urllib.request.Request(where, data=video, method="PUT",
                                 headers={**auth, "Content-Type": "video/mp4"})
    got = json.load(urllib.request.urlopen(put, timeout=600))
    url = "https://youtube.com/shorts/" + got["id"]
    print("  uploaded %s to %s: %s (%s)" % (slug, got["snippet"].get("channelTitle"), url,
                                         got["status"]["privacyStatus"]))
    with open(mark, "w") as f:
        f.write(url)


if __name__ == "__main__":
    assert metadata("a" * 200)["snippet"]["title"].endswith("… #Shorts")
    assert len(metadata("a" * 200)["snippet"]["title"]) == 100
    assert metadata("Daily #1 record\n\nmore")["snippet"]["title"] == "Daily #1 record #Shorts"
    assert metadata("x\n\n#racinggame #gaming")["snippet"]["tags"][:2] == ["racinggame", "gaming"]
    try:
        main()
    except urllib.error.HTTPError as e:
        raise SystemExit("  youtube said %d: %s" % (e.code, e.read().decode(errors="replace")[:500]))
