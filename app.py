"""Personal website server.

Serves the static site under ``site/`` (``site/index.html`` is the landing page)
and redirects ``/conductor``, ``/ers`` and ``/kot`` to the game subdomains. Also hosts
``/accounts`` and ``/admin``, the only things on this domain that are not static:
the shared profile for the four games and Chinmay's console, both in the
``accounts`` package and registered at the bottom of this file.

``serve()`` re-implements GitHub Pages' directory-index behaviour - ``/foo/``
serves ``site/foo/index.html``, and ``/foo`` redirects to ``/foo/`` so relative
links keep working - because the tree was authored for Pages and Flask does
neither out of the box. **That redirect is a 302 where Pages sends a 301**, and
it should stay one: a path that is a directory today can be a bare file
tomorrow, and a 301 somebody's browser has already cached is not retractable.

**The coursework pages under ``site/ese2100/`` are what exercises it.** For a
while nothing did: August 2026 deleted the whole unlinked tree (``home/``,
``wii/``, ``channels/``, ``games/``, ``projects/``) and left ``site/index.html``
as the only ``index.html`` on disk, and the branch was kept anyway because it is
ten lines and it is what makes the next ``site/foo/index.html`` simply work.
``/ese2100/``, ``/ese2100/cobweb/`` and ``/ese2100/bifurcations/`` are that next
page, three times over, and they needed no server change at all.
"""

import base64
import hmac
import json
import os
import re
import subprocess
import sys
import threading
import time
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

import accounts
import flask
from dotenv import load_dotenv
from flask import Flask, redirect, request, send_from_directory, abort, session
from werkzeug.utils import safe_join

# In production systemd passes the box's .env in through EnvironmentFile, so
# this does nothing there. Locally it is the only way the accounts pages find a
# database, and the four games all load it the same way.
load_dotenv()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.join(BASE_DIR, "site")

# Where the Wii channel / the /conductor endpoint sends visitors. Conductor runs
# as its own service (the ``ttr/`` git submodule, still named that on disk); set
# CONDUCTOR_URL to wherever it is reachable. TTR_URL is the old name for the same
# thing and is still read, because it is what the prod box's .env says and the
# deploy never touches that file - see CLAUDE.md.
CONDUCTOR_URL = os.environ.get(
    "CONDUCTOR_URL", os.environ.get("TTR_URL", "https://conductor.cgovind.com")
)

# Where /ers redirects. Egyptian Rat Screw runs as its own service (website/ers),
# like TTR; point this at wherever it is reachable.
ERS_URL = os.environ.get("ERS_URL", "https://ers.cgovind.com")

# Where /kot redirects. King of Tokyo runs as its own service (website/kot),
# like TTR and ERS; point this at wherever it is reachable.
KOT_URL = os.environ.get("KOT_URL", "https://kot.cgovind.com")

# Where /drive redirects. Drive runs as its own service (website/drive), like the
# other three; point this at wherever it is reachable.
DRIVE_URL = os.environ.get("DRIVE_URL", "https://drive.cgovind.com")

# Where /gto redirects. The poker trainer, its own service (website/gto). Unlike
# the four games it is plain synchronous gunicorn, since nothing about it is
# pushed to the browser.
GTO_URL = os.environ.get("GTO_URL", "https://gto.cgovind.com")

# **This server proxies no model API.** The two proxies below exist because
# Duolingo and Spotify need a key kept off the client; a model endpoint behind
# `-w 2` sync workers is a different thing entirely - unmetered spending on this
# box's account, and a 30s call two requests from holding every worker. If one
# is ever wanted here it needs a session, a per-account budget and a pinned
# request shape, never a pass-through of the caller's body.

app = Flask(__name__)


# Chinmay's live Duolingo streak for the landing page's "fast facts". Duolingo's
# user API sends no CORS headers, so the browser can't read it directly; this
# same-origin proxy fetches it server-side and caches it (the streak ticks at
# most once a day, so an hour of staleness is fine and spares Duolingo the load).
DUOLINGO_USERNAME = "ChinmayGov"
DUOLINGO_API_URL = "https://www.duolingo.com/2017-06-30/users?username=" + DUOLINGO_USERNAME
DUOLINGO_CACHE_TTL = 3600  # seconds
_duolingo_cache = {"streak": None, "fetched_at": 0.0}


