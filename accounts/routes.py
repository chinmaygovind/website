"""Every page under /accounts.

Three groups, and the middle one is the reason the other two exist:

* **Public** - the directory and ``/accounts/<username>``. Anybody can read
  anybody's profile. The stats on it are already on four public leaderboards;
  what is *not* on it is the email address, which is the only thing here that
  was ever private.
* **Yours** - settings, reachable by the cog that only appears on your own
  profile. Changing an email or a password needs the current password typed
  again, because a session cookie is left behind on shared machines and the
  account is worth more than the convenience.
* **Getting back in** - forgot, reset, confirm. These are the ones the four
  games' login screens link to, and the only pages here that a logged-out
  stranger is expected to use.

The session cookie is the games'. There is no separate accounts login state.
"""

import hashlib
import hmac
import os
import secrets
import sys
from datetime import datetime, timedelta
from types import SimpleNamespace
from urllib.parse import urlsplit

from flask import (Blueprint, abort, current_app, jsonify, redirect,
                   render_template, request, send_from_directory, session, url_for)
from sqlalchemy import func, or_, text
from werkzeug.security import generate_password_hash

from . import avatars, gamestats, mail, naming, places, presence, tokens
from .models import EmailCode, User, UserProfile, db

bp = Blueprint("accounts", __name__, url_prefix="/accounts",
               template_folder="templates", static_folder="static",
               static_url_path="/accounts/static")

DIRECTORY_PAGE = 60


# ---------------------------------------------------------------------------
# Who is asking
# ---------------------------------------------------------------------------

def current_user():
    uid = session.get("user_id")
    return db.session.get(User, uid) if uid else None


def _secret():
    return current_app.config["SECRET_KEY"]


def _find(ident):
    """The account a typed username-or-email means. Neither is case sensitive,
    which is the rule registration already holds usernames to."""
    return User.query.filter(or_(func.lower(User.username) == ident.lower(),
                                 func.lower(User.email) == ident.lower())).first()


def _avatar_dir():
    return current_app.config["AVATAR_DIR"]


def _profile(user, create=False):
    """The user's profile row, made on first write rather than on first read.

    Most accounts have never opened this page, and a row per account that says
    nothing is a row that has to be joined for ever after. ``create=True`` is
    only ever passed by something about to write to it.
    """
    if user.profile is None and create:
        user.profile = UserProfile()
    return user.profile


@bp.app_template_filter("usdate")
def _usdate(value):
    """9/22/2024. Written out here rather than with strftime because ``%-m`` is
    a glibc extension - correct on the box, wrong on anything else."""
    if not value:
        return ""
    return "%d/%d/%d" % (value.month, value.day, value.year)


@bp.app_template_filter("shortdate")
def _shortdate(value):
    """8/2, or 8/2/25 once it is not this year - a list of recent games is read
    for its order, and four digits of year on every row is four digits of noise."""
    if not value:
        return ""
    if value.year == datetime.utcnow().year:
        return "%d/%d" % (value.month, value.day)
    return "%d/%d/%02d" % (value.month, value.day, value.year % 100)


@bp.app_template_filter("shortstamp")
def _shortstamp(value):
    """8/2 | 14:23:05 - the date, and the clock time it actually happened at.

    A list of recent games is read for its order, which the date alone gives -
    but two games on the same evening are the same row twice without the time,
    and "when did I set that" is the whole question somebody scrolling this is
    asking. Rendered in UTC, because that is what the database holds and what
    is right with no JavaScript; the script at the foot of the profile rewrites
    it into the reader's own timezone, the same way Drive's records table does.

    24-hour on purpose: it is the same width before and after that script
    lands, where an AM/PM stamp is two characters wider and makes the whole
    column jump as the page settles.
    """
    if not value:
        return ""
    return "%s | %02d:%02d:%02d" % (_shortdate(value), value.hour,
                                    value.minute, value.second)


