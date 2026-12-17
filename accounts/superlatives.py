"""CIS 1600 Fall 2026 staff superlatives: one ballot per cgovind.com account.

The page is static (`site/cis1600/superlatives-26/`); this is its JSON. The
staff list and the questions live here so the page and the validation cannot
disagree. Voting needs a login; sending again replaces your ballot. Only an
admin (see `admin.admin_user`) or a username in `RESULTS_VIEWERS` sees the tallies.
"""

import json
from collections import Counter
from datetime import datetime

from flask import Blueprint, jsonify, request

from .admin import admin_user
from .models import User, db
from .routes import current_user

bp = Blueprint("superlatives", __name__, url_prefix="/cis1600/superlatives-26/api")

LOGIN = "/accounts/login?next=/cis1600/superlatives-26/"

STAFF = [
    "Abhay Bhaskar", "Gurmehr Singh Bindra", "Jacob Brodkey", "David Fu", "Henry Gaudet",
    "Chinmay Govind", "Tina Hou", "Aaditya Kadam", "Timothy Kong", "Manny Levine",
    "Kate Li", "Anika Madan", "Megan Mann", "Jan Mejía-Toro", "Rajas Nanda",
    "Nneka Okigbo", "Jonathan Pei", "Nicholas Tarsis", "Justin Xia", "Alex Yang",
    "Vincent Zhang", "Max Zhang", "Ava Zhao",
]

NEW_TAS = ["Abhay Bhaskar", "Ava Zhao", "Justin Xia", "Timothy Kong", "Tina Hou"]

ALIASES = {
    "Alex Yang": "Chuhua Chukka", "David Fu": "DF DFu", "Manny Levine": "Emanuel",
    "Max Zhang": "Maxwell", "Megan Mann": "Meg", "Jan Mejía-Toro": "Mejia Toro Mario",
    "Nicholas Tarsis": "Nick",
}

# Non-admin usernames (lowercase) who may see the tallies; nothing else on the site.
RESULTS_VIEWERS = {"nokigbo"}

RIZZ = [n for n in STAFF if n not in ("David Fu", "Nicholas Tarsis")]

# Who each kind of question may name. "duo" is two picks.
POOL = {"pick": STAFF, "duo": STAFF, "new": NEW_TAS, "rizz": RIZZ}

# (title, kind, asks why)
QUESTIONS = [
    ("Most active chatter during grading", "pick", False),
    ("Most likely to never leave staff", "pick", False),
    ("Most likely to leave staff", "pick", False),
    ("Most cracked new TA", "new", False),
    ("Most likely to warm your heart", "pick", False),
    ("Most likely to get hazed", "pick", False),
    ("Most likely to want to haze others", "pick", False),
    ("Biggest drama queen/king", "pick", False),
    ("Most likely to not grade during grading", "pick", False),
    ("Harshest grader", "pick", False),
    ("Most likely to be found in Towne at 3am", "pick", False),
    ("Most likely to have a line out the door at OH", "pick", False),
    ("Most likely to show up late to their own recitation", "pick", False),
    ("Most likely to get fired", "pick", False),
    ("Most likely to get asked out by a student", "pick", False),
    ("Most likely to be mistaken for a student", "pick", False),
    ("Most likely to marry another TA", "pick", False),
    ("Most likely to have a building named after them", "pick", False),
    ("Most likely for Rajiv to not know they're a TA", "pick", False),
    ("Most unique voice", "pick", False),
    ("Best drip", "pick", False),
    ("Most brainrotted", "pick", False),
    ("Most chronically online", "pick", False),
    ("Most likely to start a fight then lose", "pick", False),
    ("Most likely to not wave to you on Locust", "pick", False),
    ("Most likely to become next head TA", "pick", False),
    ("Most likely to commit a white collar crime", "pick", False),
    ("Most likely to drop out for a startup", "pick", False),
    ("Most likely to become famous", "pick", False),
    ("Most likely to be the students' favorite TA", "pick", False),
    ("Most likely to take home to your parents", "pick", True),
    ("Biggest red flag", "pick", True),
    ("Most rizz", "rizz", True),
    ("Least rizz", "rizz", True),
    ("Best dynamic duo", "duo", True),
]


class SuperlativeBallot(db.Model):
    __tablename__ = "superlative_ballots"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, unique=True, nullable=False)
    answers = db.Column(db.Text, nullable=False)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


def clean(raw):
    """Keep only valid answers: {"3": "Name"}, {"29": ["A", "B"]}, {"3why": "text"}."""
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    for i, (_, kind, why) in enumerate(QUESTIONS):
        v = raw.get(str(i))
        pool = POOL[kind]
        if kind == "duo":
            if (isinstance(v, list) and len(v) == 2 and all(p in pool for p in v)
                    and v[0] != v[1]):
                out[str(i)] = sorted(v)
        elif v in pool:
            out[str(i)] = v
        w = raw.get("%dwhy" % i)
        if why and isinstance(w, str) and w.strip():
            out["%dwhy" % i] = w.strip()[:500]
    return out


def tally(ballots, voters=None):
    """Per question: [[name, votes, [voter, ...]], ...] most first, and the reasons given and by whom."""
    voters = voters or [""] * len(ballots)
    res = []
    for i, (title, kind, _) in enumerate(QUESTIONS):
        votes, who, whys = Counter(), {}, []
        for b, voter in zip(ballots, voters):
            v = b.get(str(i))
            if v and kind == "duo":
                v = " & ".join(v)
            if v:
                votes[v] += 1
                who.setdefault(v, []).append(voter)
            if b.get("%dwhy" % i):
                whys.append({"pick": v, "why": b["%dwhy" % i], "who": voter})
        res.append({"q": title, "votes": [[n, c, who[n]] for n, c in votes.most_common()], "whys": whys})
    return res


def can_see_results(user):
    """True for a site admin or a username in RESULTS_VIEWERS."""
    if admin_user() is not None:
        return True
    return bool(user) and not user.is_bot and (user.username or "").lower() in RESULTS_VIEWERS


def _mine(user):
    return SuperlativeBallot.query.filter_by(user_id=user.id).first() if user else None


@bp.get("/status")
def status():
    user = current_user()
    mine = _mine(user)
    out = {"user": user.display if user else None, "login": LOGIN, "staff": STAFF, "aliases": ALIASES,
           "questions": [{"q": q, "kind": k, "why": w, "pool": POOL[k] if POOL[k] is not STAFF else None}
                         for q, k, w in QUESTIONS],
           "answers": json.loads(mine.answers) if mine else None,
           "count": SuperlativeBallot.query.count(), "admin": admin_user() is not None}
    if can_see_results(user):
        rows = SuperlativeBallot.query.all()
        names = {u.id: u.display for u in User.query.filter(User.id.in_([b.user_id for b in rows]))}
        out["results"] = tally([json.loads(b.answers) for b in rows], [names.get(b.user_id, "?") for b in rows])
    return jsonify(out)


@bp.post("/vote")
def vote():
    user = current_user()
    if user is None:
        return jsonify(error="Log in first.", login=LOGIN), 401
    answers = clean((request.get_json(silent=True) or {}).get("answers"))
    if not answers:
        return jsonify(error="Pick somebody for at least one."), 400
    mine = _mine(user) or SuperlativeBallot(user_id=user.id)
    mine.answers = json.dumps(answers)
    db.session.add(mine)
    db.session.commit()
    return jsonify(ok=True, answers=answers)
