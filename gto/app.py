"""gto.cgovind.com - the trainer's web server.

**No lobby.** Opening the page puts you in the seat. The other four games at
cgovind.com are multiplayer and need somewhere to wait for people; this one has
five opponents who are always there, so a waiting room would be a page whose
only purpose is a button that says "begin".

**Plain synchronous Flask.** Nothing here pushes - every change of state is the
answer to a request the browser just made - so there is no eventlet and no
Socket.IO, unlike ers/kot/drive. Three sync gunicorn workers.

**The bots never sleep on the server.** Each bot action comes back with a
``delay`` in seconds and the browser paces them out. A server that slept nine
seconds for Bell's tank would hold one of three workers for nine seconds.

**The table lives in the database.** See ``models.GtoTable``: three workers and
a deploy that restarts the service both make in-memory state wrong.

**The opponents' photographs are of real people and this repo is public.** They
are gitignored, they live outside the tree in production (``GTO_AVATAR_DIR``,
defaulting to ``/home/ubuntu/gto-avatars`` - the same arrangement, and the same
reasoning, as ``accounts``' ``AVATAR_DIR``), and ``/avatars/<key>`` serves them
**only to Chinmay**. Everybody else plays the same five personalities under
invented names with drawn initials, which is ``profiles.STRANGERS``. The
tendencies are the interesting part and they are not private; the people are.
"""

import json
import os
import math
import random
import threading
import time
import uuid
from datetime import datetime, timedelta

from dotenv import load_dotenv
from flask import (
    Flask, abort, jsonify, redirect, render_template, request, send_from_directory,
    session,
)

import bots
import coach as coach_module
import native
import price
import profiles
import review as review_module
import stats as stats_module
import table as table_module
import visits
from models import (
    DEFAULT_PREFS, GtoCoach, GtoDecision, GtoHand, GtoPrefs, GtoSession,
    GtoFinding, GtoReview, GtoTable, User, database_url, db, ensure_schema,
)

load_dotenv()

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "dev-secret-change-me")
app.config["SQLALCHEMY_DATABASE_URI"] = database_url()
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

# The session cookie is shared across cgovind.com's subdomains, which is what
# makes one account work in all five games.
_cookie_domain = os.environ.get("SESSION_COOKIE_DOMAIN")
if _cookie_domain:
    app.config["SESSION_COOKIE_DOMAIN"] = _cookie_domain
if os.environ.get("SESSION_COOKIE_SECURE", "").lower() in ("1", "true", "yes"):
    app.config["SESSION_COOKIE_SECURE"] = True

db.init_app(app)
with app.app_context():
    # Not a bare `create_all`: three workers boot at once and it is a
    # check-then-CREATE. See `models.ensure_schema`, which also does the one
    # thing `create_all` cannot.
    ensure_schema(db, log=app.logger)
    visits.ensure_tables(db)
visits.init_app(app, db, "gto")

MAIN_SITE_URL = os.environ.get("MAIN_SITE_URL", "https://cgovind.com").rstrip("/")

#: Outside the repository on purpose. A ``git reset --hard`` on the box must not
#: be able to touch these, and a public checkout must not contain them.
AVATAR_DIR = os.environ.get(
    "GTO_AVATAR_DIR",
    os.path.join(os.path.dirname(__file__), "avatars"))

#: Who sees the real names and faces. Everybody else gets ``profiles.STRANGERS``.
OWNERS = {n.strip().lower() for n in
          os.environ.get("GTO_OWNERS", "chinmay").split(",") if n.strip()}


# --------------------------------------------------------------- identity


def coach_view(user):
    """What the page needs to know about the coach before anybody clicks.

    ``None`` when there is nothing to offer, so the button is not rendered at
    all rather than rendered and then refused - and so a page served to anybody
    but Chinmay carries no sign the endpoint exists.
    """
    if not (is_owner(user) and coach_module.enabled()):
        return None
    which = coach_module.provider()
    return {
        "provider": which,
        "model": coach_module.model(),
        "name": "Gemini" if which == coach_module.GEMINI else "Claude",
    }


def current_user():
    uid = session.get("user_id")
    return User.query.get(uid) if uid else None


def is_owner(user):
    return bool(user) and user.username.lower() in OWNERS


def session_key():
    if "gto_key" not in session:
        session["gto_key"] = str(uuid.uuid4())
    return session["gto_key"]


def hero_name(user):
    return user.username if user else "you"


# ------------------------------------------------------------ preferences


def load_prefs(user):
    settings = dict(DEFAULT_PREFS)
    if user:
        row = GtoPrefs.query.filter_by(user_id=user.id).first()
        if row:
            settings.update(row.settings)
    return settings


def save_prefs(user, incoming):
    """Only the keys that exist, only the types they should be.

    An unknown key from the settings panel is dropped rather than stored: this
    row is read straight into the table's constructor, so anything that gets in
    here gets to decide how the game is set up.
    """
    if not user:
        return load_prefs(None)
    row = GtoPrefs.query.filter_by(user_id=user.id).first()
    if not row:
        row = GtoPrefs(user_id=user.id)
        db.session.add(row)
    settings = dict(DEFAULT_PREFS)
    settings.update(row.settings)
    for key, default in DEFAULT_PREFS.items():
        if key not in incoming:
            continue
        value = incoming[key]
        if isinstance(default, bool):
            settings[key] = bool(value)
        elif isinstance(default, int):
            settings[key] = max(0, chips(value))
        elif isinstance(default, float):
            settings[key] = number(value)
        elif isinstance(default, dict) and isinstance(value, dict):
            settings[key] = tuning_of(value) if key == "profiles" else value
    settings["sb"] = max(1, min(100_000, settings["sb"]))
    settings["bb"] = max(settings["sb"], min(100_000, settings["bb"]))
    settings["buyin"] = max(settings["bb"] * 10, min(10_000_000, settings["buyin"]))
    settings["seats"] = settings["seats"] if settings["seats"] in (0, 5, 6) else 0
    row.settings = settings
    db.session.commit()
    return settings


