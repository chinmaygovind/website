"""CIS 1600 exam cover-page score entry: ``/cis1600/gradeinput/final26/``.

A student hands back their exam; the cover is held up to the camera; Claude
reads the Penn ID and the score box for each question; the page looks the
student up in the course's Google Sheet and shows them their roster name and
every score, big, to confirm. Space writes the scores into their row.

The sheet is the Canvas gradebook export the course already uses: one row per
student, a ``SIS User ID`` column holding the 8-digit Penn ID, one column per
question whose header ends ``Q<n>`` (``FQ1``, ``M2Q1``, ``Final Exam Q1``), a
``Total`` column, and a ``Points Possible`` row. Columns are found by header,
not position, so any of those layouts works.

**This is the one place this server calls a model**, against the rule in
CLAUDE.md, by Chinmay's choice (Dec 2026). What keeps it tolerable:

- Admins only (``accounts.admin.admin_user``). Everybody else gets the same 404
  as a typo, on every route here: the pages hold student names and grades.
- A daily call ceiling (``GRADEINPUT_DAILY_CALLS``), checked before the call.
- A short client timeout, because a call holds one of two sync gunicorn workers.

Box ``.env``: ``ANTHROPIC_API_KEY``, ``GRADEINPUT_SHEET_ID``,
``GOOGLE_SERVICE_ACCOUNT_FILE`` (share the sheet with that account's email, as
an editor), optional ``GRADEINPUT_SHEET_TAB`` (default: the first tab).
Without the sheet settings covers still read; confirming answers 503.
"""

import base64
import datetime
import json
import os
import re
import secrets
import threading
from urllib import parse as urlparse

from flask import Blueprint, Response, abort, current_app, jsonify, request, send_file, session, url_for
from itsdangerous import BadSignature, URLSafeTimedSerializer

bp = Blueprint("gradeinput", __name__)

EXAMS = {
    # exam slug -> max points per question, in order. The cover's table.
    "final26": [7, 9, 7, 11, 11, 10, 9, 8, 11, 12, 15],
}
MODEL = "claude-opus-5-5"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/"

# ponytail: per-worker in-memory counter (2 workers => real ceiling is 2x); move
# to the database if it ever has to be exact.
_calls = {"day": None, "n": 0}
_calls_lock = threading.Lock()


class SheetError(Exception):
    """Something a TA can act on, said in words."""


@bp.before_request
def _admin_only():
    if request.endpoint == "gradeinput.cam" and _pair_from_token(request.args.get("t", "")):
        return  # the phone: it holds a signed pairing link instead of a login
    from accounts.admin import admin_user
    if admin_user() is None:
        abort(404)


# --------------------------------------------------------------------------
# Phone pairing: the page's QR code is a signed link to /cam for one pair id.
# The phone posts photos there; the laptop page polls /photo for them. Files,
# not memory, because the two requests can land on different gunicorn workers.
# --------------------------------------------------------------------------

def _signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt="gradeinput-cam")


def _pair_from_token(t):
    try:
        return _signer().loads(t, max_age=24 * 3600)
    except BadSignature:
        return None


def _photo_path(pair):
    if not re.fullmatch(r"[\w-]{8,32}", pair or ""):
        abort(404)
    d = os.path.join(current_app.instance_path, "gradeinput")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, pair + ".jpg")


def _exam(slug):
    if slug not in EXAMS:
        abort(404)
    return EXAMS[slug]


# --------------------------------------------------------------------------
# The numbers
# --------------------------------------------------------------------------

def check(maxes, scores, written_total):
    """Problems with a cover's numbers, as human-readable strings. Empty = good."""
    problems = []
    for i, (s, m) in enumerate(zip(scores, maxes), 1):
        if s is None:
            problems.append("Q%d is blank" % i)
        elif not 0 <= s <= m:
            problems.append("Q%d is %g, outside 0 to %d" % (i, s, m))
    if written_total is None:
        problems.append("No written total")
    elif None not in scores and abs(sum(scores) - written_total) > 1e-9:
        problems.append("Scores add to %g but the written total is %g" % (sum(scores), written_total))
    return problems


