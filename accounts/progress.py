"""Saved progress for the study pages that need a login: one JSON blob per account and page.

The page merges before it writes (it GETs, folds in what it has, then POSTs), so
this only stores. A new page is a new name in `PAGES`.
"""

import json
from datetime import datetime

from flask import Blueprint, abort, jsonify, request

from .models import db
from .routes import current_user

bp = Blueprint("progress", __name__, url_prefix="/accounts/api/progress")

PAGES = {"per-guide"}
MAX_BYTES = 64 * 1024


class StudyProgress(db.Model):
    __tablename__ = "study_progress"
    user_id = db.Column(db.Integer, primary_key=True, autoincrement=False)
    page = db.Column(db.String(40), primary_key=True)
    data = db.Column(db.Text, nullable=False)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


@bp.route("/<page>", methods=["GET", "POST"])
def progress(page):
    if page not in PAGES:
        abort(404)
    user = current_user()
    if user is None:
        return jsonify(error="Log in first."), 401
    row = db.session.get(StudyProgress, (user.id, page))
    if request.method == "GET":
        resp = jsonify(user=user.id, data=json.loads(row.data) if row else {})
        resp.headers["Cache-Control"] = "no-store"
        return resp
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Send a JSON object."), 400
    text = json.dumps(data)
    if len(text) > MAX_BYTES:
        return jsonify(error="Too much to save."), 413
    db.session.merge(StudyProgress(user_id=user.id, page=page, data=text, updated_at=datetime.utcnow()))
    db.session.commit()
    return jsonify(ok=True)