def tuning_of(value):
    """The gear menu's changes to the bots, or a 400 for anything else.

    It is saved and then read on every request, so one bad value here used to
    lock the account out of its own table.
    """
    out = {}
    for who, fields in value.items():
        if not isinstance(fields, dict):
            abort(refuse("a player's settings should be an object"))
        out[str(who)] = {f: number(v) for f, v in fields.items()
                         if f in profiles.Profile.FIELDS}
    return out


def opponents_for(user, prefs):
    """The five of them, tuned by anything the gear menu has changed."""
    people = profiles.table(private=is_owner(user))
    tuning = prefs.get("profiles") or {}
    out = []
    for p in people:
        mine = tuning.get(p.key)
        plain = p.copy()
        # What is stored may be older than the check on the way in.
        for field, value in (mine if isinstance(mine, dict) else {}).items():
            if field in profiles.Profile.FIELDS:
                setattr(p, field, value)
        try:
            p._check()
        except (TypeError, ValueError):
            p = plain
        out.append(bots.Bot(p, random.Random()))
    return out


# ------------------------------------------------------------- the table


def table_row(user):
    if user:
        return GtoTable.query.filter_by(user_id=user.id).first()
    return GtoTable.query.filter_by(session_key=session_key()).first()


def load_table(user, create=True):
    """The player's table, restored from the database or freshly sat down."""
    row = table_row(user)
    prefs = load_prefs(user)
    if row and row.state_json and row.state_json != "{}":
        try:
            return row, table_module.Table.from_dict(row.state), prefs
        except Exception:
            # A stored table from an older shape is not worth a 500. Sit down
            # again rather than refusing to deal.
            db.session.delete(row)
            db.session.commit()
            row = None
    if not create:
        return None, None, prefs

    seats = prefs["seats"] or random.choice([5, 6])
    t = table_module.Table(
        hero_name(user), opponents_for(user, prefs), buyin=prefs["buyin"],
        sb=prefs["sb"], bb=prefs["bb"], bounty_on=prefs["bounty_on"],
        seats=seats)

    played = GtoSession(user_id=user.id if user else None, sb=t.sb, bb=t.bb,
                        buyin=t.buyin, seats=seats, bounty_on=t.bounty_on,
                        bought_in=t.buyin, stack=t.buyin)
    db.session.add(played)
    db.session.flush()

    row = GtoTable(user_id=user.id if user else None,
                   session_key=None if user else session_key(),
                   session_id=played.id)
    row.state = t.to_dict()
    db.session.add(row)
    db.session.commit()
    return row, t, prefs


def store(row, t):
    row.state = t.to_dict()
    played = db.session.get(GtoSession, row.session_id) if row.session_id else None
    if played:
        played.hands = t.hands_played
        played.bought_in = t.bought_in.get(t.hero, 0)
        played.stack = t.stacks.get(t.hero, 0)
    db.session.commit()


def view(t, prefs, user, reveal=False, row=None):
    """Everything the page needs to draw itself, the session panel included.

    ``row`` is the table's database row and is what the session panel is
    computed from. It is threaded through every caller rather than stashed
    anywhere: three workers and a background thread share this module, and a
    module-level variable holding "the current request's row" is a race that
    would show up as one player being shown another's numbers.
    """
    state = t.state(reveal=reveal)
    owner = is_owner(user)
    for seat in state["seats"]:
        bot = t.bots.get(seat["name"])
        if bot:
            seat["blurb"] = bot.profile.blurb
            seat["key"] = bot.profile.key
            seat["avatar"] = f"/avatars/{bot.profile.key}" if (
                owner and bot.profile.avatar) else None
            seat["tilt"] = round(bot.tilt, 2)
        else:
            seat["you"] = True
    state["bounty_on"] = t.bounty_on
    state["bb"] = t.bb
    state["sb"] = t.sb
    state["profit"] = t.profit()
    state["needs_rebuy"] = t.needs_rebuy()
    state["prefs"] = prefs
    state["session"] = session_stats(user, row, t)
    return state


# ---------------------------------------------------------------- pages


@app.route("/")
def index():
    user = current_user()
    row, t, prefs = load_table(user)
    return render_template(
        "table.html", state=view(t, prefs, user, row=row), user=user,
        owner=is_owner(user), main_site=MAIN_SITE_URL, presence_where="table",
        coach=coach_view(user),
        opponents=[b.profile.to_dict() for b in t.bots.values()])


@app.route("/proof")
def proof_page():
    """Where the numbers were checked against somebody else's numbers.

    Rendered from ``validation.json`` rather than run live: the checks need
    ``eval7``, which is a test-only dependency this box does not install, and
    the full run is four seconds. ``tools/validate_report.py`` regenerates the
    file and ``tests/test_validation.py`` runs the same checks live, so the page
    being stale cannot make a failing check look like a passing one - it can only
    make a current one look old, which is what the date is for.
    """
    user = current_user()
    report = None
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "validation.json")
    try:
        with open(path) as fh:
            report = json.load(fh)
    except (OSError, ValueError):
        report = None
    return render_template("proof.html", user=user, main_site=MAIN_SITE_URL,
                           presence_where="stats", report=report)


@app.route("/stats")
def stats_page():
    user = current_user()
    return render_template("stats.html", user=user, main_site=MAIN_SITE_URL,
                           presence_where="stats", summary=lifetime_stats(user))


