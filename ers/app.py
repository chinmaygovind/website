import eventlet
eventlet.monkey_patch()

import os
import re
import json as json_mod
import time
import uuid
import random
import string
from functools import wraps
from datetime import datetime, timedelta

from dotenv import load_dotenv
load_dotenv()

from flask import (Flask, render_template, request, jsonify,
                   redirect, url_for, session, send_from_directory)
from flask_socketio import SocketIO, join_room, emit
from sqlalchemy import event
from sqlalchemy.engine import Engine

from models import db, User, ErsStats, ErsGame, ErsPlayer, ErsSlap
import game_logic as gl
import visits


def script_json(obj):
    """JSON that is safe to drop inside a ``<script>`` block.

    ``json.dumps`` does not escape ``<``, and every roster on this site is
    embedded straight into a script tag. So a display name of
    ``</script><svg onload=...>`` - thirty characters, which was exactly the
    limit - ended the script tag early and the rest of it was parsed as HTML:
    stored XSS that ran for every other player in the lobby, on a cookie shared
    across all four games. `naming.check_display_name` now rejects the angle
    brackets too, but the escaping is the half that has to be right, because it
    is the half that does not depend on remembering.

    Jinja's ``|tojson`` does exactly this and would be the obvious fix. It is not
    used because it cannot be told to use compact separators - only
    ``JSONProvider.response`` honours ``compact`` - and the track payload carries
    the whole ribbon, so ``", "`` instead of ``","`` is +17%: 12KB a page load on
    Sandy Cove.

    U+2028 and U+2029 are in here because they are valid in a JSON string and are
    *line terminators* in JavaScript, so an unescaped one is a syntax error at
    best.
    """
    return (json_mod.dumps(obj, separators=(",", ":"))
            .replace("<", "\\u003c")
            .replace(">", "\\u003e")
            .replace("&", "\\u0026")
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029"))

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "dev-secret-change-me")
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=30)

# Cross-subdomain SSO with Conductor: same SECRET_KEY + a cookie scoped to
# .cgovind.com means a login on either site is valid on both. Left unset locally
# (host-only cookie on localhost, which is shared across ports anyway).
_cookie_domain = os.environ.get("SESSION_COOKIE_DOMAIN")
if _cookie_domain:
    app.config["SESSION_COOKIE_DOMAIN"] = _cookie_domain
if os.environ.get("SESSION_COOKIE_SECURE", "").lower() in ("1", "true", "yes"):
    app.config["SESSION_COOKIE_SECURE"] = True

# Share Conductor's database so accounts are the same. Locally this defaults
# to TTR's dev SQLite file; in prod DATABASE_URL points at the shared file.
DATABASE_URL = os.environ.get("DATABASE_URL", "")
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)
if not DATABASE_URL:
    _shared = os.path.join(os.path.dirname(__file__), "..", "ttr", "instance", "tickettoride.db")
    DATABASE_URL = "sqlite:///" + os.path.abspath(_shared)
# Make sure the sqlite directory exists so a first local run doesn't fail.
if DATABASE_URL.startswith("sqlite:///"):
    _path = DATABASE_URL[len("sqlite:///"):]
    if _path and _path != ":memory:":
        os.makedirs(os.path.dirname(os.path.abspath(_path)) or ".", exist_ok=True)
app.config["SQLALCHEMY_DATABASE_URI"] = DATABASE_URL
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False


@event.listens_for(Engine, "connect")
def _set_sqlite_pragma(dbapi_conn, _rec):
    # WAL + a busy timeout let ERS and TTR share one SQLite file safely.
    try:
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=5000")
        cur.close()
    except Exception:
        pass


db.init_app(app)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="eventlet")

with app.app_context():
    db.create_all()  # creates ers_* tables; never touches the shared users table
    # Idempotent column adds for existing ers_games rows (new tables get them via create_all).
    for _stmt in ["ALTER TABLE ers_games ADD COLUMN events_json TEXT DEFAULT '[]'"]:
        try:
            with db.engine.connect() as _c:
                _c.execute(db.text(_stmt)); _c.commit()
        except Exception:
            pass


# Every request logged, and this service's players marked as here.
# `visits.py` is one file copied into all five services and is byte-identical
# in each - the same convention `models.py` follows, and the main repo's
# `tests/test_no_drift.py` is what stops the copies drifting.
visits.init_app(app, db, "ers")

# Seat colors (name is shown in the player's color in the slap log).
ERS_COLORS = ["#f2c94c", "#eb5757", "#56ccf2", "#6fcf78", "#bb6bd9",
              "#f2994a", "#2fd4b6", "#f178b6"]

# Bot slap reaction approximates krish's real reaction-time distribution (a
# Normal fit to his valid slaps: mean 0.794s, stdev 0.307s) but 1.25x slower,
# and floored so a human can still beat them.
BOT_SLAP_MEAN_SEC = 0.794 * 1.25   # ~0.992s
BOT_SLAP_STD_SEC = 0.307
BOT_SLAP_FLOOR_SEC = 0.5