# --------------------------------------------------------------------------
# The sheet: pure helpers over a list of rows, then the two network calls
# --------------------------------------------------------------------------

def columns(header, n):
    """Column indexes for the Penn ID, name, questions 1..n and total."""
    norm = [str(h).strip().lower() for h in header]
    qs = {}
    for i, h in enumerate(norm):
        m = re.search(r"q(\d+)$", h)
        if m and int(m.group(1)) not in qs:
            qs[int(m.group(1))] = i
    missing = [q for q in range(1, n + 1) if q not in qs]
    if "sis user id" not in norm:
        raise SheetError("The sheet has no \"SIS User ID\" column")
    if missing:
        raise SheetError("The sheet has no column for Q%s" % ", Q".join(map(str, missing)))
    total = next((i for i, h in enumerate(norm) if "total" in h), None)
    return {"id": norm.index("sis user id"), "name": norm.index("student") if "student" in norm else None,
            "q": [qs[q] for q in range(1, n + 1)], "total": total}


def find_student(rows, penn_id, maxes):
    """The student's row: 1-based sheet row number, roster name, scores already there."""
    cols = columns(rows[0] if rows else [], len(maxes))
    pp = next((r for r in rows if r and str(r[0]).strip().lower() == "points possible"), None)
    if pp:
        have = [_num(_cell(pp, c)) for c in cols["q"]]
        if have != [float(m) for m in maxes]:
            raise SheetError("The sheet's Points Possible row doesn't match this exam's question maxes")
    want = re.sub(r"\D", "", str(penn_id))
    if not want:
        raise SheetError("No Penn ID to look up")
    hits = [i for i, r in enumerate(rows) if i and re.sub(r"\D", "", str(_cell(r, cols["id"]))) == want]
    if not hits:
        raise SheetError("Penn ID %s isn't in the sheet" % want)
    if len(hits) > 1:
        raise SheetError("Penn ID %s is in the sheet twice" % want)
    r = rows[hits[0]]
    existing = [_cell(r, c) for c in cols["q"]]
    return {"row": hits[0] + 1, "name": str(_cell(r, cols["name"])) if cols["name"] is not None else "",
            "filled": any(str(v).strip() for v in existing), "cols": cols,
            "total_is_formula": str(_cell(r, cols["total"])).startswith("=") if cols["total"] is not None else True}


def _cell(row, i):
    return row[i] if i is not None and i < len(row) else ""


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _a1(col):
    """0-based column index -> A1 letters."""
    s = ""
    col += 1
    while col:
        col, r = divmod(col - 1, 26)
        s = chr(65 + r) + s
    return s


def _session():
    sheet_id = os.environ.get("GRADEINPUT_SHEET_ID")
    key_file = os.environ.get("GOOGLE_SERVICE_ACCOUNT_FILE")
    if not sheet_id or not key_file:
        raise SheetError("The Google Sheet is not set up yet")
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_file(
        key_file, scopes=["https://www.googleapis.com/auth/spreadsheets"])
    return AuthorizedSession(creds), sheet_id


def _tab(s, sheet_id):
    tab = os.environ.get("GRADEINPUT_SHEET_TAB")
    if tab:
        return tab
    r = s.get(SHEETS + sheet_id, params={"fields": "sheets.properties.title"}, timeout=15)
    if r.status_code != 200:
        raise SheetError("Google Sheets said %d: %s" % (r.status_code, r.text[:200]))
    return r.json()["sheets"][0]["properties"]["title"]


def _q(tab):
    return "'%s'" % tab.replace("'", "''")


def sheet_rows():
    """Every row of the tab, formulas as written (so a formula total is not overwritten)."""
    s, sheet_id = _session()
    tab = _tab(s, sheet_id)
    r = s.get(SHEETS + sheet_id + "/values/" + urlparse.quote(_q(tab)),
              params={"valueRenderOption": "FORMULA"}, timeout=15)
    if r.status_code != 200:
        raise SheetError("Google Sheets said %d: %s" % (r.status_code, r.text[:200]))
    return r.json().get("values", [])