@app.route("/avatars/<key>")
def avatar(key):
    """A photograph of a real person, served to exactly one account.

    Not a 403 for anybody else, because a 403 confirms the file is there. This
    is the same reasoning ``/admin`` uses on the main site.
    """
    user = current_user()
    if not is_owner(user):
        abort(404)
    if key not in {p.key for p in profiles.FRIENDS}:
        abort(404)
    name = f"{key}.jpg"
    if not os.path.exists(os.path.join(AVATAR_DIR, name)):
        abort(404)
    return send_from_directory(AVATAR_DIR, name, max_age=3600)


@app.route("/healthz")
def healthz():
    return "ok"


# ------------------------------------------------------------------ api


def asked():
    """The JSON object in the request. Nothing is ``{}``; anything else is a 400."""
    body = request.get_json(silent=True)
    if body is None:
        return {}
    if not isinstance(body, dict):
        abort(refuse("the body should be an object"))
    return body


def chips(value):
    """A whole number out of the request, 0 if it was left out, or a 400."""
    return int(number(value))


def number(value):
    if value is None or value == "":
        return 0.0
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        abort(refuse("that is not a number"))
    try:
        value = float(value)
        if not math.isfinite(value) or abs(value) > 1e12:
            raise ValueError(value)
    except (ValueError, OverflowError):
        abort(refuse("that is not a number"))
    return value


def refuse(why):
    out = jsonify({"error": why})
    out.status_code = 400
    return out


@app.route("/api/state")
def api_state():
    user = current_user()
    row, t, prefs = load_table(user)
    return jsonify(view(t, prefs, user, row=row))


@app.route("/api/hand", methods=["POST"])
def api_hand():
    user = current_user()
    row, t, prefs = load_table(user)
    if t.needs_rebuy():
        return jsonify({"error": "rebuy", "state": view(t, prefs, user, row=row)}), 409
    events = t.new_hand()
    store(row, t)
    return jsonify({"events": events, "state": view(t, prefs, user, row=row)})


@app.route("/api/act", methods=["POST"])
def api_act():
    user = current_user()
    row, t, prefs = load_table(user)
    if not t.hand or t.hand.complete:
        return jsonify({"error": "no hand in progress"}), 409

    body = asked()
    action = {"action": body.get("action")}
    legal = {a["action"]: a for a in t.hand.legal_actions()}
    if not isinstance(action["action"], str) or action["action"] not in legal:
        return jsonify({"error": "not a legal action"}), 400
    if action["action"] == "call":
        action["amount"] = legal["call"]["amount"]
    if action["action"] in ("bet", "raise"):
        want = chips(body.get("to"))
        action["to"] = max(legal[action["action"]]["min"],
                           min(legal[action["action"]]["max"], want))

    events = t.hero_act(action)
    finished = t.hand.complete
    # The hand is written down now and marked afterwards. The marks used to be
    # computed here, in the answer that carries the events the browser is about
    # to pace out, so what they cost was a wait before the first bot moved.
    job = record_hand(user, row, t) if finished else None
    store(row, t)
    if job:
        start_review()
    return jsonify({
        "events": events,
        "state": view(t, prefs, user, reveal=finished, row=row),
        "review_token": job.token if job else None,
        "adaptation": review_module.adaptation_notes(t) if finished else [],
    })


@app.route("/api/review/<token>")
def api_review(token):
    """The marks for a hand, as far as they have got.

    Asking also makes sure this worker's marking thread is up. After a restart
    nobody else might, and it is what finds a hand its last owner died with.
    The numbers beside the table come along, because the marks just changed them.
    """
    job = GtoReview.query.filter_by(token=token).first()
    if not job:
        abort(404)
    if job.status != "done":
        start_review()
        db.session.refresh(job)
    user = current_user()
    row = table_row(user)
    out = {"status": job.status, "marks": job.marks}
    if job.status != "pending" and row and row.session_id == job.session_id:
        _, t, _ = load_table(user, create=False)
        if t is not None:
            out["session"] = session_stats(user, row, t)
    return jsonify(out)


@app.route("/api/review/<token>/spots")
def api_review_spots(token):
    """The solver's own questions for a hand, for a browser to answer.

    Somebody's laptop has more to spare than this box does. The spot goes out as
    text, their copy of the solver answers it on their machine, and **the answer
    is shown to them and never comes back**: a number a client worked out is a
    number a client can make up, and the record is what the statistics are
    computed from.
    """
    job = GtoReview.query.filter_by(token=token).first()
    if not job or not job.table_json:
        abort(404)                              # or the hand after it has begun
    t = table_module.Table.from_dict(json.loads(job.table_json))
    return jsonify({"streets": price.questions(t)})


@app.route("/solver/<name>")
def solver_file(name):
    """The solver itself, for the browser to run. Three files, by name."""
    if name not in ("client.js", "worker.js", "engine.js"):
        abort(404)
    return send_from_directory(os.path.join(app.root_path, "solver", "web"), name)


@app.route("/api/rebuy", methods=["POST"])
def api_rebuy():
    user = current_user()
    row, t, prefs = load_table(user)
    amount = chips(asked().get("amount")) or t.buyin
    t.rebuy(max(t.bb * 10, min(t.buyin * 5, amount)))
    store(row, t)
    return jsonify(view(t, prefs, user, row=row))


@app.route("/api/leave", methods=["POST"])
def api_leave():
    """Stand up. The record stays; the table does not."""
    user = current_user()
    row = table_row(user)
    if row:
        played = db.session.get(GtoSession, row.session_id) if row.session_id else None
        if played and not played.ended_at:
            from datetime import datetime
            played.ended_at = datetime.utcnow()
        db.session.delete(row)
        db.session.commit()
    return jsonify({"ok": True})