# After a wrong slap a player is frozen out for this long, then may slap again the
# instant it elapses. The client shows a matching countdown above the slap button.
FALSE_SLAP_COOLDOWN = 1.0
ROYALTY_NAMES = {11: "Jack", 12: "Queen", 13: "King", 14: "Ace"}

# In-memory per-game locks + bot scheduling guards (single eventlet worker).
_locks = {}
_sched = {}
_slap_cooldown = {}   # (code, pid) -> wall-clock time the player is allowed to slap again


def _lock(code):
    return _locks.setdefault(code, eventlet.semaphore.Semaphore(1))

# The main site, which is where /accounts and the flag art are served from.
# Deliberately NOT `SITE_URL`: that name is already taken on the box, where it
# means *this* service's own public address (drive/.env has
# SITE_URL=https://drive.cgovind.com), and quietly borrowing it would point
# every flag at the wrong host.
MAIN_SITE_URL = os.environ.get("MAIN_SITE_URL", "https://cgovind.com").rstrip("/")
# The chat service whose dock every logged-in page loads. Empty turns it off.
CHAT_URL = os.environ.get("CHAT_URL", "https://chat.cgovind.com").rstrip("/")


# ---------------------------------------------------------------------------
# Auth helpers (shared with TTR via the users table + session cookie)
# ---------------------------------------------------------------------------

def get_session_key():
    if "session_key" not in session:
        session["session_key"] = str(uuid.uuid4())
    return session["session_key"]


def get_current_user():
    uid = session.get("user_id")
    return User.query.get(uid) if uid else None


def get_effective_name():
    """The name to put on a seat: theirs if they chose one, else their username.

    Everything that writes a player's name into a game reads it from here, so
    the display name set on cgovind.com/accounts follows somebody into every
    lobby without any of the game code knowing that is what happened. A guest
    is whatever they typed.
    """
    u = get_current_user()
    return u.display if u else session.get("guest_name", "Guest")


def require_login(f):
    @wraps(f)
    def wrapped(*a, **kw):
        if not get_current_user() and not session.get("guest_name"):
            return redirect(url_for("login_page", next=request.full_path.rstrip("?")))
        return f(*a, **kw)
    return wrapped


def _safe_next(nxt):
    """A path on this site to return to after signing in, or "" for anything else."""
    nxt = nxt or ""
    ok = nxt.startswith("/") and not nxt.startswith("//") and "\\" not in nxt
    return nxt if ok and all(ord(c) >= 32 for c in nxt) else ""


# Addresses under cgovind.com/accounts that are pages rather than people.
# Registering one of these would create an account whose own profile URL - and
# whose password-reset link - went somewhere else entirely, so it is refused
# here as well as there. Kept in step with `accounts/naming.py`'s RESERVED by
# `test_reserved_names_match_the_accounts_site`.
RESERVED_USERNAMES = {
    "settings", "forgot", "reset", "login", "logout", "register", "avatar",
    "confirm-email", "confirm", "me", "admin", "api", "static", "new", "edit",
}


def _valid_username(u):
    if u.lower() in RESERVED_USERNAMES:
        return False
    return bool(re.match(r'^[A-Za-z][A-Za-z0-9_\-]{1,29}$', u))


def _make_code():
    while True:
        code = "".join(random.choices(string.ascii_uppercase + string.digits, k=6))
        if not ErsGame.query.filter_by(code=code).first():
            return code


@app.context_processor
def inject_globals():
    return {"current_user": get_current_user(),
            "effective_name": get_effective_name(),
            # Whether the nav offers "Log in" or "Sign up", and whether the
            # login page opens on its sign-up tab. A separate flag rather than
            # `effective_name != 'Guest'`, which a guest who types "Guest" as
            # their name defeats.
            "is_guest": bool(session.get("guest_name")) and not get_current_user(),
            # Where the flag art lives. It is one copy on the main site
            # rather than four, so a game refers to it by absolute URL - see
            # `UserProfile.flag_path`, which returns the path half.
            "site_url": MAIN_SITE_URL,
            "chat_url": CHAT_URL,
            # What the heartbeat in base.html says about this page. Derived
            # from the endpoint rather than passed by each route, so a new
            # page gets a sensible answer without anybody remembering one.
            "presence_where": PRESENCE_BY_ENDPOINT.get(request.endpoint or "", "home"),
            "asset_version": os.environ.get("ASSET_VERSION", "1")}


PRESENCE_BY_ENDPOINT = {
    "lobbies": "lobby",
    "lobby": "lobby",
    "game_page": "game",
    "leaderboard": "board",
}


# ---------------------------------------------------------------------------
# Auth routes
# ---------------------------------------------------------------------------

@app.route("/login", methods=["GET"])
def login_page():
    # Only an *account* is sent away. A guest who clicks the nav is somebody
    # who has decided to make a real one, and this is the page that makes it;
    # sending them back to the lobbies made that link do nothing at all.
    # `?signup=1` is what the nav link carries, and it opens the sign-up tab.
    nxt = _safe_next(request.args.get("next"))
    if get_current_user():
        return redirect(nxt or url_for("lobbies"))
    return render_template("login.html", next=nxt,
                           signup=bool(request.args.get("signup")))