def sheet_write(cells):
    """Write {(row, col): value} cells (1-based row, 0-based col) in one call."""
    s, sheet_id = _session()
    tab = _q(_tab(s, sheet_id))
    data = [{"range": "%s!%s%d" % (tab, _a1(c), r), "values": [[v]]} for (r, c), v in cells.items()]
    resp = s.post(SHEETS + sheet_id + "/values:batchUpdate",
                  json={"valueInputOption": "RAW", "data": data}, timeout=15)
    if resp.status_code != 200:
        raise SheetError("Google Sheets said %d: %s" % (resp.status_code, resp.text[:200]))


# --------------------------------------------------------------------------
# The model
# --------------------------------------------------------------------------

def _schema():
    num = {"anyOf": [{"type": "number"}, {"type": "null"}]}
    return {
        "type": "object",
        "properties": {
            "name": {"type": "string"},
            "penn_id": {"type": "string"},
            "scores": {"type": "array", "items": num},
            "written_total": num,
            "notes": {"type": "string"},
        },
        "required": ["name", "penn_id", "scores", "written_total", "notes"],
        "additionalProperties": False,
    }


def _prompt(maxes):
    rows = ", ".join("Q%d max %d" % (i, m) for i, m in enumerate(maxes, 1))
    return (
        "This is the front page of a handwritten CIS 1600 exam. Read it exactly; never guess.\n"
        "name and penn_id (8 digits): as handwritten, \"\" if unreadable. Read each Penn ID digit carefully.\n"
        "The score table has one row per question (%s), each with score boxes, and a Total row.\n"
        "scores: one number per question in order, the score written in that question's boxes "
        "(null if blank or unreadable). If more than one box in a row has a number, use the "
        "right-most one and say so in notes.\n"
        "written_total: the number written in the Total row (null if blank).\n"
        "notes: anything uncertain or illegible, or \"\"." % rows
    )


def read_cover(jpeg, maxes):
    import anthropic

    today = datetime.date.today()
    limit = int(os.environ.get("GRADEINPUT_DAILY_CALLS", "400"))
    with _calls_lock:
        if _calls["day"] != today:
            _calls.update(day=today, n=0)
        if _calls["n"] >= limit:
            return None, "Daily limit of %d reads reached" % limit
        _calls["n"] += 1

    client = anthropic.Anthropic(timeout=25.0, max_retries=1)
    kw = dict(
        model=MODEL, max_tokens=4000,
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": _schema()}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                         "data": base64.standard_b64encode(jpeg).decode()}},
            {"type": "text", "text": _prompt(maxes)}]}],
    )
    try:
        try:
            r = client.messages.create(**kw, speed="fast")
        except anthropic.APIStatusError as e:
            if e.status_code not in (400, 403, 429):
                raise
            r = client.messages.create(**kw)
    except anthropic.APIError as e:
        return None, "Model error: %s" % e
    if r.stop_reason == "refusal":
        return None, "The model declined to read this page; enter it by hand"
    text = next((b.text for b in r.content if b.type == "text"), "")
    return json.loads(text), None


# --------------------------------------------------------------------------
# Routes
# --------------------------------------------------------------------------

@bp.route("/cis1600/gradeinput/<slug>/")
def page(slug):
    maxes = _exam(slug)
    pair = session.setdefault("gradeinput_pair", secrets.token_urlsafe(12))
    cam = "https://%s%s" % (request.host, url_for("gradeinput.cam", slug=slug, t=_signer().dumps(pair)))
    return (PAGE.replace("__MAXES__", json.dumps(maxes)).replace("__SLUG__", slug)
            .replace("__PAIR__", json.dumps(pair)).replace("__CAM__", json.dumps(cam)))


@bp.route("/cis1600/gradeinput/qrcode.js")
def qrcode_js():
    return send_file(os.path.join(os.path.dirname(os.path.abspath(__file__)), "drive/static/js/vendor/qrcode.js"))