@app.route("/api/session/reset", methods=["POST"])
def api_session_reset():
    """Close this sit-down and start a fresh one at the full buy-in.

    Deletes the *table*, not the record: the hands already played keep their old
    ``session_id`` and stay in the lifetime numbers. What resets is the stack
    everybody is sitting behind and the session the panel counts, which is what
    "start again" means at a home game and is the only way to get back to even
    money after a bad run without rebuying twice.
    """
    user = current_user()
    row, t, prefs = load_table(user, create=False)
    if row:
        played = (db.session.get(GtoSession, row.session_id)
                  if row.session_id else None)
        if played and not played.ended_at:
            played.ended_at = datetime.utcnow()
            played.stack = t.stacks.get(t.hero, 0) if t else played.stack
        db.session.delete(row)
        db.session.commit()
    row, t, prefs = load_table(user)
    return jsonify(view(t, prefs, user, row=row))


@app.route("/api/prefs", methods=["GET", "POST"])
def api_prefs():
    user = current_user()
    if request.method == "GET":
        return jsonify(load_prefs(user))
    if not user:
        return jsonify({"error": "sign in to keep settings"}), 401
    settings = save_prefs(user, asked())
    # Stakes and seat count only take effect at a fresh sit-down, so the table
    # is torn down rather than mutated underneath a hand in progress.
    row = table_row(user)
    if row:
        db.session.delete(row)
        db.session.commit()
    return jsonify(settings)


@app.route("/api/profiles")
def api_profiles():
    user = current_user()
    prefs = load_prefs(user)
    return jsonify([b.profile.to_dict() for b in opponents_for(user, prefs)])


@app.route("/api/stats")
def api_stats():
    return jsonify(lifetime_stats(current_user()))


#: What a heartbeat may say somebody is doing here. A *key* comes off the wire
#: and one of these words comes back - the status line is drawn on a public
#: profile, so nothing a browser sends ever reaches it.
PRESENCE_WHERE = {
    "table": "At the table",
    "stats": "Reading the numbers",
}


@app.route("/api/presence", methods=["POST"])
def api_presence():
    """The heartbeat behind the green dot on cgovind.com/accounts.

    Sent on load and then once a minute while the tab is visible. Guests get a
    200 and no row: presence hangs off an account and there is nowhere to hang
    a guest's.
    """
    user = current_user()
    if not user:
        return jsonify({"ok": True})
    where = str(asked().get("where", ""))[:20]
    visits.seen(db, user.id, "gto", PRESENCE_WHERE.get(where))
    return jsonify({"ok": True})


# ---------------------------------------------------------------- the coach
#
# Everything below calls an outside service on an account of Chinmay's, which
# makes it unlike every other route here. Four things stand in front of it:
#
#   1. `is_owner` or a 404. Not a 403; a 403 confirms it is here.
#   2. One row per decision, ever. A second click on the same hand is free.
#   3. Two rolling 24-hour ceilings, checked before the call rather than after.
#   4. The call runs on a **thread**, not in the request. Three sync workers and
#      a route that blocks for half a minute is a third of the trainer gone
#      while it thinks - the same reason the bots' pauses are paced out by the
#      browser rather than slept through on the server.


#: A `pending` row older than this was abandoned by a worker that went away
#: mid-call, and nothing will ever finish it. Asking again is allowed to start
#: over rather than watching a row that is never going to move.
COACH_STALE = timedelta(seconds=180)


def coach_user():
    user = current_user()
    if not is_owner(user):
        abort(404)
    return user


def coach_spend(user, since=None):
    q = GtoCoach.query.filter(GtoCoach.user_id == user.id)
    if since:
        q = q.filter(GtoCoach.started_at >= since)
    rows = q.all()
    return {
        "answers": len(rows),
        "micros": sum(r.cost_micros or 0 for r in rows),
        "input_tokens": sum(r.input_tokens or 0 for r in rows),
        "output_tokens": sum(r.output_tokens or 0 for r in rows),
    }


def coach_usage(user):
    """What this has used, for the footer of the panel.

    The window is a rolling twenty-four hours rather than a calendar day, which
    is both simpler and the honest thing to cap on: a calendar day would want a
    timezone, and the box keeps UTC while Chinmay does not.

    ``free`` is what tells the page which of the two ceilings is the real one.
    On a paid provider the money binds and the call count never will; on the
    free tier it is exactly the other way round, and showing "$0.00 of $1.00" to
    somebody whose actual limit is requests per day would be a meter that
    reassures instead of informing.
    """
    day = coach_spend(user, since=datetime.utcnow() - timedelta(hours=24))
    life = coach_spend(user)
    return {
        "day": day, "life": life,
        "cap_micros": coach_module.daily_cap_micros(),
        "cap_calls": coach_module.daily_cap_calls(),
        "free": coach_module.is_free(),
        "provider": coach_module.provider(),
        "model": coach_module.model(),
        "effort": coach_module.effort(),
    }


def _coach_run(coach_id, contexts):
    """The call itself, off the request thread. Writes the row and the bill."""
    with app.app_context():
        row = db.session.get(GtoCoach, coach_id)
        if not row:
            db.session.remove()
            return
        try:
            answer, usage, ms = coach_module.ask(contexts)
            row.status = "done"
            row.text = answer["text"]
            row.spots_json = json.dumps(answer.get("spots") or [])
            row.ms = ms
            _store_findings(row, answer.get("findings") or [])
            row.input_tokens = usage["input_tokens"]
            row.output_tokens = usage["output_tokens"]
            row.cache_read_tokens = usage["cache_read_tokens"]
            row.cache_creation_tokens = usage["cache_creation_tokens"]
            row.cost_micros = coach_module.cost_micros(usage, row.model)
        except coach_module.CoachError as e:
            row.status, row.error = "error", str(e)
        except Exception as e:                              # pragma: no cover
            app.logger.exception("coach failed")
            row.status, row.error = "error", "%s: %s" % (type(e).__name__, e)
        try:
            db.session.commit()
        except Exception:                                   # pragma: no cover
            db.session.rollback()
        finally:
            db.session.remove()