@app.route("/login", methods=["POST"])
def login():
    data = request.json or {}
    ident = data.get("username", "").strip()
    password = data.get("password", "")
    user = User.query.filter((User.username == ident) | (User.email == ident.lower())).first()
    if not user or not user.check_password(password):
        return jsonify({"ok": False, "error": "Invalid username or password."}), 401
    session.permanent = True
    session["user_id"] = user.id
    session.pop("guest_name", None)
    return jsonify({"ok": True})


@app.route("/register", methods=["POST"])
def register():
    data = request.json or {}
    username = data.get("username", "").strip()
    email = data.get("email", "").strip().lower()
    password = data.get("password", "")
    if not username or not email or not password:
        return jsonify({"ok": False, "error": "Please fill in all fields."}), 400
    if not _valid_username(username):
        return jsonify({"ok": False, "error": "Username must be 2-30 characters, start with a letter, and use only letters, numbers, hyphens or underscores."}), 400
    if len(password) < 8:
        return jsonify({"ok": False, "error": "Password must be at least 8 characters."}), 400
    if not re.match(r'^[^@\s]+@[^@\s]+\.[^@\s]+$', email):
        return jsonify({"ok": False, "error": "Please enter a valid email address."}), 400
    if User.query.filter_by(username=username).first():
        return jsonify({"ok": False, "error": "Username already taken. If it's yours, just log in - the same account works here."}), 409
    if User.query.filter_by(email=email).first():
        return jsonify({"ok": False, "error": "An account with that email already exists - log in instead."}), 409
    user = User(username=username, email=email)
    user.set_password(password)
    db.session.add(user)
    db.session.commit()
    session.permanent = True
    session["user_id"] = user.id
    session.pop("guest_name", None)
    return jsonify({"ok": True})


@app.route("/guest", methods=["POST"])
def guest_login():
    data = request.json or {}
    name = (data.get("name", "") or "").strip()[:20]
    if not name:
        return jsonify({"ok": False, "error": "Enter a name."}), 400
    session.permanent = True
    session["guest_name"] = name
    session.pop("user_id", None)
    return jsonify({"ok": True})


@app.route("/logout")
def logout():
    session.pop("user_id", None)
    session.pop("guest_name", None)
    return redirect(url_for("login_page"))


@app.route("/sw.js")
def service_worker():
    # Served from root so the service worker can control the whole origin.
    resp = send_from_directory(os.path.join(app.static_folder, "js"), "sw.js")
    resp.headers["Content-Type"] = "application/javascript"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


# ---------------------------------------------------------------------------
# Lobby routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    if get_current_user() or session.get("guest_name"):
        return redirect(url_for("lobbies"))
    return redirect(url_for("login_page"))


@app.route("/lobbies")
@require_login
def lobbies():
    open_games = ErsGame.query.filter_by(status="waiting", is_private=False)\
        .order_by(ErsGame.created_at.desc()).limit(30).all()
    games = [g.to_lobby_dict() for g in open_games if len(g.players) < g.max_players]
    live_games = ErsGame.query.filter_by(status="playing", is_private=False)\
        .order_by(ErsGame.last_activity_at.desc()).limit(20).all()
    live = [g.to_lobby_dict() for g in live_games]
    return render_template("lobbies.html", games=games, live=live, user=get_current_user(),
                           name=get_effective_name(), online=_online_now())

# What each `where` a page can send is called on a profile. **This table is the
# whole security model of the status line**: the browser sends a key, and a key
# that is not in here means no detail at all rather than something to display.
# A profile page is public, so anything that let a player put their own words
# on it would be a billboard with a text box attached.
PRESENCE_WHERE = {
    "lobby": "In Lobby",
    "game": "In Game",
    "board": "Reading the leaderboard",
}


@app.route("/api/presence", methods=["POST"])
def api_presence():
    """The heartbeat behind the green dot on cgovind.com/accounts.

    Sent on load and then once a minute while the tab is visible. Guests get a
    200 and no row: presence hangs off an account, and there is nowhere to hang
    a guest's.
    """
    user = get_current_user()
    if not user:
        return jsonify({"ok": True})
    where = str((request.json or {}).get("where", ""))[:20]
    visits.seen(db, user.id, "ers", PRESENCE_WHERE.get(where))
    return jsonify({"ok": True})


def _online_now():
    """Who is about, anywhere on cgovind.com, for the lobbies page.

    Across all four games and not just this one, which is the point: the
    question a lobby raises is "is there anybody around to play", and somebody
    currently driving is somebody you can ask.
    """
    rows = visits.online_now(db.session.connection(), limit=12)
    for r in rows:
        r["label"] = PRESENCE_LABEL.get(r["service"], "Online")
    return rows


# The four games as a profile would name them, for the one-line "who is on"
# list. Deliberately short: this is a sidebar, not a profile.
PRESENCE_LABEL = {"drive": "Drive", "ttr": "Conductor",
                  "ers": "Egyptian Rat Screw", "kot": "King of Tokyo",
                  "site": "On the site"}