@app.route("/api/duolingo-streak")
def duolingo_streak():
    """Return Chinmay's current Duolingo streak (see the note by the constants)."""
    now = time.time()
    if (
        _duolingo_cache["streak"] is not None
        and now - _duolingo_cache["fetched_at"] < DUOLINGO_CACHE_TTL
    ):
        return {"streak": _duolingo_cache["streak"]}

    req = urlrequest.Request(
        DUOLINGO_API_URL,
        headers={"User-Agent": "Mozilla/5.0 (cgovind.com fast-facts)"},
    )
    try:
        with urlrequest.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read())
        streak = int(data["users"][0]["streak"])
    except (urlerror.URLError, KeyError, IndexError, ValueError, TypeError, TimeoutError):
        # Serve the last good value if we have one; otherwise let the page keep
        # its built-in fallback number.
        if _duolingo_cache["streak"] is not None:
            return {"streak": _duolingo_cache["streak"], "stale": True}
        return {"streak": None}, 502

    _duolingo_cache["streak"] = streak
    _duolingo_cache["fetched_at"] = now
    return {"streak": streak}


# Every commit Chinmay has ever pushed to a public repo, for the same "fast
# facts" list. GitHub's commit *search* is the only endpoint that answers this in
# one call - the REST API can only list commits per repository, which would be 35
# calls and still miss forks. The catch is that search is limited to **10 requests
# a minute for anonymous callers**, shared by everyone behind this box's IP, so the
# hourly cache is not politeness here, it is the thing that keeps the endpoint
# working. Search also only indexes **public** repos, which is why the line on the
# page says so rather than claiming a total it cannot see. Setting GITHUB_TOKEN in
# .env raises the limit to 30/min; it is not needed and nothing breaks without it.
GITHUB_USERNAME = "chinmaygovind"
GITHUB_CACHE_TTL = 3600  # seconds
_github_cache = {"commits": None, "fetched_at": 0.0}


@app.route("/api/github-commits")
def github_commits():
    """Return Chinmay's all-time public commit count (see the note above)."""
    now = time.time()
    if (
        _github_cache["commits"] is not None
        and now - _github_cache["fetched_at"] < GITHUB_CACHE_TTL
    ):
        return {"commits": _github_cache["commits"]}

    query = "author:%s" % GITHUB_USERNAME
    url = "https://api.github.com/search/commits?per_page=1&q=" + urlparse.quote(query)
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "cgovind.com fast-facts",
    }
    token = os.environ.get("GITHUB_TOKEN", "")
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        with urlrequest.urlopen(urlrequest.Request(url, headers=headers), timeout=5) as resp:
            data = json.loads(resp.read())
        commits = int(data["total_count"])
    except (urlerror.URLError, KeyError, ValueError, TypeError, TimeoutError):
        # A rate-limited minute or a flaky search index shouldn't blank the line;
        # serve the last good count, or let the page keep the number in its markup.
        if _github_cache["commits"] is not None:
            return {"commits": _github_cache["commits"], "stale": True}
        return {"commits": None}, 502

    _github_cache["commits"] = commits
    _github_cache["fetched_at"] = now
    return {"commits": commits}


# What the settings popup's "about" panel reads. Four of its rows are facts only
# the server knows - which commit is deployed, when it was committed, how big the
# static tree is, and how long this process has been up - and the page has no
# build step to bake any of them in at deploy time, so it asks.
#
# **Everything here is measured once and cached for the life of the process**,
# which is exactly right for all four: the checkout cannot change under a running
# gunicorn (the deploy resets the tree and *then* restarts the service), and the
# start time is by definition fixed. So this shells out to git twice on the first
# request of a boot and never again. `started` is the one field recomputed per
# request, since the whole point of it is that it counts up.
#
# It fails to an empty dict rather than a 500: the box has a full checkout (the
# deploy does `git reset --hard`), but a plain `pip install` copy or a source
# tarball has no `.git`, and a settings panel is not worth taking a page down
# for. The client hides any row whose value is missing.
_APP_STARTED = time.time()
_version_cache = None