def _store_findings(row, findings):
    """Write what the coach noticed, once, replacing anything from a past try.

    Replacing rather than appending: a decision that was asked again after a
    failure, or after a model change, must not end up counted twice. The answer
    is one row and its findings are part of it.
    """
    GtoFinding.query.filter_by(coach_id=row.id).delete()
    d = db.session.get(GtoDecision, row.decision_id)
    for f in findings:
        db.session.add(GtoFinding(
            coach_id=row.id, decision_id=row.decision_id, user_id=row.user_id,
            tag=f["tag"], label=f["label"], severity=f["severity"],
            street=d.street if d else None, model=row.model))


def coach_leaks(user, tags=None):
    """How often each tag has been seen for this account, ever.

    The whole reason ``gto_findings`` exists. Returned with every answer so a
    finding can say "the fourth time" instead of arriving as if it were new,
    which is the difference between a note and a pattern.
    """
    q = db.session.query(GtoFinding.tag, db.func.count(GtoFinding.id)) \
        .filter(GtoFinding.user_id == user.id)
    if tags:
        q = q.filter(GtoFinding.tag.in_(list(tags)))
    return dict(q.group_by(GtoFinding.tag).all())


def coach_body(user, row):
    """One answer, its findings, and how often each has happened before."""
    if not row:
        return None
    out = row.to_dict()
    found = GtoFinding.query.filter_by(coach_id=row.id) \
        .order_by(GtoFinding.id).all()
    counts = coach_leaks(user, [f.tag for f in found]) if found else {}
    out["findings"] = [dict(f.to_dict(), seen=counts.get(f.tag, 1))
                       for f in found]
    return out


@app.route("/api/coach/leaks")
def api_coach_leaks():
    """Everything the coach has ever noticed, most frequent first.

    Read-only and cheap: it is a count over one indexed column, and it is the
    thing the whole table is for.
    """
    user = coach_user()
    counts = coach_leaks(user)
    rows = []
    for tag, n in sorted(counts.items(), key=lambda kv: -kv[1]):
        last = (GtoFinding.query.filter_by(user_id=user.id, tag=tag)
                .order_by(GtoFinding.noticed_at.desc()).first())
        rows.append({"tag": tag, "count": n,
                     "label": last.label if last else None,
                     "severity": last.severity if last else None,
                     "last_seen": last.noticed_at.isoformat() if last else None})
    return jsonify({"leaks": rows, "total": sum(counts.values()),
                    "vocabulary": list(coach_module.LEAK_TAGS)})


@app.route("/api/coach", methods=["GET", "POST"])
def api_coach():
    """Ask for a second opinion on one decision, or poll for the one asked for.

    ``GET`` never starts anything, so the browser's polling cannot run up a
    bill however long it is left open.
    """
    user = coach_user()
    if request.method == "GET":
        want = request.args.get("hand", type=int)
    else:
        want = chips(asked().get("hand"))
    if not want:
        return jsonify({"error": "which hand?"}), 400

    # Every decision in the hand, in the order they were faced. One answer
    # covers all of them, because they are not independent: a flop call only
    # makes sense next to the preflop one that got there, and asking spot by
    # spot billed the same preamble once per spot to produce answers that could
    # not refer to one another.
    spots = (GtoDecision.query
             .filter_by(hand_id=want, user_id=user.id)
             .order_by(GtoDecision.id).all())
    if not spots:
        abort(404)
    d = spots[0]

    row = GtoCoach.query.filter_by(decision_id=d.id).first()

    if request.method == "GET":
        # A poll reports whatever is there and never starts anything, which is
        # what makes a drawer left open unable to run up a bill.
        return jsonify({"coach": coach_body(user, row),
                        "usage": coach_usage(user)})

    if row and row.status == "done":
        return jsonify({"coach": coach_body(user, row),
                        "usage": coach_usage(user)})
    if row and row.status == "pending" and (
            datetime.utcnow() - (row.started_at or datetime.utcnow())
            < COACH_STALE):
        return jsonify({"coach": coach_body(user, row),
                        "usage": coach_usage(user)})

    # Anything else - an `error` row, or a `pending` one a dead worker left
    # behind - falls through and is run again. An answer that did not arrive is
    # not an answer, and returning the same failure to every click would leave
    # the button permanently broken with no way back.

    if not coach_module.enabled():
        return jsonify({"error": "No API key on this box - put a GEMINI_API_KEY "
                                 "(or an ANTHROPIC_API_KEY) in gto/.env and "
                                 "restart the service."}), 503

    contexts = [x.context for x in spots if x.context]
    if not contexts:
        return jsonify({"error": "This hand was played before the coach "
                                 "existed, so it was never written down in "
                                 "full."}), 409

    # Two ceilings, and which one binds depends on who is answering. Money is
    # meaningless on a free tier and requests are what run out; on a paid one it
    # is the other way round. Both are checked, because the wrong one being
    # slack is not a reason for there to be no ceiling at all.
    usage = coach_usage(user)
    if usage["day"]["micros"] >= usage["cap_micros"]:
        return jsonify({
            "error": "You are at the daily ceiling of $%.2f. Raise "
                     "GTO_COACH_DAILY_USD or wait it out."
                     % (usage["cap_micros"] / 1_000_000.0),
            "usage": usage}), 429
    if usage["day"]["answers"] >= usage["cap_calls"]:
        return jsonify({
            "error": "That is %d answers in a day, which is the ceiling. Raise "
                     "GTO_COACH_DAILY_CALLS or wait it out."
                     % usage["cap_calls"],
            "usage": usage}), 429

    # One at a time. Not for the money - the ceiling does that - but because a
    # second thread is a second worker's worth of the process held on a call
    # that is not the trainer.
    live = GtoCoach.query.filter(
        GtoCoach.user_id == user.id, GtoCoach.status == "pending",
        GtoCoach.started_at >= datetime.utcnow() - COACH_STALE).first()
    if live and live.decision_id != d.id:
        return jsonify({"error": "Still thinking about the last one."}), 429

    if row:
        row.started_at = datetime.utcnow()
        row.status, row.error = "pending", None
        row.hand_id = want
    else:
        row = GtoCoach(decision_id=d.id, hand_id=want, user_id=user.id,
                       status="pending", model=coach_module.model(),
                       effort=coach_module.effort())
        db.session.add(row)
    db.session.commit()

    threading.Thread(target=_coach_run, args=(row.id, contexts),
                     name="coach", daemon=True).start()
    return jsonify({"coach": coach_body(user, row), "usage": usage}), 202