def _add_player(game, host=False):
    """Seat the current session in a game (idempotent)."""
    sk = get_session_key()
    existing = ErsPlayer.query.filter_by(game_id=game.id, session_key=sk).first()
    if existing:
        return existing
    user = get_current_user()
    seat = len(game.players)
    p = ErsPlayer(
        game_id=game.id, user_id=(user.id if user else None), session_key=sk,
        name=get_effective_name(),
        color=ERS_COLORS[seat % len(ERS_COLORS)], seat_order=seat, is_host=host,
    )
    db.session.add(p)
    db.session.commit()
    return p


@app.route("/create", methods=["POST"])
@require_login
def create():
    data = request.json or {}
    max_players = 8   # always the max; there's no lobby-size setting to choose
    is_private = bool(data.get("is_private"))
    passcode = (data.get("passcode", "") or "").strip()[:20] or None
    game = ErsGame(code=_make_code(), status="waiting", max_players=max_players,
                   is_private=is_private, passcode=passcode,
                   last_activity_at=datetime.utcnow())
    db.session.add(game)
    db.session.commit()
    _add_player(game, host=True)
    return jsonify({"ok": True, "code": game.code})


@app.route("/join", methods=["POST"])
@require_login
def join():
    data = request.json or {}
    code = (data.get("code", "") or "").strip().upper()
    passcode = (data.get("passcode", "") or "").strip()
    game = ErsGame.query.filter_by(code=code).first()
    if not game:
        return jsonify({"ok": False, "error": "No game with that code."}), 404
    already = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
    if not already:
        if game.status != "waiting":
            return jsonify({"ok": False, "error": "That game has already started."}), 409
        if len(game.players) >= game.max_players:
            return jsonify({"ok": False, "error": "That game is full."}), 409
        if game.is_private and game.passcode and passcode != game.passcode:
            return jsonify({"ok": False, "error": "Wrong passcode."}), 403
        _add_player(game)
    return jsonify({"ok": True, "code": game.code})


@app.route("/j/<code>")
@require_login
def join_link(code):
    """The invite link: open it and you are in the room, as Drive's `/j/` does.

    A chat invite lands here. Holding the link is the invitation, so a private
    room's passcode is not asked for - the passcode keeps strangers out, and a
    stranger does not have the link.
    """
    code = (code or "").strip().upper()
    game = ErsGame.query.filter_by(code=code).first()
    if not game:
        return redirect(url_for("lobbies"))
    sk = get_session_key()
    if not ErsPlayer.query.filter_by(game_id=game.id, session_key=sk).first():
        if game.status != "waiting" or len(game.players) >= game.max_players:
            return redirect(url_for("lobbies"))
        _add_player(game)
    return redirect(url_for("lobby", code=game.code))


@app.route("/lobby/<code>")
@require_login
def lobby(code):
    game = ErsGame.query.filter_by(code=code.upper()).first()
    if not game:
        return redirect(url_for("lobbies"))
    me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
    if not me:
        return redirect(url_for("lobbies"))
    if game.status != "waiting":
        return redirect(url_for("game_page", code=game.code))
    return render_template("lobby.html", game=game, me=me,
                           players=[p.to_dict() for p in game.players],
                           name=get_effective_name())


@app.route("/install")
def install():
    """How to put Rat Screw on a phone's home screen, for the prompt in `base.html`.

    Both sets of steps are in the page and JS picks between them, so the route
    never sniffs a User-Agent: a link to this page is right for whoever opens
    it rather than for whoever was sent it. No login - the point of the page is
    to be reachable by somebody who has only just arrived.
    """
    return render_template("install.html", user=get_current_user())


@app.route("/leaderboard")
@require_login
def leaderboard():
    top = ErsStats.query.join(User).filter(ErsStats.games_played > 0,
                                           User.is_bot.isnot(True))\
        .order_by(ErsStats.elo.desc()).limit(100).all()
    return render_template("leaderboard.html", stats=top, user=get_current_user())


@app.route("/account")
@require_login
def account():
    user = get_current_user()
    stats = user.ers if user else None
    return render_template("account.html", user=user, stats=stats,
                           name=get_effective_name())


@app.route("/game/<code>")
@require_login
def game_page(code):
    game = ErsGame.query.filter_by(code=code.upper()).first()
    if not game:
        return redirect(url_for("lobbies"))
    me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
    if not me and game.status == "waiting":
        return redirect(url_for("lobbies"))   # nothing to spectate before the deal
    roster = {p.pid: p.to_dict() for p in game.players}
    return render_template("game.html", game=game, my_pid=(me.pid if me else ""),
                           roster_json=script_json(roster),
                           name=get_effective_name())


# ---------------------------------------------------------------------------
# Broadcasting + game helpers
# ---------------------------------------------------------------------------

def _roster(game):
    return {p.pid: p.to_dict() for p in game.players}


def _broadcast(game):
    state = game.state
    socketio.emit("game_state", {"state": gl.public_view(state),
                                 "roster": _roster(game)}, room="game:" + game.code)


def _broadcast_lobby(game):
    """Push the current roster to everyone in the waiting room (live, like TTR)."""
    socketio.emit("lobby_update", {"players": [p.to_dict() for p in game.players],
                                   "max_players": game.max_players,
                                   "status": game.status}, room="lobby:" + game.code)