@bp.route("/cis1600/gradeinput/<slug>/cam", methods=["GET", "POST"])
def cam(slug):
    _exam(slug)
    pair = _pair_from_token(request.args.get("t", ""))
    if pair is None:  # an admin without a token: nothing to pair with
        abort(404)
    if request.method == "GET":
        return CAM_PAGE
    jpeg = request.get_data()
    if not jpeg or len(jpeg) > 10_000_000:
        return jsonify(error="Send one JPEG under 10MB"), 400
    path = _photo_path(pair)
    with open(path + ".tmp", "wb") as f:
        f.write(jpeg)
    os.replace(path + ".tmp", path)  # the laptop never sees half a file
    return jsonify(ok=True)


@bp.route("/cis1600/gradeinput/<slug>/photo")
def photo(slug):
    """The phone's newest photo, once: it is deleted as it is handed over."""
    _exam(slug)
    path = _photo_path(request.args.get("p", ""))
    try:
        with open(path, "rb") as f:
            data = f.read()
        os.remove(path)
    except FileNotFoundError:
        return "", 204
    return Response(data, mimetype="image/jpeg")


def _lookup(penn_id, maxes):
    """Roster info for the page, or the reason there is none. Never raises."""
    try:
        st = find_student(sheet_rows(), penn_id, maxes)
        return {"name": st["name"], "row": st["row"], "filled": st["filled"]}, None
    except SheetError as e:
        return None, str(e)


@bp.route("/cis1600/gradeinput/<slug>/read", methods=["POST"])
def read(slug):
    maxes = _exam(slug)
    jpeg = request.get_data()
    if not jpeg or len(jpeg) > 10_000_000:
        return jsonify(error="Send one JPEG under 10MB"), 400
    data, err = read_cover(jpeg, maxes)
    if err:
        return jsonify(error=err), 502
    data["scores"] = (list(data["scores"]) + [None] * len(maxes))[:len(maxes)]
    data["problems"] = check(maxes, data["scores"], data["written_total"])
    data["roster"], data["roster_error"] = _lookup(data["penn_id"], maxes)
    return jsonify(data)


@bp.route("/cis1600/gradeinput/<slug>/lookup")
def lookup(slug):
    """Re-look-up after a TA corrects a misread Penn ID on the page."""
    roster, err = _lookup(request.args.get("penn_id", ""), _exam(slug))
    return jsonify(roster=roster, roster_error=err)


@bp.route("/cis1600/gradeinput/<slug>/submit", methods=["POST"])
def submit(slug):
    maxes = _exam(slug)
    d = request.get_json(silent=True) or {}
    try:
        scores = [None if s is None else float(s) for s in d.get("scores", [])]
        total = None if d.get("written_total") is None else float(d["written_total"])
    except (TypeError, ValueError):
        return jsonify(error="Scores must be numbers"), 400
    if len(scores) != len(maxes):
        return jsonify(error="Expected %d scores" % len(maxes)), 400
    problems = check(maxes, scores, total)
    if problems:  # re-checked here: the page's check is a convenience, this is the gate
        return jsonify(error="; ".join(problems)), 400
    try:
        st = find_student(sheet_rows(), d.get("penn_id", ""), maxes)  # fresh: rows may have moved
        if st["filled"] and not d.get("overwrite"):
            return jsonify(error="%s already has scores in the sheet" % st["name"], filled=True), 409
        cells = {(st["row"], c): s for c, s in zip(st["cols"]["q"], scores)}
        if st["cols"]["total"] is not None and not st["total_is_formula"]:
            cells[(st["row"], st["cols"]["total"])] = total
        sheet_write(cells)
    except SheetError as e:
        return jsonify(error=str(e)), 503
    return jsonify(ok=True, name=st["name"], row=st["row"])