@app.route("/api/coach/usage")
def api_coach_usage():
    return jsonify(coach_usage(coach_user()))


# --------------------------------------------------------- the record

#: How long a marking somebody has **taken** may go without moving before it is
#: given to somebody else. Longer than the longest thing done between two
#: touches, which is solving one street. A hand that is only waiting its turn is
#: never stale, however long the queue.
REVIEW_STALE = timedelta(seconds=float(os.environ.get("GTO_REVIEW_STALE", 90)))

#: A hand that has defeated this many attempts is left marked as far as it got.
REVIEW_TRIES = 3

#: How many hands a player may have finished since before a hand of his is not
#: worth solving any more. Its marks against the table stand.
SOLVE_BEHIND = int(os.environ.get("GTO_SOLVE_BEHIND", 3))


def record_hand(user, row, t):
    """Write the finished hand down, unmarked, and return the job of marking it.

    **Everything that must not be lost is written here**, in the request that
    ended the hand: the hand, one row per decision with what was held and done,
    and the table whole. Dealing the next hand a tenth of a second later cannot
    cost any of it, because nothing after this point reads the live table.
    """
    summary = t.last_hand
    if not row.session_id or not summary:
        return None

    hand_row = GtoHand(
        session_id=row.session_id, user_id=user.id if user else None,
        hand_no=summary["hand_no"],
        position=summary["position"],
        hole=" ".join(str(c) for c in summary["hole"]),
        board=" ".join(str(c) for c in summary["board"]),
        result_cents=summary["result_cents"],
        ev_cents=(summary["ev_cents"] if summary["ev_cents"] is not None
                  else summary["result_cents"]),
        bounty_cents=summary["bounty_cents"],
        vpip=summary["vpip"], pfr=summary["pfr"],
        three_bet=summary["three_bet"],
        three_bet_chance=summary["three_bet_chance"],
        saw_flop=summary["saw_flop"], showdown=summary["showdown"],
        won=summary["won"], won_showdown=summary["won_showdown"],
        streak_after=summary["streak_after"],
    )
    db.session.add(hand_row)
    db.session.flush()

    decisions = [d for d in t.decisions if d.action is not None]
    for d in decisions:
        db.session.add(GtoDecision(
            hand_id=hand_row.id, user_id=user.id if user else None,
            street=d.street, position=d.position,
            hole=" ".join(str(c) for c in d.hole),
            board=" ".join(str(c) for c in d.board),
            node=json.dumps(d.node) if d.node else None,
            pot=d.pot, to_call=d.to_call, stack=d.stack,
            opponents=d.opponents, streak=d.streak,
            opponent=_sole_opponent(d),
            action=d.action, amount=d.amount or 0,
            verdict="pending", headline="Still being worked out.",
            context_json=json.dumps(coach_module.context(t, d)),
        ))
    if not decisions:
        return None
    # The last hand's table was kept in case the page asked for its spots. It is
    # tens of kilobytes, and nobody can be looking at that hand any more.
    (GtoReview.query.filter_by(session_id=row.session_id, status="done")
     .filter(GtoReview.table_json != "")
     .update({"table_json": ""}, synchronize_session=False))
    job = GtoReview(token=uuid.uuid4().hex, hand_id=hand_row.id,
                    user_id=user.id if user else None,
                    session_id=row.session_id, status="pending",
                    table_json=json.dumps(t.to_dict()))
    db.session.add(job)
    db.session.flush()
    return job


# ---- the queue
#
# ``gto_reviews`` is a queue, and each worker has **one** thread that takes from
# it. It used to be a thread per hand, each holding a database connection while
# it waited for a lock: fifteen hands in, every connection there was belonged to
# a queue and ordinary requests stood still for eight seconds. So here nothing
# is held while anything is computed. A job is read out, the connection goes
# back, and the answer is written in a transaction of its own.

_wake = threading.Event()
_marker = None
_marker_lock = threading.Lock()
#: ``session_id -> when`` this worker last served it, for taking turns.
_served = {}
#: How many hands a worker prices before it solves one, while both are waiting.
PRICES_PER_SOLVE = 4
_priced_since = 0