def _delete_game(game):
    """Reap a game and all its player rows so dead lobbies leave the pool.
    Slap history in ers_slaps is keyed by code, not FK, so it survives."""
    for p in list(game.players):
        db.session.delete(p)
    db.session.delete(game)
    db.session.commit()


def _player_elo(p):
    """A player's ELO for tie-breaking who gets extra cards; guests/bots (no
    stats row) sort as the 1000 starting rating."""
    if p.linked_user and p.linked_user.ers:
        return p.linked_user.ers.elo or 1000
    return 1000


def _push_log(state, entry):
    state["log_seq"] = state.get("log_seq", 0) + 1
    entry["id"] = state["log_seq"]        # stable id so the client chat can reconcile
    entry["t"] = int(time.time() * 1000)
    state.setdefault("log", []).append(entry)
    state["log"] = state["log"][-60:]


def _pg(state, pid):
    return state.setdefault("pg", {}).setdefault(pid, {
        "turns": 0, "cards_flipped": 0, "cards_won": 0, "piles_won": 0,
        "slaps_won": 0, "false_slaps": 0, "slap_opportunities": 0,
        "reaction_ms_total": 0, "reaction_samples": 0, "fastest_slap_ms": None,
    })


def _name(game, pid):
    p = _roster(game).get(pid, {})
    return p.get("name", pid), p.get("color", "#f2c94c")


def _uid(game, pid):
    for p in game.players:
        if p.pid == pid:
            return p.user_id
    return None


def _log_event(game, ev):
    """Append one entry to the game's full move-by-move replay (events_json)."""
    ev.setdefault("t", int(time.time() * 1000))
    try:
        evs = json_mod.loads(game.events_json or "[]")
    except Exception:
        evs = []
    evs.append(ev)
    game.events_json = json_mod.dumps(evs)


# ---------------------------------------------------------------------------
# Socket handlers
# ---------------------------------------------------------------------------

@socketio.on("cping")
def on_cping(data=None):
    return "pong"     # acked back to the client so it can measure round-trip time


@socketio.on("join_lobby")
def on_join_lobby(data):
    code = (data or {}).get("code", "").upper()
    join_room("lobby:" + code)
    game = ErsGame.query.filter_by(code=code).first()
    if game:
        # Broadcast to the whole room so everyone sees the new player immediately.
        _broadcast_lobby(game)


@socketio.on("join_game")
def on_join_game(data):
    code = (data or {}).get("code", "").upper()
    join_room("game:" + code)
    game = ErsGame.query.filter_by(code=code).first()
    if game and game.status != "waiting":
        emit("game_state", {"state": gl.public_view(game.state), "roster": _roster(game)})