PAGE = r"""<!doctype html><html lang=en><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name=robots content=noindex><title>Grade input</title><style>
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;background:#f6f6f4;color:#1c1c1e;font:18px/1.4 -apple-system,system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;gap:12px}
.top h1{font-size:15px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#8e8e93;margin:0}
#capture{display:flex;gap:36px;align-items:center}#qr svg{display:block;width:240px;height:240px}
#capture h2{font-size:34px;font-weight:800;letter-spacing:-.5px;margin:4px 0 10px;line-height:1.15}
#hint{color:#636366}#shot{display:none;max-width:100%;max-height:50vh;border-radius:14px;margin-top:16px}
#flash{position:fixed;inset:0;background:#fff;opacity:0;pointer-events:none}#flash.go{animation:fl .4s ease-out}
@keyframes fl{from{opacity:.9}to{opacity:0}}
kbd{font:inherit;font-weight:700;border:1.5px solid currentColor;border-radius:6px;padding:0 6px}
#conf{display:none}
.card{background:#fff;border-radius:20px;padding:28px 32px;box-shadow:0 1px 3px rgba(0,0,0,.06);margin-bottom:16px}
.ask{font-size:15px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#8e8e93}
#who{font-size:56px;font-weight:800;letter-spacing:-1px;line-height:1.1;margin:4px 0}
.idrow{display:flex;gap:10px;align-items:center;color:#636366;font-size:20px}
.idrow input{font:inherit;width:9.5em;padding:4px 8px;border:1px solid #e5e5ea;border-radius:8px}
#scores{display:grid;grid-template-columns:repeat(auto-fit,minmax(78px,1fr));gap:10px}
.t{background:#f2f2f7;border-radius:14px;padding:10px 6px;text-align:center}
.t label{display:block;font-size:14px;color:#8e8e93;font-weight:600}
.t input{display:block;width:100%;font:inherit;font-size:34px;font-weight:700;text-align:center;border:0;background:transparent;padding:0}
.t span{display:block;font-size:16px;color:#8e8e93}.t.bad{background:#ffe5e3;outline:2px solid #ff3b30}
.tot{display:flex;align-items:baseline;gap:14px;margin-top:20px;font-size:22px}
.tot b{font-size:64px;letter-spacing:-2px}.tot input{font:inherit;width:3em;border:1px solid #e5e5ea;border-radius:8px;padding:2px 6px}
.msg{padding:14px 18px;border-radius:12px;margin-top:12px;font-weight:600}.msg:empty{display:none}
.ok{background:#e8f8ec;color:#1d7a33}.no{background:#fff4cc;color:#7a5a00}.err{background:#ffe5e3;color:#a1150b}
.keys{display:flex;gap:12px}.keys button{flex:1;font:inherit;font-weight:700;padding:18px;border:0;border-radius:14px;cursor:pointer}
#yes{background:#1c1c1e;color:#fff}#yes:disabled{opacity:.25;cursor:default}#retake{background:#e5e5ea;color:#1c1c1e}
#done{position:fixed;inset:0;background:#30d158;color:#fff;display:none;flex-direction:column;align-items:center;justify-content:center;
 font-size:44px;font-weight:800;text-align:center;padding:24px}#done.on{display:flex;animation:pop .35s cubic-bezier(.2,1.4,.4,1)}
@keyframes pop{from{opacity:0;transform:scale(.9)}}
.busy #hint{animation:pulse 1s ease-in-out infinite;color:#1c1c1e;font-weight:700}@keyframes pulse{50%{opacity:.5}}
</style><main>
<div class=top><h1>CIS 1600 __SLUG__</h1></div>
<div id=capture class=card><div id=qr></div><div><div class=ask>Phone camera</div>
 <h2>Scan this with your phone, then photograph the cover there</h2><div id=hint>Waiting for a photo…</div><img id=shot alt=""></div></div>
<div id=conf>
 <div class=card><div class=ask>Is this you?</div><div id=who></div>
  <div class=idrow>Penn ID <input id=pid inputmode=numeric autocomplete=off></div>
  <div id=rmsg class=msg></div></div>
 <div class=card><div id=scores></div>
  <div class=tot><span>Total</span><b id=sum></b><span id=of></span><span style="margin-left:auto;font-size:16px;color:#8e8e93">written on cover</span><input id=wt inputmode=decimal></div>
  <div id=nmsg class="msg no"></div><div id=cmsg class=msg></div></div>
 <div class=keys><button id=retake>Retake <kbd>Esc</kbd></button><button id=yes>Looks right <kbd>Space</kbd></button></div>
</div></main>
<div id=flash></div><div id=done></div><script src="../qrcode.js"></script><script>
const PAIR=__PAIR__,CAM=__CAM__,MAX=__MAXES__,BASE=location.pathname.replace(/\/?$/,"/"),$=id=>document.getElementById(id);
const num=v=>String(v).trim()===""?null:Number(v),TOTAL=MAX.reduce((a,b)=>a+b,0);
let stage="capture",roster=null,busy=false,filled=false;
scores.innerHTML=MAX.map((m,i)=>`<div class=t id=t${i}><label for=q${i}>Q${i+1}</label><input id=q${i} inputmode=decimal><span>/${m}</span></div>`).join("");
of.textContent="/ "+TOTAL;
const qc=qrcode(0,"M");qc.addData(CAM);qc.make();qr.innerHTML=qc.createSvgTag(6,2);
const WAIT="Waiting for a photo…";
// The phone posts to /cam; poll for it whenever we're waiting for a cover.
function poll(){if(stage!=="capture"||busy)return setTimeout(poll,600);
 fetch(BASE+"photo?p="+encodeURIComponent(PAIR)).then(r=>r.status===200?r.blob():null).then(b=>{if(b)readBlob(b)})
 .catch(()=>{}).finally(()=>setTimeout(poll,600))}
poll();
function show(s){stage=s;capture.style.display=s==="capture"?"":"none";conf.style.display=s==="confirm"?"block":"none"}
function sc(){return MAX.map((_,i)=>num($("q"+i).value))}
function setMsg(el,cls,t){el.className="msg "+cls;el.textContent=t||""}
function verify(){const s=sc(),t=num(wt.value),p=[];
 s.forEach((x,i)=>{const bad=x===null||isNaN(x)||x<0||x>MAX[i];$("t"+i).classList.toggle("bad",bad);if(bad)p.push("Q"+(i+1))});
 const sm=s.reduce((a,b)=>a+(b||0),0);sum.textContent=sm;let m;
 if(p.length)m="Check "+p.join(", ");else if(t===null||isNaN(t))m="No written total on the cover";
 else if(Math.abs(sm-t)>1e-9)m="Scores add to "+sm+" but the cover says "+t;
 else if(!roster)m="Not matched to a student in the sheet";
 setMsg(cmsg,m?"err":"ok",m||"Total checks out"+(filled?" (this will overwrite scores already in the sheet)":""));
 yes.disabled=!!m||busy;return !m}
function setRoster(r,err){roster=r;filled=!!(r&&r.filled);
 who.textContent=r?r.name:"?";
 setMsg(rmsg,r?(r.filled?"no":""):"err",r?(r.filled?"Already has scores in the sheet. Space will overwrite them.":""):err);verify()}
document.addEventListener("input",e=>{if(e.target.id==="pid")return;verify()});
let lt;pid.addEventListener("input",()=>{clearTimeout(lt);lt=setTimeout(()=>fetch(BASE+"lookup?penn_id="+encodeURIComponent(pid.value))
 .then(r=>r.json()).then(d=>setRoster(d.roster,d.roster_error)),400)});
function readBlob(j){busy=true;document.body.classList.add("busy");
 flash.classList.remove("go");void flash.offsetWidth;flash.classList.add("go");
 if(shot.src)URL.revokeObjectURL(shot.src);shot.src=URL.createObjectURL(j);shot.style.display="block";
 hint.textContent="Reading…";
 fetch(BASE+"read",{method:"POST",body:j}).then(r=>r.json()).then(d=>{
  if(d.error){hint.textContent=d.error+". Take the photo again";return}
  pid.value=d.penn_id||"";d.scores.forEach((s,i)=>$("q"+i).value=s===null?"":s);wt.value=d.written_total===null?"":d.written_total;
  setMsg(nmsg,"no",d.notes||"");show("confirm");setRoster(d.roster,d.roster_error||"Couldn't look up the sheet")})
 .catch(e=>hint.textContent="Error: "+e).finally(()=>{busy=false;document.body.classList.remove("busy");shot.style.display="none";
  if(stage==="capture"&&hint.textContent==="Reading…")hint.textContent=WAIT})}
function back(){show("capture");hint.textContent=WAIT}
function save(){if(!verify()||busy)return;busy=true;yes.disabled=true;yes.firstChild.textContent="Saving… ";
 fetch(BASE+"submit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
  penn_id:pid.value,scores:sc(),written_total:num(wt.value),overwrite:filled})}).then(r=>r.json()).then(d=>{
  if(d.error){setMsg(cmsg,"err",d.error);return}
  done.innerHTML="✓<br>Saved "+d.name.replace(/[&<>]/g,"");done.classList.add("on");
  setTimeout(()=>{done.classList.remove("on");back()},1300)})
 .catch(e=>setMsg(cmsg,"err","Error: "+e)).finally(()=>{busy=false;yes.firstChild.textContent="Looks right ";verify()})}
yes.onclick=save;retake.onclick=back;
document.addEventListener("keydown",e=>{const typing=e.target.tagName==="INPUT";
 if(e.key==="Enter"&&typing){e.target.blur();return}
 if(e.key==="Escape"){if(typing)e.target.blur();if(stage==="confirm")back();return}
 if(e.code!=="Space"||typing||e.repeat)return;e.preventDefault();
 if(stage==="confirm")save()});
</script>"""