def start_review():
    """There is something in the queue. The thread is made on first use."""
    global _marker
    if os.environ.get("GTO_REVIEW_INLINE"):
        while _mark_one():
            pass
        return
    with _marker_lock:
        if _marker is None or not _marker.is_alive():
            _marker = threading.Thread(target=_mark_forever, name="marker",
                                       daemon=True)
            _marker.start()
    _wake.set()


def _mark_forever():
    """Take jobs until there are none, then look again now and then.

    Looking again is what finds the hands another worker is too busy for, and the
    ones a worker had when it was killed. It stops once it is not ``_marker``,
    which is how a test puts it away.
    """
    while _marker is threading.current_thread():
        wait = 5.0
        try:
            if _mark_one():
                continue
            with app.app_context():
                if (db.session.query(GtoReview.id)
                        .filter(GtoReview.status.in_(("pending", "solving")))
                        .first()):
                    wait = 0.5
        except Exception:                                   # pragma: no cover
            app.logger.exception("the marking queue stumbled")
        _wake.wait(wait)
        _wake.clear()


def _mark_one():
    """One step for one hand. ``False`` if there was nothing to do.

    Pricing comes first: a price is half a second and is most of what the player
    is waiting for, a solution is ten seconds of it. But not always first, or one
    person playing flat out would mean nobody's hand was ever solved. One worker
    solves at a time, so the others keep pricing.
    """
    return (_solve_one() or _price_one() if _priced_since >= PRICES_PER_SOLVE
            else _price_one() or _solve_one())


def _price_one():
    global _priced_since
    job = _claim("pending")
    if job:
        _priced_since += 1
        _attempt(job, _price_job)
    return bool(job)


def _solve_one():
    global _priced_since
    with native.one_at_a_time(0) as mine:
        job = _claim("solving") if mine else None
        if job:
            _priced_since = 0
            _attempt(job, _solve_job)
    return bool(job)


class _Job:
    """A claimed row, copied out so that no connection is held for it."""

    def __init__(self, row, owner):
        self.id, self.owner = row.id, owner
        self.session_id = row.session_id
        self.table_json, self.priced_json = row.table_json, row.priced_json


class _Lost(Exception):
    """Somebody else has the job now."""


def _claim(status):
    """Take one job that is in ``status``, or ``None``.

    The taking is a single conditional UPDATE, so however many workers want a row
    one of them gets it. **Players take turns**: each one's next job is a
    candidate, and the one this worker served longest ago goes first, so somebody
    folding twenty hands a minute waits behind himself and not in front of
    everybody else.
    """
    with app.app_context():
        free = db.or_(GtoReview.owner.is_(None),
                      GtoReview.touched_at < datetime.utcnow() - REVIEW_STALE)
        waiting = (db.session.query(GtoReview.id, GtoReview.session_id,
                                    GtoReview.tries)
                   .filter(GtoReview.status == status, free)
                   .order_by(GtoReview.id).all())
        if status == "solving":
            waiting.reverse()       # the hand he is looking at, not the one before
        first = {}
        for row in waiting:
            if status == "solving" and _moved_on(row):
                _settle(row.id, status, free)
            elif (row.tries or 0) >= REVIEW_TRIES:
                _settle(row.id, status, free)
            else:
                first.setdefault(row.session_id, row)
        for row in sorted(first.values(),
                          key=lambda r: (_served.get(r.session_id, 0.0), r.id)):
            owner = uuid.uuid4().hex
            got = (GtoReview.query.filter(GtoReview.id == row.id,
                                          GtoReview.status == status, free)
                   .update({"owner": owner, "touched_at": datetime.utcnow(),
                            "tries": (row.tries or 0) + 1},
                           synchronize_session=False))
            db.session.commit()
            if got:
                if len(_served) > 2000:
                    _served.clear()
                _served[row.session_id] = time.monotonic()
                return _Job(db.session.get(GtoReview, row.id), owner)
    return None


def _moved_on(row):
    """Whether this player has finished several hands since this one."""
    return (GtoReview.query.filter(GtoReview.session_id == row.session_id,
                                   GtoReview.id > row.id)
            .count() >= SOLVE_BEHIND)


def _settle(job_id, status, free):
    """Leave a job as it stands: solved is not coming, or it keeps failing."""
    (GtoReview.query.filter(GtoReview.id == job_id, GtoReview.status == status, free)
     .update({"status": "done", "owner": None, "priced_json": ""},
             synchronize_session=False))
    db.session.commit()


def _still_mine(job, values):
    """Write to the row, if this is still the thread that has it."""
    return (GtoReview.query.filter(GtoReview.id == job.id,
                                   GtoReview.owner == job.owner,
                                   GtoReview.status != "done")
            .update(dict(values, touched_at=datetime.utcnow()),
                    synchronize_session=False))


def _touch(job):
    with app.app_context():
        mine = _still_mine(job, {})
        db.session.commit()
    if not mine:
        raise _Lost()


def _attempt(job, work):
    try:
        work(job)
    except _Lost:
        app.logger.warning("review %s was taken over", job.id)
    except Exception:
        app.logger.exception("marking a hand failed")
        with app.app_context():
            _still_mine(job, {"owner": None})       # for another go, up to a point
            db.session.commit()


def _price_job(job):
    """Mark one hand against this table."""
    t = table_module.Table.from_dict(json.loads(job.table_json))
    hand = price.price_hand(t)
    # No price is an answer too. Asked for again in there it would take as long
    # again to not come, by which time the job is somebody else's.
    marks = review_module.review_hand(
        t, rng=random.Random(), hand=hand or False,
        iters=int(os.environ.get("GTO_REVIEW_ITERS", 2500)))
    more = price.solvable(t, hand)
    _write_marks(job, marks, "solving" if more else "done",
                 price.pack(t, hand) if more else "")