@bp.app_template_filter("ordinal")
def _ordinal(n):
    if n is None:
        return ""
    if 10 <= (n % 100) <= 20:
        return "%dth" % n
    return "%d%s" % (n, {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th"))


@bp.app_context_processor
def _inject():
    """Things every accounts template needs, including on the error pages."""
    return {
        "me": current_user(),
        "places": places,
        "avatars": avatars,
        "now": datetime.utcnow(),
        # The chat service whose dock `base.html` loads. Empty turns it off.
        "chat_url": os.environ.get("CHAT_URL", "https://chat.cgovind.com").rstrip("/"),
    }


def _status_for(conn, user_ids):
    """``{user_id: {"online", "text", "accent"}}`` for a page of people.

    One query for the whole page, like the ratings beside it. The wording lives
    in ``presence.py`` and the row in ``visits.py``, so a page only ever asks
    for the finished sentence.

    ``visits`` lives at the repo root next to ``app.py`` rather than in this
    package, because four other services have their own copy of it and this one
    must stay the same file. Imported here rather than at module scope so the
    accounts pages still load in a checkout where it is missing - a profile
    without a dot is a profile, and an ImportError is a 500.
    """
    try:
        import visits
    except ImportError:                                  # pragma: no cover
        return {}
    out = {}
    for user_id, entry in visits.presence_for(conn, user_ids).items():
        online, text = presence.line_for(entry)
        out[user_id] = {"online": online, "text": text,
                        "accent": presence.accent_for(entry)}
    return out


# ---------------------------------------------------------------------------
# Public: the directory and a profile
# ---------------------------------------------------------------------------

@bp.route("/")
def directory():
    """Everybody, newest account last, with all four ratings on one row.

    Bots are excluded - they have accounts because the games needed somewhere
    to hang a rating, not because they are people - and so is any account with
    no rating anywhere *and* no profile, which is what a registration that
    never went anywhere looks like.

    **And so are the accounts a game portal made.** Somebody arriving at Drive
    through CrazyGames gets a real account here - same table, same leaderboard,
    same profile page - but they did not come to cgovind.com and did not choose
    a name on it, and this list is meant to be people you might go and play
    with. If Drive does well there, an unfiltered directory would be a page of
    strangers called `cg-9f3a1c2b` with the eleven people this site is actually
    for somewhere underneath. Their profiles still work and a leaderboard still
    links to them: it is the *roll call* they are off, not the site.

    Raw SQL through `_table_exists` for the reason `gamestats.py` gives at
    length: `drive_portal_users` belongs to a service that may not be installed
    on this box at all, and a missing game is an ordinary state a page must
    render rather than a 500.
    """
    q = (request.args.get("q") or "").strip()
    users = User.query.filter(User.is_bot.isnot(True))
    if gamestats.table_exists(db.session.connection(), "drive_portal_users"):
        users = users.filter(
            text("users.id NOT IN (SELECT user_id FROM drive_portal_users)"))
    if q:
        like = "%%%s%%" % q.lower()
        users = (users.outerjoin(UserProfile, UserProfile.user_id == User.id)
                 .filter(or_(func.lower(User.username).like(like),
                             func.lower(UserProfile.display_name).like(like))))
    users = users.order_by(User.created_at.asc()).limit(DIRECTORY_PAGE * 4).all()

    conn = db.session.connection()
    ratings = gamestats.ratings_for(conn, [u.id for u in users])
    status = _status_for(conn, [u.id for u in users])
    rows = [{"user": u, "ratings": ratings.get(u.id, {}),
             "status": status.get(u.id)} for u in users]
    # Somebody who has played something goes above somebody who has not; within
    # each, the order is when they joined, which is the only neutral one.
    rows.sort(key=lambda r: (0 if r["ratings"] else 1, r["user"].created_at or datetime.min))

    return render_template("accounts/directory.html", rows=rows, q=q,
                           games=gamestats.GAMES)


@bp.route("/<username>")
def profile(username):
    user = User.query.filter(func.lower(User.username) == username.lower()).first()
    if user is None:
        abort(404)
    # One canonical spelling per profile, so a link is one link.
    if user.username != username:
        return redirect(url_for("accounts.profile", username=user.username), code=301)

    conn = db.session.connection()
    blocks = gamestats.for_user(conn, user.id)
    # Where they are right now, read the same way the game figures are: one
    # query, off the table every service writes to.
    status = _status_for(conn, [user.id]).get(user.id)
    active = request.args.get("game")
    if active not in {b["key"] for b in blocks}:
        # Open on the game they have played most, which is the one a visitor
        # came to look at. Everything else is a click away and none of it moves.
        active = max(blocks, key=lambda b: (b["played"], b["elo"] or 0))["key"]

    return render_template("accounts/profile.html", user=user, blocks=blocks,
                           active=active, status=status,
                           is_me=(current_user() is not None
                                  and current_user().id == user.id))


@bp.route("/avatar/<name>")
def avatar(name):
    """Serve a stored avatar.

    The name is content-stamped, so it can be cached for a year: a new picture
    is a new name and the old one simply stops being linked. ``is_safe_name``
    re-checks the shape rather than trusting a column four other services can
    write to.
    """
    if not avatars.is_safe_name(name):
        abort(404)
    directory = _avatar_dir()
    if not os.path.isfile(os.path.join(directory, name)):
        abort(404)
    resp = send_from_directory(directory, name)
    resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp


# ---------------------------------------------------------------------------
# Signing in
# ---------------------------------------------------------------------------

def _next():
    """Where to send someone once they are signed in: the page that sent them here.

    Only a path on this site or an https address on cgovind.com or one of its
    subdomains (chat, gto) is followed. Anything else is dropped, or the login
    page would bounce a freshly signed-in visitor to whatever site a link named.
    """
    nxt = request.args.get("next") or request.form.get("next") or ""
    if "\\" in nxt or any(ord(c) < 32 for c in nxt):
        return ""
    if nxt.startswith("/") and not nxt.startswith("//"):
        return nxt
    u = urlsplit(nxt)
    host = (u.hostname or "").lower()
    if u.scheme == "https" and (host == "cgovind.com" or host.endswith(".cgovind.com")):
        return nxt
    return ""


@bp.route("/signin")
def signin():
    """Log in and sign up are one page, switched in place by its script."""
    nxt = _next()
    if current_user():
        return redirect(nxt or url_for("accounts.profile",
                                       username=current_user().username))
    game = request.args.get("from")
    return render_template("accounts/login.html", next=nxt,
                           mode="register" if "signup" in request.args else "login",
                           forgot="forgot" in request.args,
                           game=game if game in RESET_FROM else None)


@bp.route("/login", methods=["GET", "POST"])
def login():
    """The same credentials as every game - this just sets the same cookie.
    GET is the old address of the sign-in page, linked from the games."""
    nxt = _next()
    if request.method == "GET":
        return redirect(url_for("accounts.signin", next=nxt or None))

    ident = (request.form.get("username") or "").strip()
    password = request.form.get("password") or ""
    user = _find(ident)
    if not user or not user.check_password(password):
        return render_template("accounts/login.html", next=nxt, mode="login",
                               error="Wrong username or password.",
                               ident=ident), 401
    _sign_in(user)
    return redirect(nxt or url_for("accounts.profile", username=user.username))


CODE_TTL = timedelta(minutes=15)
CODE_TRIES = 5
RESEND_AFTER = timedelta(seconds=30)
SENDS_PER_IP_HOUR = 8


def _code_hash(purpose, email, code):
    key = current_app.config["SECRET_KEY"].encode()
    msg = "%s:%s:%s" % (purpose, email, code)
    return hmac.new(key, msg.encode(), hashlib.sha256).hexdigest()


def _issue(purpose, email, **fields):
    """Store a fresh code for `email` and return it, or (None, why) when it is
    too soon to send another or this address has asked for too many."""
    now = datetime.utcnow()
    row = db.session.get(EmailCode, (purpose, email))
    if row and now - row.sent_at < RESEND_AFTER:
        return None, "Code already sent. Give it 30 seconds before asking again."
    ip = _client_ip()
    if EmailCode.query.filter(EmailCode.ip == ip,
                              EmailCode.sent_at > now - timedelta(hours=1)).count() >= SENDS_PER_IP_HOUR:
        return None, "Too many codes from here. Try again in an hour."
    digits = "%06d" % secrets.randbelow(10 ** 6)
    row = row or EmailCode(purpose=purpose, email=email)
    for k, v in fields.items():
        setattr(row, k, v)
    row.ip, row.sent_at, row.tries = ip, now, 0
    row.code_hash = _code_hash(purpose, email, digits)
    db.session.add(row)
    db.session.commit()
    return digits, None


def _redeem(purpose, email, code):
    """The row this code unlocks (deleted, so it works once), or (None, why)."""
    row = db.session.get(EmailCode, (purpose, email))
    if not row or datetime.utcnow() - row.sent_at > CODE_TTL or row.tries >= CODE_TRIES:
        return None, "That code has expired. Send a new one."
    if not hmac.compare_digest(row.code_hash, _code_hash(purpose, email, code)):
        row.tries += 1
        db.session.commit()
        return None, "That's not the code."
    found = SimpleNamespace(username=row.username, password_hash=row.password_hash)
    db.session.delete(row)
    db.session.commit()
    return found, None


def _client_ip():
    return (request.headers.get("X-Forwarded-For") or request.remote_addr or "").split(",")[0].strip()


def _signup_problem(username, email, password):
    """(message, status) for a sign-up that cannot go ahead, else None. 409 for
    "somebody already has that", 400 for "that is not a valid one", which is
    the split the four games' own register routes already make."""
    error = (naming.check_username(username) or naming.check_email(email)
             or naming.check_password(password))
    if error:
        return error, 400
    if User.query.filter(func.lower(User.username) == username.lower()).first():
        return ("That username is taken. If it's yours, log in - the same "
                "account works on every game here."), 409
    if User.query.filter(func.lower(User.email) == email).first():
        return "There's already an account with that email address. Log in instead.", 409
    return None


@bp.route("/register", methods=["GET", "POST"])
def register():
    """Two steps, both JSON: without a `code` it checks the form and mails a
    code; with one it checks the code and makes the account."""
    nxt = _next()
    if request.method == "GET":
        return redirect(url_for("accounts.signin", signup=1, next=nxt or None))

    email = (request.form.get("email") or "").strip().lower()
    code = (request.form.get("code") or "").strip()

    if not code:
        username = (request.form.get("username") or "").strip()
        password = request.form.get("password") or ""
        problem = _signup_problem(username, email, password)
        if problem:
            return jsonify(error=problem[0]), problem[1]
        digits, why = _issue("signup", email, username=username,
                             password_hash=generate_password_hash(password))
        if why:
            return jsonify(error=why), 429
        if not mail.signup_code(email, digits):
            return jsonify(error="Couldn't send the email. Try again in a minute."), 502
        return jsonify(sent=True)

    pending, why = _redeem("signup", email, code)
    if why:
        return jsonify(error=why), 400
    # Checked again: somebody may have taken the name while the email was in flight.
    if User.query.filter(func.lower(User.username) == pending.username.lower()).first() \
            or User.query.filter(func.lower(User.email) == email).first():
        return jsonify(error="That username or email was just taken. Start again."), 409
    user = User(username=pending.username, email=email, password_hash=pending.password_hash)
    db.session.add(user)
    db.session.commit()
    _sign_in(user)
    return jsonify(redirect=nxt or url_for("accounts.settings"))


@bp.route("/logout")
def logout():
    session.pop("user_id", None)
    session.pop("guest_name", None)
    return redirect(url_for("accounts.directory"))


def _sign_in(user):
    session.permanent = True
    session["user_id"] = user.id
    session.pop("guest_name", None)


def _require_login():
    user = current_user()
    if user is None:
        return None, redirect(url_for("accounts.login", next=request.full_path))
    return user, None


# ---------------------------------------------------------------------------
# Yours: settings
# ---------------------------------------------------------------------------

@bp.route("/settings")
def settings():
    user, bounce = _require_login()
    if bounce:
        return bounce
    pinned, rest = places.picker_countries()
    return render_template("accounts/settings.html", user=user,
                           profile=user.profile,
                           pinned_countries=pinned, countries=rest,
                           states=places.US_STATES,
                           notice=request.args.get("ok"),
                           error=request.args.get("err"))


def _back(ok=None, err=None, anchor=None):
    """Back to the settings page, saying how it went.

    An error rolls the session back explicitly rather than trusting the request
    to end without a commit. The profile form is one save of four fields, and
    the checks are spread through it - the display name is assigned before the
    country is validated, and validating it runs a query, which flushes the
    assignment. Nothing after an error path commits today, so leaving it would
    work; it would work by coincidence, and the coincidence is one added line
    away from becoming a form that half-saves.
    """
    if err:
        db.session.rollback()
    url = url_for("accounts.settings")
    if ok:
        url += "?ok=" + ok
    elif err:
        url += "?err=" + err
    return redirect(url + ("#" + anchor if anchor else ""))


@bp.route("/settings/profile", methods=["POST"])
def save_profile():
    """Display name, where you're from, and which flag.

    The picture used to be part of this form and is not any more. Cropping it
    ends in a decision of its own - "use this one" - and having said that, being
    told the picture is not actually saved until you scroll past the country and
    press a second button is the wrong answer. So the crop dialog saves it, and
    this form is the three fields that genuinely are one thought.
    """
    user, bounce = _require_login()
    if bounce:
        return bounce
    profile = _profile(user, create=True)

    name = (request.form.get("display_name") or "").strip()
    if name:
        error = naming.check_display_name(name)
        if error:
            return _back(err=error)
        folded = naming.fold(name)
        clash = UserProfile.query.filter(UserProfile.display_name_lc == folded,
                                         UserProfile.user_id != user.id).first()
        if clash:
            return _back(err="Somebody is already using that display name.")
        # A display name may not be somebody else's username either - that is
        # the impersonation the uniqueness rule is actually about.
        taken = User.query.filter(func.lower(User.username) == folded,
                                  User.id != user.id).first()
        if taken:
            return _back(err="That name belongs to another account.")
        profile.display_name = name
        profile.display_name_lc = folded
    else:
        # Clearing it falls back to the username, which is never taken.
        profile.display_name = None
        profile.display_name_lc = None

    country = (request.form.get("country") or "").strip().lower()
    if country and country not in places.COUNTRY_NAMES:
        return _back(err="That isn't a country we have a flag for.")
    state = (request.form.get("us_state") or "").strip().upper()
    if state and state not in places.US_STATE_NAMES:
        return _back(err="That isn't a US state we have a flag for.")
    profile.country = country or None
    # A state is only meaningful under the US; keeping one against another
    # country would fly the wrong flag the moment somebody moved.
    profile.us_state = state if country == "us" else None
    profile.flag_pref = ("state" if request.form.get("flag_pref") == "state"
                         and profile.us_state else "country")

    profile.updated_at = datetime.utcnow()
    db.session.commit()
    return _back(ok="Profile saved.")


@bp.route("/settings/avatar", methods=["POST"])
def save_avatar():
    """Take the cropped picture and answer in JSON.

    Its own endpoint because the crop dialog is its own decision: the page
    swaps the picture in place and says so, rather than sending you back to a
    reloaded form to look for what changed.

    The crop happens in the browser, so what arrives is already square - and is
    still decoded, cropped, resized and re-encoded here exactly as before. A
    client that crops is a convenience, not evidence about the bytes.
    """
    user, bounce = _require_login()
    if bounce:
        # A JSON caller wants a fact, not somebody else's login page.
        return jsonify({"ok": False, "error": "You're not logged in any more."}), 401

    upload = request.files.get("avatar")
    if not upload or not upload.filename:
        return jsonify({"ok": False, "error": "No picture was sent."}), 400

    profile = _profile(user, create=True)
    try:
        stored = avatars.store(_avatar_dir(), user.id, upload.read())
    except avatars.AvatarError as exc:
        db.session.rollback()
        return jsonify({"ok": False, "error": str(exc)}), 400
    if profile.avatar and profile.avatar != stored:
        avatars.remove(_avatar_dir(), profile.avatar)
    profile.avatar = stored
    profile.updated_at = datetime.utcnow()
    db.session.commit()
    return jsonify({"ok": True, "url": url_for("accounts.avatar", name=stored)})


@bp.route("/settings/avatar/remove", methods=["POST"])
def remove_avatar():
    """Also JSON, so removing and replacing feel like the same kind of thing.

    Hands back what the default looks like, since taking a picture away means
    putting the initial back and the page has to draw it without a reload.
    """
    user, bounce = _require_login()
    if bounce:
        return jsonify({"ok": False, "error": "You're not logged in any more."}), 401
    profile = _profile(user)
    if profile and profile.avatar:
        avatars.remove(_avatar_dir(), profile.avatar)
        profile.avatar = None
        profile.updated_at = datetime.utcnow()
        db.session.commit()
    return jsonify({"ok": True, "url": None,
                    "initial": avatars.initial_for(user.display),
                    "colour": avatars.colour_for(user.username)})


@bp.route("/settings/password", methods=["POST"])
def change_password():
    user, bounce = _require_login()
    if bounce:
        return bounce

    if not user.check_password(request.form.get("current") or ""):
        return _back(err="That isn't your current password.", anchor="security")
    new = request.form.get("new") or ""
    error = naming.check_password(new)
    if error:
        return _back(err=error, anchor="security")
    if new != (request.form.get("confirm") or ""):
        return _back(err="The two new passwords don't match.", anchor="security")

    user.set_password(new)
    db.session.commit()
    # Not a question, a warning: if this was not them, this is how they find out.
    mail.password_changed_notice(user.email, user.display)
    return _back(ok="Password changed.", anchor="security")


@bp.route("/settings/email", methods=["POST"])
def change_email():
    """Ask for an address change. Nothing moves until the new address answers."""
    user, bounce = _require_login()
    if bounce:
        return bounce

    if not user.check_password(request.form.get("current") or ""):
        return _back(err="That isn't your current password.", anchor="security")
    new = (request.form.get("email") or "").strip().lower()
    error = naming.check_email(new)
    if error:
        return _back(err=error, anchor="security")
    if new == (user.email or "").lower():
        return _back(err="That's already your email address.", anchor="security")
    if User.query.filter(func.lower(User.email) == new, User.id != user.id).first():
        return _back(err="Another account already uses that address.", anchor="security")

    link = url_for("accounts.confirm_email", t=tokens.make_email_change(_secret(), user, new),
                   _external=True)
    mail.confirm_new_email(new, user.display, link)
    return _back(ok="Check %s for a link to confirm it. Until you do, your "
                    "address stays as it is." % new, anchor="security")


@bp.route("/confirm-email")
def confirm_email():
    try:
        user, new_email = tokens.read_email_change(
            _secret(), request.args.get("t", ""),
            lambda uid: db.session.get(User, uid))
    except ValueError as exc:
        return render_template("accounts/message.html", title="That link didn't work",
                               body=str(exc)), 400

    # Re-check at the last moment: the address could have been taken by somebody
    # else in the day since the link went out.
    if User.query.filter(func.lower(User.email) == new_email, User.id != user.id).first():
        return render_template(
            "accounts/message.html", title="That address is taken",
            body="Another account has claimed %s since this link was sent." % new_email), 409

    old = user.email
    user.email = new_email
    db.session.commit()
    mail.email_changed_notice(old, user.display, new_email)
    _sign_in(user)
    return render_template("accounts/message.html", title="Email address changed",
                           body="Your account now uses %s. We've let %s know, in "
                                "case that wasn't you." % (new_email, old),
                           link=url_for("accounts.settings"), link_text="Back to settings")


# ---------------------------------------------------------------------------
# Getting back in
# ---------------------------------------------------------------------------

# Each game's "Forgot your password?" link says where it came from, so the email
# can name the game. Anything else is ignored rather than echoed into a letter.
RESET_FROM = {"conductor": "Conductor", "ers": "Egyptian Rat Screw",
              "kot": "King of Tokyo", "drive": "Drive"}


@bp.route("/forgot", methods=["GET", "POST"])
def forgot():
    """The forgot box on the sign-in page: mails a login code and a reset link.

    Asking always answers `sent`, whatever happens - sent, too soon, no such
    account, mail server down. Anything else turns this into a way of asking
    which email addresses have accounts here. GET is the old page's address,
    which the four games' login screens still link to.
    """
    if request.method == "GET":
        return redirect(url_for("accounts.signin", forgot=1,
                                **{"from": request.args.get("from")} if request.args.get("from") in RESET_FROM else {}))

    ident = (request.form.get("username") or "").strip()
    code = (request.form.get("code") or "").strip()
    user = _find(ident)
    usable = user and user.email and not user.is_bot

    if code:
        if not usable:
            return jsonify(error="That's not the code."), 400
        _, why = _redeem("login", user.email.lower(), code)
        if why:
            return jsonify(error=why), 400
        _sign_in(user)
        return jsonify(redirect=_next() or url_for("accounts.profile", username=user.username))

    did = "nothing to send"
    if usable:
        digits, why = _issue("login", user.email.lower(), username=user.username)
        if digits:
            link = url_for("accounts.reset", t=tokens.make_reset(_secret(), user), _external=True)
            mail.password_reset(user.email, user.display, link, digits,
                                RESET_FROM.get(request.form.get("from")))
            did = "sent a code and a reset"
        else:
            did = "held back: %s" % why
    elif not user and not naming.check_email(ident):
        # An address with no account still gets a letter, saying so. The page
        # cannot (it would answer "who has an account?"), and silence left
        # people waiting on a link that was never coming.
        # ponytail: mails any address typed in, unthrottled, as the Secret
        # Santa sign-up does. Add a per-address cooldown if it gets abused.
        mail.no_account(ident, url_for("accounts.signin", signup=1, _external=True))
        did = "no account, told the address"
    # The visitor is told the same thing every time, so this line is the only
    # place that says which of these happened.
    print("[accounts] forgot: %s" % did, file=sys.stderr, flush=True)
    return jsonify(sent=True)


@bp.route("/reset", methods=["GET", "POST"])
def reset():
    token = request.args.get("t") or request.form.get("t") or ""
    try:
        user = tokens.read_reset(_secret(), token,
                                 lambda uid: db.session.get(User, uid))
    except ValueError as exc:
        return render_template("accounts/message.html", title="That link didn't work",
                               body=str(exc), link=url_for("accounts.forgot"),
                               link_text="Send a new one"), 400

    if request.method == "GET":
        return render_template("accounts/reset.html", t=token, user=user)

    new = request.form.get("new") or ""
    error = naming.check_password(new)
    if not error and new != (request.form.get("confirm") or ""):
        error = "The two passwords don't match."
    if error:
        return render_template("accounts/reset.html", t=token, user=user,
                               error=error), 400

    user.set_password(new)
    db.session.commit()
    _sign_in(user)                       # straight in, rather than back to a form
    return render_template("accounts/message.html", title="Password set",
                           body="You're logged in.",
                           link=url_for("accounts.profile", username=user.username),
                           link_text="Go to your profile")


# ---------------------------------------------------------------------------
# The one thing the games ask this service for
# ---------------------------------------------------------------------------

@bp.route("/me.json")
def me_json():
    """Who is logged in, for the landing page's corner link, which is a static
    file and cannot read the session. `.json` so `visits.py` skips it -
    otherwise every load of the landing page would log a second page view."""
    u = current_user()
    return jsonify({"username": u.username} if u else None)


@bp.route("/api/profile/<username>")
def api_profile(username):
    """Display name and flag for one account, as JSON.

    Not used by the games - they read the same table directly, since they are
    already connected to it - but it is the honest way for anything that is not
    to ask, and it is how the profile page's own links are checked in tests.
    """
    user = User.query.filter(func.lower(User.username) == username.lower()).first()
    if not user:
        return jsonify({"error": "No such account."}), 404
    p = user.profile
    flag = places.flag_of(p.country if p else None,
                          p.us_state if p else None,
                          bool(p and p.flag_pref == "state"))
    return jsonify({
        "username": user.username,
        "display": user.display,
        "flag": flag[0] if flag else None,
        "flag_alt": flag[1] if flag else None,
        "profile_url": url_for("accounts.profile", username=user.username),
    })