def _git(*args):
    """One `git` call in the repo, or "" if git or the checkout is unavailable."""
    try:
        out = subprocess.run(
            ["git", "-C", BASE_DIR, *args],
            capture_output=True, text=True, timeout=5,
        )
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


@app.route("/api/version")
def version():
    """Deployed commit, its date, the size of site/, and this process's uptime."""
    global _version_cache
    if _version_cache is None:
        # os.walk over site/ is ~600MB of media but only ever stats it, never
        # reads it. Still, it is the reason this whole dict is cached rather
        # than the git calls alone.
        total = 0
        for root, _dirs, files in os.walk(SITE_DIR):
            for name in files:
                try:
                    total += os.path.getsize(os.path.join(root, name))
                except OSError:
                    pass
        _version_cache = {
            "commit": _git("rev-parse", "--short", "HEAD"),
            "commits": _git("rev-list", "--count", "HEAD"),
            "committed": _git("log", "-1", "--format=%cI"),
            "bytes": total,
            "runtime": "Python %d.%d · Flask %s" % (
                sys.version_info[0], sys.version_info[1],
                getattr(flask, "__version__", "?"),
            ),
        }
    return dict(_version_cache, uptime=int(time.time() - _APP_STARTED))


# Steps walked today, for the same "fast facts" list. **Nothing here fetches
# anything** - Apple Health is on-device only and iCloud health sync is
# end-to-end encrypted, so no server can ever ask Apple for this. The data flows
# the other way: an hourly iOS Shortcuts automation on Chinmay's phone POSTs the
# number here, and this endpoint only ever repeats back what it was last told.
#
# Two consequences worth knowing before changing any of it:
#
# * **It is stored on disk, not in memory.** The website runs `gunicorn -w 2`,
#   so the worker that receives the POST is usually not the worker answering the
#   next GET; an in-process variable would make the number appear and disappear
#   depending on which worker you landed on. Same reason the Spotify refresh
#   token is a file. The write is a temp-file rename so a reader never catches a
#   half-written file.
# * **A stale number is worse than no number**, because "steps today" reading
#   yesterday's total is simply false. So the GET reports how old the reading is
#   and the page *hides the line entirely* past STEPS_MAX_AGE rather than
#   showing a stale count. Phone off, out of signal, automation disabled - the
#   row quietly vanishes and comes back on its own. That is also why the row is
#   `hidden` in the markup instead of carrying a placeholder number: every other
#   fast fact can fall back to a hardcoded value that stays true, and this one
#   cannot.
#
# The POST is authenticated by a shared secret in the box .env (STEPS_SECRET),
# compared with hmac.compare_digest. Without it set, the endpoint refuses every
# write - it must never be the case that a missing config turns into an open
# "write anything to Chinmay's website" endpoint.
STEPS_FILE = os.path.join(BASE_DIR, "instance", "steps.json")
STEPS_MAX_AGE = 3 * 3600  # seconds; hourly automation, with slack for a missed run
STEPS_MAX = 500000  # a plausibility ceiling; the world record day is ~350k


def _steps_read():
    try:
        with open(STEPS_FILE) as f:
            data = json.load(f)
        return int(data["steps"]), float(data["at"])
    except (OSError, ValueError, TypeError, KeyError):
        return None, 0.0


def _steps_write(steps, at):
    """Atomically replace the stored reading (see the note about -w 2)."""
    tmp = STEPS_FILE + ".tmp"
    os.makedirs(os.path.dirname(STEPS_FILE), exist_ok=True)
    with open(tmp, "w") as f:
        json.dump({"steps": steps, "at": at}, f)
    os.replace(tmp, STEPS_FILE)