@socketio.on("add_bot")
def on_add_bot(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game or game.status != "waiting":
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me or not me.is_host or len(game.players) >= game.max_players:
            return
        seat = len(game.players)
        bot_names = ["Slappy", "Reflex", "Quickdraw", "Whiskers", "Ace", "Bandit", "Turbo"]
        used = {p.name for p in game.players}
        name = next((n for n in bot_names if n not in used), f"Bot{seat}")
        bot = ErsPlayer(game_id=game.id, user_id=None,
                        session_key=f"bot_{uuid.uuid4().hex[:8]}", name=name,
                        color=ERS_COLORS[seat % len(ERS_COLORS)], seat_order=seat,
                        is_host=False, is_bot=True)
        db.session.add(bot)
        db.session.commit()
        _broadcast_lobby(game)


@socketio.on("kick_player")
def on_kick_player(data):
    code = (data or {}).get("code", "").upper()
    pid = (data or {}).get("pid")
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game or game.status != "waiting":
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me or not me.is_host:
            return
        target = next((p for p in game.players if p.pid == pid), None)
        if not target or target.is_host:
            return
        socketio.emit("player_kicked", {"pid": pid}, room="lobby:" + code)
        db.session.delete(target)
        db.session.commit()
        _broadcast_lobby(game)


@socketio.on("leave_lobby")
def on_leave_lobby(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game:
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me:
            return
        was_host = me.is_host
        db.session.delete(me)
        db.session.commit()
        remaining = sorted(game.players, key=lambda p: p.seat_order)
        humans = [p for p in remaining if not p.is_bot]
        if not humans:
            # Nobody real is left: reap the lobby (and any orphaned bots) so it
            # never lingers as a dead entry in the pool.
            socketio.emit("lobby_closed", {"reason": "Everyone left the lobby."},
                          room="lobby:" + code)
            _delete_game(game)
            return
        if was_host and not any(p.is_host for p in remaining):
            humans[0].is_host = True
            db.session.commit()
        _broadcast_lobby(game)


@socketio.on("start_game")
def on_start_game(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game or game.status != "waiting":
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me or not me.is_host:
            return
        players = sorted(game.players, key=lambda p: p.seat_order)
        if len(players) < 2:
            emit("start_error", {"error": "Need at least 2 players."})
            return
        pids = [p.pid for p in players]
        # Hand the leftover cards (52 rarely splits evenly) to the lowest-ELO
        # players first, so the underdogs start with a slightly bigger stack.
        extra_priority = [p.pid for p in sorted(players,
                                                key=lambda q: (_player_elo(q), q.seat_order))]
        state = gl.new_deal(pids, extra_priority=extra_priority)
        state["slappable_at"] = None
        state["pg_last_flipper"] = None
        for pid in pids:
            _pg(state, pid)
        game.state = state
        game.status = "playing"
        game.events_json = "[]"
        _log_event(game, {"type": "start", "players": pids,
                          "names": {p.pid: p.name for p in players}})
        game.last_activity_at = datetime.utcnow()
        db.session.commit()
        socketio.emit("go_to_game", {"code": code}, room="lobby:" + code)
        _broadcast(game)  # anyone already in the game room sees the dealt table
    # Give players a moment to load the table before bots start acting.
    eventlet.spawn_after(2.5, _kick, code, "start")


@socketio.on("flip")
def on_flip(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game or game.status != "playing":
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me:
            return
        state = game.state
        if state["current"] != me.pid or state.get("pending_win"):
            return
        _do_flip(game, state, me.pid)
        game.state = state
        game.last_activity_at = datetime.utcnow()
        db.session.commit()
        _broadcast(game)
    _kick(code)


@socketio.on("slap")
def on_slap(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game or game.status != "playing":
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me:
            return
        cd = _slap_cooldown.get((code, me.pid), 0)
        now = time.time()
        if now < cd:
            # Still frozen after a wrong slap. Tell this client exactly how much
            # longer so its countdown re-syncs to the server (kills any dead zone).
            emit("slap_result", {"valid": False, "cooldown_ms": max(0, int((cd - now) * 1000))})
            return
        state = game.state
        outcome = _do_slap(game, state, me.pid, code)
        if outcome:
            game.state = state
            game.last_activity_at = datetime.utcnow()
            db.session.commit()
            _broadcast(game)
        # Ack straight back to the slapper (low latency) so its bar starts/clears in
        # step with the authoritative server cooldown, not a round-trip later.
        if outcome == "false":
            rem = _slap_cooldown.get((code, me.pid), 0) - time.time()
            emit("slap_result", {"valid": False, "cooldown_ms": max(0, int(rem * 1000))})
        elif outcome == "win":
            emit("slap_result", {"valid": True})
    _kick(code)


@socketio.on("leave_game")
def on_leave_game(data):
    code = (data or {}).get("code", "").upper()
    with _lock(code):
        game = ErsGame.query.filter_by(code=code).first()
        if not game:
            return
        me = ErsPlayer.query.filter_by(game_id=game.id, session_key=get_session_key()).first()
        if not me or game.status != "playing":
            return
        state = game.state
        events = gl.resign(state, me.pid)
        if events:
            _record_wins(game, state, events)
            game.state = state
            game.last_activity_at = datetime.utcnow()
            db.session.commit()
            _broadcast(game)
    _kick(code)


# ---------------------------------------------------------------------------
# Applying engine actions + recording per-game stats / the slap feed
# ---------------------------------------------------------------------------

def _do_flip(game, state, pid):
    events = gl.flip(state, pid)
    for ev in events:
        if ev["type"] == "flip":
            pg = _pg(state, ev["pid"])
            pg["cards_flipped"] += 1
            if state.get("pg_last_flipper") != ev["pid"]:
                pg["turns"] += 1
                state["pg_last_flipper"] = ev["pid"]
            _log_event(game, {"type": "flip", "pid": ev["pid"], "card": ev["card"]})
    # Reaction clock + slap-opportunity credit key off the resulting pile.
    reasons = gl.slap_reasons(state["pile"], state["rules"])
    if reasons:
        state["slappable_at"] = time.time()
        for other in state["players"]:
            if other not in state["eliminated"]:
                _pg(state, other)["slap_opportunities"] += 1
    else:
        state["slappable_at"] = None
    _record_wins(game, state, events)
    return events


def _do_slap(game, state, pid, code):
    now = time.time()
    events = gl.slap(state, pid, state["rules"])
    if not events:
        return None
    outcome = None
    won_count = next((e["count"] for e in events if e["type"] == "win_pile"), 0)
    name, color = _name(game, pid)
    for ev in events:
        if ev["type"] == "slap_win":
            outcome = "win"
            reaction = None
            if state.get("slappable_at"):
                reaction = max(0, int((now - state["slappable_at"]) * 1000))
            pg = _pg(state, pid)
            pg["slaps_won"] += 1
            if reaction is not None:
                pg["reaction_ms_total"] += reaction
                pg["reaction_samples"] += 1
                if pg["fastest_slap_ms"] is None or reaction < pg["fastest_slap_ms"]:
                    pg["fastest_slap_ms"] = reaction
            _push_log(state, {"kind": "slap", "pid": pid, "name": name, "color": color,
                              "reaction_ms": reaction, "reasons": ev["reasons"]})
            _log_event(game, {"type": "slap", "pid": pid, "valid": True,
                              "reasons": ev["reasons"], "reaction_ms": reaction,
                              "cards": won_count})
            db.session.add(ErsSlap(game_code=game.code, user_id=_uid(game, pid), pid=pid,
                                   name=name, valid=True, reasons=",".join(ev["reasons"]),
                                   reaction_ms=reaction, cards=won_count))
            state["slappable_at"] = None
        elif ev["type"] == "false_slap":
            outcome = "false"
            _pg(state, pid)["false_slaps"] += 1
            _slap_cooldown[(code, pid)] = now + FALSE_SLAP_COOLDOWN
            _push_log(state, {"kind": "false", "pid": pid, "name": name, "color": color,
                              "burned": ev.get("burned", 0)})
            _log_event(game, {"type": "slap", "pid": pid, "valid": False,
                              "burned": ev.get("burned", 0)})
            db.session.add(ErsSlap(game_code=game.code, user_id=_uid(game, pid), pid=pid,
                                   name=name, valid=False, reasons="", reaction_ms=None,
                                   cards=0))
    _record_wins(game, state, events)
    return outcome


def _record_wins(game, state, events):
    """Attach card gains + the '+N cards' log line + elimination notes."""
    for ev in events:
        if ev["type"] == "win_pile":
            pg = _pg(state, ev["pid"])
            pg["cards_won"] += ev["count"]
            pg["piles_won"] += 1
            name, color = _name(game, ev["pid"])
            # Update the most recent slap line with the pile size, else log a pile win.
            if state.get("log") and state["log"][-1].get("kind") == "slap":
                state["log"][-1]["cards"] = ev["count"]
            else:
                _push_log(state, {"kind": "pile", "name": name, "color": color,
                                  "cards": ev["count"],
                                  "on": ROYALTY_NAMES.get(ev.get("rank"))})
            _log_event(game, {"type": "win", "pid": ev["pid"], "count": ev["count"]})
        elif ev["type"] == "eliminated":
            name, color = _name(game, ev["pid"])
            _push_log(state, {"kind": "out", "name": name, "color": color,
                              "place": ev["place"], "turns_lasted": ev["turns_lasted"],
                              "left": ev.get("left", False)})
            _log_event(game, {"type": "out", "pid": ev["pid"], "place": ev["place"],
                              "turns_lasted": ev["turns_lasted"], "left": ev.get("left", False)})
    if state["phase"] == "ended":
        _log_event(game, {"type": "end", "winner": state.get("winner")})
        _finalize(game, state)


# ---------------------------------------------------------------------------
# Bot orchestration (server-authoritative; bots never false-slap)
# ---------------------------------------------------------------------------

def _bot_pids(game):
    return {p.pid for p in game.players if p.is_bot}


def _kick(code, why=None):
    """Schedule the next bot action(s) for the game's current state.

    Establishes its own app context so it is safe to call from a bare greenlet
    (bot callbacks) as well as from a socket handler.
    """
    with app.app_context():
        with _lock(code):
            game = ErsGame.query.filter_by(code=code).first()
            if not game or game.status != "playing":
                return
            state = game.state
            if state["phase"] == "ended":
                return
            bots = _bot_pids(game)
            seq = state["seq"]
            sched = _sched.setdefault(code, {})

            if state.get("pending_win") and sched.get("grace") != seq:
                sched["grace"] = seq
                eventlet.spawn_after(gl.TRIBUTE_GRACE_SECONDS, _bot_grace, code, seq)

            cur = state["current"]
            if cur in bots and not state.get("pending_win") and sched.get("flip") != seq:
                sched["flip"] = seq
                delay = 0.9 if why == "start" else random.uniform(0.55, 1.1)
                eventlet.spawn_after(delay, _bot_flip, code, seq, cur)

            if gl.slap_reasons(state["pile"], state["rules"]) and sched.get("slap") != seq:
                sched["slap"] = seq
                for bp in bots:
                    if bp in state["eliminated"] or bp in state["slap_locked"]:
                        continue
                    # Reaction ~ Normal(krish's mean x 1.25, krish's stdev), floored
                    # at 0.5s so a human can beat them; by the time most fire the pile
                    # has usually moved on, so _bot_slap re-checks and skips.
                    delay = max(BOT_SLAP_FLOOR_SEC,
                                random.gauss(BOT_SLAP_MEAN_SEC, BOT_SLAP_STD_SEC))
                    eventlet.spawn_after(delay, _bot_slap, code, seq, bp)


def _bot_flip(code, seq, pid):
    with app.app_context():
        with _lock(code):
            game = ErsGame.query.filter_by(code=code).first()
            if not game or game.status != "playing":
                return
            state = game.state
            if state["phase"] != "playing" or state.get("pending_win"):
                return
            if state["current"] != pid:
                return
            _do_flip(game, state, pid)
            game.state = state
            game.last_activity_at = datetime.utcnow()
            db.session.commit()
            _broadcast(game)
    _kick(code)


def _bot_slap(code, seq, pid):
    with app.app_context():
        with _lock(code):
            game = ErsGame.query.filter_by(code=code).first()
            if not game or game.status != "playing":
                return
            state = game.state
            if state["phase"] != "playing":
                return
            if pid in state["eliminated"] or pid in state["slap_locked"]:
                return
            if not gl.slap_reasons(state["pile"], state["rules"]):
                return          # no longer slappable; bot never false-slaps
            _do_slap(game, state, pid, code)
            game.state = state
            game.last_activity_at = datetime.utcnow()
            db.session.commit()
            _broadcast(game)
    _kick(code)


def _bot_grace(code, seq):
    with app.app_context():
        with _lock(code):
            game = ErsGame.query.filter_by(code=code).first()
            if not game or game.status != "playing":
                return
            state = game.state
            if not state.get("pending_win"):
                return
            events = gl.resolve_pending(state)
            _record_wins(game, state, events)
            game.state = state
            game.last_activity_at = datetime.utcnow()
            db.session.commit()
            _broadcast(game)
    _kick(code)


# ---------------------------------------------------------------------------
# Game finalize: flush per-game stats + ELO into ers_stats
# ---------------------------------------------------------------------------

def _finalize(game, state):
    if game.status == "ended":
        return
    game.status = "ended"

    places = {s["pid"]: s["place"] for s in state.get("standings", [])}
    # Map real (linked, non-bot) players to their user + place.
    real = {}
    for p in game.players:
        if p.user_id and not p.is_bot:
            real[p.pid] = p.user_id
    ratings = {pid: (User.query.get(uid).ers.elo if User.query.get(uid).ers else 1000)
               for pid, uid in real.items()}

    for pid, uid in real.items():
        user = User.query.get(uid)
        st = user._ensure_stats()
        pg = state.get("pg", {}).get(pid, {})
        place = places.get(pid)

        # Pairwise ELO vs the other real players by finishing place (1 = best).
        my_elo = st.elo or 1000
        K = 32 if (st.games_played or 0) < 10 else 16
        opps = [o for o in real if o != pid]
        delta = 0.0
        for o in opps:
            exp = 1 / (1 + 10 ** ((ratings[o] - my_elo) / 400))
            if place is not None and places.get(o) is not None:
                actual = 1.0 if place < places[o] else (0.5 if place == places[o] else 0.0)
            else:
                actual = 0.5
            delta += K * (actual - exp)
        if opps:
            delta /= len(opps)

        st.elo = max(100, my_elo + round(delta))
        st.games_played = (st.games_played or 0) + 1
        if place == 1:
            st.games_won = (st.games_won or 0) + 1
        st.turns_played = (st.turns_played or 0) + pg.get("turns", 0)
        st.cards_flipped = (st.cards_flipped or 0) + pg.get("cards_flipped", 0)
        st.cards_won = (st.cards_won or 0) + pg.get("cards_won", 0)
        st.piles_won = (st.piles_won or 0) + pg.get("piles_won", 0)
        st.slaps_won = (st.slaps_won or 0) + pg.get("slaps_won", 0)
        st.false_slaps = (st.false_slaps or 0) + pg.get("false_slaps", 0)
        st.slap_opportunities = (st.slap_opportunities or 0) + pg.get("slap_opportunities", 0)
        st.reaction_ms_total = (st.reaction_ms_total or 0) + pg.get("reaction_ms_total", 0)
        st.reaction_samples = (st.reaction_samples or 0) + pg.get("reaction_samples", 0)
        fs = pg.get("fastest_slap_ms")
        if fs is not None and (st.fastest_slap_ms is None or fs < st.fastest_slap_ms):
            st.fastest_slap_ms = fs
        if place is not None and (st.best_place is None or place < st.best_place):
            st.best_place = place

    db.session.add(game)
    db.session.commit()


# ---------------------------------------------------------------------------
# Background sweep: keep the lobby pool clean (mirrors TTR's _stale_game_cleanup)
# ---------------------------------------------------------------------------

def _stale_game_cleanup():
    """Reap the two kinds of dead entries the pool accumulates: playing games
    nobody has touched in a while, and waiting lobbies that are empty (all their
    players closed the tab) or simply too old to still be real."""
    PLAYING_LIMIT = timedelta(minutes=20)
    WAITING_LIMIT = timedelta(minutes=30)

    def _run():
        with app.app_context():
            now = datetime.utcnow()

            # End playing games idle past the limit so they drop off the live list.
            playing_cutoff = now - PLAYING_LIMIT
            stale_playing = ErsGame.query.filter(
                ErsGame.status == "playing",
                db.or_(ErsGame.last_activity_at == None,        # noqa: E711
                       ErsGame.last_activity_at < playing_cutoff),
            ).all()
            for game in stale_playing:
                game.status = "ended"
                db.session.commit()

            # Reap waiting lobbies with no real players left, or ones stale enough
            # that whoever made them is long gone.
            waiting_cutoff = now - WAITING_LIMIT
            for game in ErsGame.query.filter_by(status="waiting").all():
                humans = [p for p in game.players if not p.is_bot]
                too_old = (game.created_at or now) < waiting_cutoff
                if not humans or too_old:
                    socketio.emit("lobby_closed", {"reason": "Lobby expired."},
                                  room="lobby:" + game.code)
                    _delete_game(game)

    _run()  # immediate pass on startup so a restart clears the current backlog
    while True:
        eventlet.sleep(5 * 60)  # then sweep every 5 minutes, like TTR
        _run()


eventlet.spawn(_stale_game_cleanup)


if __name__ == "__main__":
    socketio.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 5003)), debug=True)