def _solve_job(job):
    """Mark it again with whatever solves. Runs with the solving slot held."""
    t = table_module.Table.from_dict(json.loads(job.table_json))
    hand = price.unpack(t, job.priced_json) or price.price_hand(t)
    price.solve_hand(t, hand, held=True, beat=lambda: _touch(job))
    _write_marks(job, review_module.review_hand(t, hand=hand or False), "done")


def _write_marks(job, marks, status, priced=""):
    """Fill in the rows ``record_hand`` left open, in the order it wrote them.

    The ids go to the page so that "ask Claude" on a mark can name the decision
    it is about, and ``n`` is the number the coach judges that spot by: the
    drawer shows the marks in this order and the answer comes back keyed on it,
    so the two line up without either end having to guess.

    **Only the owner writes, and never to a job that is done**, which is what
    keeps a job from going backwards and a late duplicate from undoing better
    marks. The row goes first, so that everything after it is in the same
    transaction as having been allowed to.
    """
    with app.app_context():
        if not _still_mine(job, {"status": status, "owner": None, "tries": 0,
                                 "priced_json": priced}):
            db.session.rollback()
            raise _Lost()
        row = db.session.get(GtoReview, job.id)
        rows = (GtoDecision.query.filter_by(hand_id=row.hand_id)
                .order_by(GtoDecision.id).all())
        out = []
        for i, (m, r) in enumerate(zip(marks, rows), 1):
            r.verdict, r.loss_bb, r.headline = m.verdict, m.loss_bb, m.headline
            r.lines_json = json.dumps([x.to_dict() for x in m.lines])
            out.append(dict(m.to_dict(), decision_id=r.id, hand_id=row.hand_id, n=i))
        row.marks_json = json.dumps(out)
        db.session.commit()


def _sole_opponent(d):
    """The one live opponent, or ``None`` if there was more than one."""
    live = [o["name"] for o in getattr(d, "opponents_in", [])
            if o["action"] != "fold"]
    return live[0] if len(live) == 1 else None


def _running_over(hands, marks):
    """Fold a set of hands and their marks into one running total."""
    running = stats_module.Running()
    for h in hands:
        result = h.result_cents or 0
        running.add_hand(result,
                         ev_cents=h.ev_cents if h.ev_cents is not None else result,
                         bounty_cents=h.bounty_cents or 0,
                         vpip=h.vpip, pfr=h.pfr, three_bet=h.three_bet,
                         three_bet_chance=h.three_bet_chance,
                         saw_flop=h.saw_flop, showdown=h.showdown,
                         won_showdown=h.won_showdown, won=h.won)
    for m in marks:
        running.add_review(m, opponent=m.opponent)
    running.error_bb = round(running.error_bb, 1)
    out = running.summary()
    out["headline"] = running.headline()
    return out


def session_stats(user, row, t=None):
    """The sit-down you are in, rather than everything you have ever played.

    Sits beside the table on every request, which is the point: a win rate you
    have to leave the table to read is one you read after the session that would
    have been changed by knowing it. It carries its own interval, and over a
    session that interval is almost always wider than the number - which is the
    honest thing for it to say and the reason `headline()` refuses a rate below
    25 hands at all.
    """
    empty = stats_module.Running().summary()
    empty["headline"] = ""
    empty["profit"] = 0
    empty["bought_in"] = 0
    # Keyed on the *session*, not the account. Hands are recorded against a
    # session whether or not anybody is signed in - `record_hand` writes a
    # `user_id` of NULL and carries on - so gating this on a user showed a
    # signed-out player an empty panel over a table they were in the middle of.
    if not (row and row.session_id):
        if t is not None:
            empty["profit"] = t.profit()
            empty["bought_in"] = t.bought_in.get(t.hero, 0)
        return empty

    hands = (GtoHand.query.filter_by(session_id=row.session_id)
             .order_by(GtoHand.played_at).all())
    ids = [h.id for h in hands]
    marks = (GtoDecision.query.filter(GtoDecision.hand_id.in_(ids)).all()
             if ids else [])
    out = _running_over(hands, marks)
    # Taken from the table rather than summed from the hands: it is the one
    # number a rebuy changes, and `stacks - bought_in` is the only honest way to
    # state it once anybody has topped up.
    out["profit"] = t.profit() if t is not None else 0
    out["bought_in"] = t.bought_in.get(t.hero, 0) if t is not None else 0
    return out


def lifetime_stats(user):
    """Everything, across every session this account has played."""
    running = stats_module.Running()
    if not user:
        return running.summary()

    # ``result_cents`` is what that one hand did, not a running total - see
    # ``Table._hand_summary``. Differencing it here (which is what this used to
    # do) charged the whole of the previous session to the first hand of the
    # next one, because profit restarts at zero at every fresh sit-down.
    hands = (GtoHand.query.filter_by(user_id=user.id)
             .order_by(GtoHand.played_at).all())
    for h in hands:
        result = h.result_cents or 0
        running.add_hand(result, ev_cents=h.ev_cents if h.ev_cents is not None else result,
                         bounty_cents=h.bounty_cents or 0,
                         vpip=h.vpip, pfr=h.pfr, three_bet=h.three_bet,
                         three_bet_chance=h.three_bet_chance,
                         saw_flop=h.saw_flop, showdown=h.showdown,
                         won_showdown=h.won_showdown, won=h.won)

    marks = GtoDecision.query.filter_by(user_id=user.id).all()
    for m in marks:
        running.add_review(m, opponent=m.opponent)
    running.error_bb = round(running.error_bb, 1)

    out = running.summary()
    out["headline"] = running.headline()
    return out


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5006)), debug=True)