@app.route("/api/steps", methods=["GET", "POST"])
def steps():
    """GET the last reported step count; POST a new one from the phone."""
    if request.method == "GET":
        steps_value, at = _steps_read()
        if steps_value is None:
            return {"steps": None}
        age = time.time() - at
        return {"steps": steps_value, "age": int(age), "fresh": age < STEPS_MAX_AGE}

    secret = os.environ.get("STEPS_SECRET", "")
    if not secret:
        return {"error": "not configured"}, 503
    body = request.get_json(silent=True) or {}
    given = body.get("secret", "")
    if not isinstance(given, str) or not hmac.compare_digest(given, secret):
        return {"error": "nope"}, 403
    try:
        steps_value = int(body["steps"])
    except (KeyError, ValueError, TypeError):
        return {"error": "steps must be a number"}, 400
    if not 0 <= steps_value <= STEPS_MAX:
        return {"error": "steps out of range"}, 400

    _steps_write(steps_value, time.time())
    return {"ok": True, "steps": steps_value}


# A phone as a presentation clicker for the CIS 5810 deck. The phone page
# (site/cis5810/final-presentation/remote/) POSTs {"cmd": "next"|"prev"|"play"|"cam1".."cam5"} (play/cam go to the live demo); the deck,
# opened with ?remote=<room>, polls this, acts on each new `seq`, and POSTs back
# {"slide", "step", "steps"} so the phone can show where the talk is.
# On disk for the same reason as steps.json: two gunicorn workers.
# The room name is the only key, so it must be long and random; a stranger who
# guessed one could only press next. New rooms are capped so the endpoint
# cannot fill the disk.
CLICKER_DIR = os.path.join(BASE_DIR, "instance", "clicker")
CLICKER_ROOM = re.compile(r"[A-Za-z0-9]{10,32}")
CLICKER_MAX_ROOMS = 200


@app.route("/api/clicker/<room>", methods=["GET", "POST"])
def clicker(room):
    if not CLICKER_ROOM.fullmatch(room):
        abort(404)
    path = os.path.join(CLICKER_DIR, room + ".json")
    try:
        with open(path) as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {"seq": 0, "cmd": None, "slide": None, "step": None, "steps": None}
    if request.method == "GET":
        return state, 200, {"Cache-Control": "no-store"}

    body = request.get_json(silent=True) or {}
    pos = [body.get(k) for k in ("slide", "step", "steps")]
    if body.get("cmd") in ("next", "prev", "play", "cam1", "cam2", "cam3", "cam4", "cam5"):
        state.update(seq=state["seq"] + 1, cmd=body["cmd"])
    elif all(type(v) is int and 0 <= v <= 100 for v in pos):
        state.update(slide=pos[0], step=pos[1], steps=pos[2])
    else:
        return {"error": "send cmd next/prev/play/cam1-5, or slide, step and steps"}, 400
    os.makedirs(CLICKER_DIR, exist_ok=True)
    if not os.path.exists(path) and len(os.listdir(CLICKER_DIR)) >= CLICKER_MAX_ROOMS:
        return {"error": "too many rooms"}, 503
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, path)
    return state


# Party buzzer (buzzer.cgovind.com 302s to /buzzer/). Guests type a name and
# buzz once per round; the admin sees the order and resets. On disk, under a
# flock, for the same two-workers reason as the clicker.
BUZZER_FILE = os.path.join(BASE_DIR, "instance", "buzzer.json")


def _buzzer_admin():
    if not accounts_enabled:
        return False
    from accounts.admin import admin_user
    return admin_user() is not None