CAM_PAGE = r"""<!doctype html><html lang=en><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name=robots content=noindex><title>Exam camera</title><style>
html,body{margin:0;height:100%;background:#000;overflow:hidden;font:600 17px -apple-system,system-ui,sans-serif}
video{width:100%;height:100dvh;object-fit:cover;display:block}
#b{position:fixed;left:50%;bottom:calc(32px + env(safe-area-inset-bottom));transform:translateX(-50%);width:84px;height:84px;
 border-radius:50%;border:5px solid #fff;background:rgba(255,255,255,.35);transition:transform .1s}
#b:active{transform:translateX(-50%) scale(.88)}
#m{position:fixed;left:50%;top:calc(18px + env(safe-area-inset-top));transform:translateX(-50%);background:rgba(0,0,0,.6);
 color:#fff;padding:9px 18px;border-radius:22px;white-space:nowrap;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#m.ok{background:#30d158}#m.err{background:#ff3b30}
#f{position:fixed;inset:0;background:#fff;opacity:0;pointer-events:none}#f.go{animation:fl .4s ease-out}
@keyframes fl{from{opacity:.9}to{opacity:0}}
</style><video id=v autoplay playsinline muted></video><div id=m>Fill the frame with the cover</div>
<button id=b aria-label="Take photo"></button><div id=f></div><canvas id=c hidden></canvas><script>
navigator.mediaDevices.getUserMedia({video:{facingMode:"environment",width:{ideal:3840},height:{ideal:2160}}})
 .then(s=>v.srcObject=s).catch(e=>{m.className="err";m.textContent="Camera error: "+e});
let busy=false;
b.onclick=()=>{if(busy||!v.videoWidth)return;busy=true;
 f.classList.remove("go");void f.offsetWidth;f.classList.add("go");if(navigator.vibrate)navigator.vibrate(30);
 const k=Math.min(1,2000/Math.max(v.videoWidth,v.videoHeight));c.width=v.videoWidth*k;c.height=v.videoHeight*k;
 c.getContext("2d").drawImage(v,0,0,c.width,c.height);m.className="";m.textContent="Sending…";
 c.toBlob(j=>fetch(location.href,{method:"POST",body:j}).then(r=>{if(!r.ok)throw r.status;
  m.className="ok";m.textContent="✓ Sent, check the laptop"})
 .catch(e=>{m.className="err";m.textContent=e===404?"Link expired, scan the QR again":"Didn't send, try again"})
 .finally(()=>busy=false),"image/jpeg",.85)};
</script>"""