@app.route("/api/buzzer", methods=["GET", "POST"])
@app.route("/api/buzzer/reset", methods=["POST"], endpoint="buzzer_reset")
def buzzer():
    import fcntl
    is_admin = _buzzer_admin()
    if request.path.endswith("/reset") and not is_admin:
        abort(404)
    os.makedirs(os.path.dirname(BUZZER_FILE), exist_ok=True)
    with open(BUZZER_FILE, "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try:
            state = json.load(f)
        except ValueError:
            state = {"round": 1, "buzzes": []}
        if request.method == "POST":
            body = request.get_json(silent=True) or {}
            if request.path.endswith("/reset"):
                state = {"round": state["round"] + 1, "buzzes": []}
            else:
                pid, name = str(body.get("id", ""))[:40], str(body.get("name", "")).strip()[:30]
                if not pid or not name:
                    return {"error": "id and name"}, 400
                if body.get("round") == state["round"] and len(state["buzzes"]) < 200 \
                        and all(b["id"] != pid for b in state["buzzes"]):
                    state["buzzes"].append({"id": pid, "name": name, "t": time.time()})
            f.seek(0)
            f.truncate()
            json.dump(state, f)
    out = {"round": state["round"], "admin": is_admin,
           "order": [b["id"] for b in state["buzzes"]]}
    if is_admin:
        t0 = state["buzzes"][0]["t"] if state["buzzes"] else 0
        out["buzzes"] = [{"name": b["name"], "dt": round(b["t"] - t0, 3)} for b in state["buzzes"]]
    return out, 200, {"Cache-Control": "no-store"}


# Chinmay's own Spotify account (recently played + top artists) for the landing
# page's music popup, shown to every visitor. Since it's one account read-only,
# auth happens once: visit /api/spotify/login (logged in as chinmay), approve
# the scopes, and the refresh token is cached to instance/spotify_refresh_token.txt.
# Set SPOTIFY_REFRESH_TOKEN in .env instead (e.g. in prod) to skip that file.
#
# The website service runs gunicorn -w 2 (two worker processes), so the refresh
# token can't be cached in memory across a rotation -- if worker A refreshes and
# Spotify rotates the token, worker B must see the new one on its very next
# refresh, or it'll keep retrying a dead token forever. So the cache file (or
# the static env var, if no file exists yet) is re-read on every refresh instead
# of trusting an in-process copy; only the short-lived access token is cached
# per-worker.
SPOTIFY_CLIENT_ID = os.environ.get("SPOTIFY_CLIENT_ID", "")
SPOTIFY_CLIENT_SECRET = os.environ.get("SPOTIFY_CLIENT_SECRET", "")
SPOTIFY_REDIRECT_URI = os.environ.get(
    "SPOTIFY_REDIRECT_URI", "http://localhost:5002/api/spotify/callback"
)
SPOTIFY_SCOPES = "user-read-recently-played user-top-read"
SPOTIFY_AUTHORIZE_URL = "https://accounts.spotify.com/authorize"
SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token"
SPOTIFY_API_BASE = "https://api.spotify.com/v1"
SPOTIFY_TOKEN_CACHE_FILE = os.path.join(BASE_DIR, "instance", "spotify_refresh_token.txt")
SPOTIFY_DATA_CACHE_TTL = 300  # seconds
# Spotify may invalidate a refresh token that's gone unused for ~180 days.
# Exercising it daily -- even with zero site visitors -- keeps it well inside
# that window indefinitely.
SPOTIFY_KEEPALIVE_INTERVAL = 24 * 3600  # seconds

_spotify = {"access_token": None, "expires_at": 0.0}
_spotify_data_cache = {
    "recent": None, "recent_at": 0.0,
    "top_artists": None, "top_artists_at": 0.0,
}


def _spotify_current_refresh_token():
    """The freshest known refresh token: the on-disk cache (shared across
    gunicorn's worker processes) if present, else the static env value."""
    try:
        with open(SPOTIFY_TOKEN_CACHE_FILE) as f:
            token = f.read().strip()
        if token:
            return token
    except OSError:
        pass
    return os.environ.get("SPOTIFY_REFRESH_TOKEN", "")


def _spotify_save_refresh_token(token):
    try:
        os.makedirs(os.path.dirname(SPOTIFY_TOKEN_CACHE_FILE), exist_ok=True)
        with open(SPOTIFY_TOKEN_CACHE_FILE, "w") as f:
            f.write(token)
    except OSError:
        pass


def _spotify_token_request(data):
    body = urlparse.urlencode(data).encode()
    creds = base64.b64encode(
        (SPOTIFY_CLIENT_ID + ":" + SPOTIFY_CLIENT_SECRET).encode()
    ).decode()
    req = urlrequest.Request(
        SPOTIFY_TOKEN_URL,
        data=body,
        headers={
            "Authorization": "Basic " + creds,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    with urlrequest.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


def _spotify_access_token():
    """Return a live access token, refreshing it if needed. None if unconfigured/failed."""
    if not SPOTIFY_CLIENT_ID or not SPOTIFY_CLIENT_SECRET:
        return None
    now = time.time()
    if _spotify["access_token"] and now < _spotify["expires_at"]:
        return _spotify["access_token"]
    refresh_token = _spotify_current_refresh_token()
    if not refresh_token:
        return None
    try:
        data = _spotify_token_request(
            {"grant_type": "refresh_token", "refresh_token": refresh_token}
        )
    except (urlerror.URLError, ValueError):
        return None
    _spotify["access_token"] = data.get("access_token")
    _spotify["expires_at"] = now + int(data.get("expires_in", 3600)) - 30
    if data.get("refresh_token"):
        _spotify_save_refresh_token(data["refresh_token"])
    return _spotify["access_token"]


def _spotify_keepalive_loop():
    while True:
        time.sleep(SPOTIFY_KEEPALIVE_INTERVAL)
        _spotify_access_token()


if SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET:
    threading.Thread(target=_spotify_keepalive_loop, daemon=True).start()


def _spotify_api_get(path, token):
    req = urlrequest.Request(
        SPOTIFY_API_BASE + path, headers={"Authorization": "Bearer " + token}
    )
    with urlrequest.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


@app.route("/api/spotify/login")
def spotify_login():
    """One-time OAuth kickoff. Visit this logged in as chinmay to authorize."""
    if not SPOTIFY_CLIENT_ID:
        return {"error": "Spotify client id not configured on the server."}, 503
    params = urlparse.urlencode({
        "client_id": SPOTIFY_CLIENT_ID,
        "response_type": "code",
        "redirect_uri": SPOTIFY_REDIRECT_URI,
        "scope": SPOTIFY_SCOPES,
        "show_dialog": "true",
    })
    return redirect(SPOTIFY_AUTHORIZE_URL + "?" + params, code=302)


@app.route("/api/spotify/callback")
def spotify_callback():
    """Spotify redirects here with a code after the user approves the scopes."""
    error = request.args.get("error")
    if error:
        return "Spotify authorization failed: " + error, 400
    code = request.args.get("code")
    if not code:
        return "Missing code.", 400
    try:
        data = _spotify_token_request({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": SPOTIFY_REDIRECT_URI,
        })
    except urlerror.URLError:
        return "Could not reach Spotify.", 502
    refresh_token = data.get("refresh_token")
    if not refresh_token:
        return "No refresh token in Spotify's response.", 502
    _spotify_save_refresh_token(refresh_token)
    _spotify["access_token"] = data.get("access_token")
    _spotify["expires_at"] = time.time() + int(data.get("expires_in", 3600)) - 30
    return "Spotify connected! You can close this tab."


@app.route("/api/spotify/recent")
def spotify_recent():
    now = time.time()
    if (
        _spotify_data_cache["recent"] is not None
        and now - _spotify_data_cache["recent_at"] < SPOTIFY_DATA_CACHE_TTL
    ):
        return {"tracks": _spotify_data_cache["recent"]}

    token = _spotify_access_token()
    if not token:
        return {"tracks": None}, 503
    try:
        data = _spotify_api_get("/me/player/recently-played?limit=10", token)
        tracks = []
        seen = set()
        for item in data.get("items", []):
            track = item.get("track") or {}
            track_id = track.get("id")
            if track_id:
                if track_id in seen:
                    continue
                seen.add(track_id)
            images = (track.get("album") or {}).get("images") or []
            tracks.append({
                "name": track.get("name"),
                "artist": ", ".join(a["name"] for a in track.get("artists", [])),
                "image": images[-1]["url"] if images else None,
                "url": (track.get("external_urls") or {}).get("spotify"),
                "played_at": item.get("played_at"),
            })
    except (urlerror.URLError, KeyError, ValueError, TypeError):
        if _spotify_data_cache["recent"] is not None:
            return {"tracks": _spotify_data_cache["recent"], "stale": True}
        return {"tracks": None}, 502

    _spotify_data_cache["recent"] = tracks
    _spotify_data_cache["recent_at"] = now
    return {"tracks": tracks}


@app.route("/api/spotify/top-artists")
def spotify_top_artists():
    now = time.time()
    if (
        _spotify_data_cache["top_artists"] is not None
        and now - _spotify_data_cache["top_artists_at"] < SPOTIFY_DATA_CACHE_TTL
    ):
        return {"artists": _spotify_data_cache["top_artists"]}

    token = _spotify_access_token()
    if not token:
        return {"artists": None}, 503
    try:
        data = _spotify_api_get("/me/top/artists?limit=5&time_range=short_term", token)
        artists = []
        for a in data.get("items", []):
            images = a.get("images") or []
            artists.append({
                "name": a.get("name"),
                "image": images[-1]["url"] if images else None,
                "url": (a.get("external_urls") or {}).get("spotify"),
            })
    except (urlerror.URLError, KeyError, ValueError, TypeError):
        if _spotify_data_cache["top_artists"] is not None:
            return {"artists": _spotify_data_cache["top_artists"], "stale": True}
        return {"artists": None}, 502

    _spotify_data_cache["top_artists"] = artists
    _spotify_data_cache["top_artists_at"] = now
    return {"artists": artists}


@app.route("/conductor")
@app.route("/conductor/")
@app.route("/ttr")
@app.route("/ttr/")
def conductor():
    """Hand off to the Conductor service.

    ``/ttr`` is kept because it is the address the Wii channel and a year of
    shared links use. It is the same 302, not a 301: the target moved once
    already and a cached 301 cannot be taken back.
    """
    return redirect(CONDUCTOR_URL, code=302)


@app.route("/ers")
@app.route("/ers/")
def ers():
    """Hand off to the Egyptian Rat Screw service."""
    return redirect(ERS_URL, code=302)


@app.route("/kot")
@app.route("/kot/")
def kot():
    """Hand off to the King of Tokyo service."""
    return redirect(KOT_URL, code=302)


@app.route("/drive")
@app.route("/drive/")
def drive():
    """Hand off to the Drive service."""
    return redirect(DRIVE_URL, code=302)


@app.route("/gto")
@app.route("/gto/")
def gto():
    """Hand off to the poker trainer."""
    return redirect(GTO_URL, code=302)


# `/cobweb` was where the cobweb page lived before there was a second one. It
# moved under `/ese2100/` in September 2026 so the coursework pages share a
# parent, and this keeps the old address working because it had already been
# handed to people. A 301 rather than a 302: the new URL is the canonical one and
# there is no plan to move it back, so a browser may remember the answer.
#
# It cannot be done by putting a file at `site/cobweb/index.html` - a static tree
# has no way to say "301" - and it has to be a route rather than a rule in nginx,
# because nginx config on the box is applied by hand and would not survive a
# rebuild of it. `serve()` never sees the path: Werkzeug prefers this rule over
# the `/<path:path>` catch-all for the same reason `/accounts/…` wins.
@app.route("/cobweb")
@app.route("/cobweb/")
def cobweb():
    """The cobweb page's old address, before the coursework pages had a parent."""
    return redirect("/ese2100/cobweb/", code=301)


# Course directories are named with no dash (`/cis1600/`), and CIS 4810 is filed
# under its cross-listed 5810. The old spellings had been handed out - the
# Secret Santa emails link `/cis-1600/...` - so they 301 to the new home, path
# and query kept. 301 for the same reason as `/cobweb`: the new address is
# canonical and is not moving back.
OLD_COURSE_DIRS = {"cis-1600": "cis1600", "cis4810": "cis5810"}


@app.route('/<any("cis-1600", "cis4810"):old>', defaults={"rest": ""}, strict_slashes=False)
@app.route('/<any("cis-1600", "cis4810"):old>/<path:rest>')
def old_course_dir(old, rest):
    """A course directory's previous name."""
    target = "/%s/%s" % (OLD_COURSE_DIRS[old], rest)
    if request.query_string:
        target += "?" + request.query_string.decode()
    return redirect(target, code=301)


# **The fonts are the one thing here worth caching hard, and not caching them
# was visible.** Flask's default for a static file is `Cache-Control: no-cache`,
# which does not mean "do not store" - it means "revalidate every time" - so a
# returning visitor still paid a network round trip to be told the font had not
# changed. Every page on this domain is set in that font and blocks on it, so
# that round trip was the flash of Comic Sans people saw on *every* load, not
# just their first. `/accounts` shares the same file (`/fonts/…`), so this fixes
# both.
#
# A year is safe because the file is immutable in practice - it is a font, it has
# not changed since it was added, and nothing generates it. **If it is ever
# replaced, change its filename**, because for a year the old one is all anybody
# who has been here will use. Everything else keeps the revalidating default:
# `index.html` in particular must never be cached like this, or an edit would
# take a year to reach the people who visit most.
FONT_MAX_AGE = 31536000  # one year, in seconds


def _max_age(path):
    """How long the browser may keep this file without asking again."""
    return FONT_MAX_AGE if path.startswith("fonts/") else None


# Static pages only a logged-in account may open: the shared session cookie
# `/accounts/login` sets. The prefix covers the page and every file under it
# (the study guide's lecture-slide images), and the bare directory too. A
# checkout without DATABASE_URL has no login page, so these 302 to a 404 there:
# that is the gate failing closed, not a bug.
LOGIN_REQUIRED = ("cis5810/midterm2/", "cis5800/final/", "ese2100/final/")


def _login_required(path):
    return (path.rstrip("/") + "/").startswith(LOGIN_REQUIRED)


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve(path):
    """Serve a static file, or a directory's index.html (GitHub Pages style)."""
    target = safe_join(SITE_DIR, path)
    if target is None:  # path traversal attempt
        abort(404)

    if _login_required(path) and not session.get("user_id"):
        return redirect("/accounts/signin?" + urlparse.urlencode({"next": request.full_path.rstrip("?")}))

    if os.path.isdir(target):
        # Keep relative links correct: /projects/astro -> /projects/astro/
        if path and not path.endswith("/"):
            return redirect("/" + path + "/")
        index = safe_join(SITE_DIR, path, "index.html")
        if index and os.path.isfile(index):
            return send_from_directory(SITE_DIR, os.path.relpath(index, SITE_DIR))
        abort(404)

    if os.path.isfile(target):
        return send_from_directory(SITE_DIR, path, max_age=_max_age(path))

    abort(404)


@app.errorhandler(404)
def not_found(_e):
    """Fall back to the custom 404 (a small Mario-style platformer)."""
    return send_from_directory(SITE_DIR, "404.html"), 404


# The accounts pages. Registered last, though the order does not matter to the
# routing - Werkzeug sorts rules by how specific they are, so `/accounts/chinmay`
# beats the `/<path:path>` catch-all above without either having to know about
# the other. `test_accounts_beats_the_static_catch_all` pins that.
#
# Attaching them is conditional on a DATABASE_URL being set, so a checkout that
# only wants to serve the static site still boots with no database and no
# database driver anywhere near it.
accounts_enabled = accounts.init_app(app)

# Visit logging, on the same condition and for the same reason: it writes to
# the database the accounts pages brought with them, so a checkout without one
# serves the static tree exactly as before and records nothing. `visits.py` is
# the copy shared by all five services - see its docstring.
if accounts_enabled:
    import visits
    from accounts.models import db as accounts_db

    visits.init_app(app, accounts_db, "site")

    # CIS 1600 exam cover-page entry: admin-only, and the one model call on this
    # server, by Chinmay's choice - see gradeinput.py's docstring.
    import gradeinput

    app.register_blueprint(gradeinput.bp)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5002)), debug=True)
