"""The CIS 1600 cover-page entry (``gradeinput.py``).

The gate first: the page holds student names and grades and spends a model key,
so anybody but an admin must get the ordinary 404 on every route. Then the
total check, and finding the right student and the right cells in a sheet laid
out like the course's Canvas gradebook exports.
"""

import pytest

import gradeinput
from gradeinput import SheetError

PASSWORD = "hunter2hunter2"
BASE = "/cis1600/gradeinput/final26/"
MAXES = gradeinput.EXAMS["final26"]
QS = ["FQ%d" % i for i in range(1, 12)]
HEADER = ["Student", "ID", "SIS User ID", "SIS Login ID", "Section", "Recitation"] + QS + ["Final Exam Total"]
ROWS = [
    HEADER,
    ["Points Possible", "", "", "", "", ""] + MAXES + [110],
    ["Lovelace, Ada", "6880001", "12345678", "ada", "CIS 1600-001", "210"],
    ["Turing, Alan", "6880002", "87654321", "alan", "CIS 1600-001", "203"] + [1] * 11 + ["=SUM(G4:Q4)"],
]
GOOD = {"penn_id": "12345678", "scores": list(MAXES), "written_total": sum(MAXES)}


@pytest.fixture
def as_admin(client, make_user):
    make_user("chinmay", password=PASSWORD)
    assert client.post("/accounts/login", data={"username": "chinmay", "password": PASSWORD}).status_code == 302


@pytest.fixture
def sheet(monkeypatch):
    """A fake sheet: reads return ROWS, writes are recorded."""
    writes = []
    monkeypatch.setattr(gradeinput, "sheet_rows", lambda: [list(r) for r in ROWS])
    monkeypatch.setattr(gradeinput, "sheet_write", writes.append)
    monkeypatch.setattr(gradeinput, "read_cover", lambda jpeg, maxes: (
        {"name": "Ada L", "penn_id": "1234 5678", "scores": list(MAXES), "written_total": sum(MAXES), "notes": ""}, None))
    return writes


@pytest.mark.parametrize("method,path", [("get", ""), ("post", "read"), ("post", "submit"), ("get", "lookup"),
                                         ("get", "photo?p=abcdefgh1234"), ("post", "cam?t=forged"), ("get", "cam")])
def test_stranger_and_non_admin_get_404(client, logged_in, sheet, method, path):
    assert getattr(client, method)(BASE + path).status_code == 404
    logged_in("alice")
    assert getattr(client, method)(BASE + path).status_code == 404
    assert sheet == []


def test_admin_gets_the_page(client, as_admin):
    resp = client.get(BASE)
    assert resp.status_code == 200
    assert b"[7, 9, 7, 11, 11, 10, 9, 8, 11, 12, 15]" in resp.data
    assert "\u00b7".encode() not in resp.data  # site rule: no middle dots


def test_unknown_exam_is_404(client, as_admin):
    assert client.get("/cis1600/gradeinput/nope/").status_code == 404


def test_check():
    assert gradeinput.check([7, 9], [7, 9], 16) == []
    assert gradeinput.check([7, 9], [7, 9], 15) == ["Scores add to 16 but the written total is 15"]
    assert gradeinput.check([7, 9], [8, None], None) == ["Q1 is 8, outside 0 to 7", "Q2 is blank", "No written total"]
    assert gradeinput.check([7, 9], [3.5, 4.5], 8) == []


@pytest.mark.parametrize("header", [
    ["Student", "SIS User ID"] + QS + ["Final Exam Total"],
    ["Student", "SIS User ID"] + ["Final Exam Q%d" % i for i in range(1, 12)] + ["Final Exam Total Score"],
    ["Student", "SIS User ID"] + ["M2Q%d" % i for i in range(1, 12)] + ["Midterm 2 Total"],
])
def test_columns_by_header_in_every_past_layout(header):
    cols = gradeinput.columns(header, 11)
    assert cols["id"] == 1 and cols["name"] == 0
    assert cols["q"] == list(range(2, 13)) and cols["total"] == 13


def test_columns_says_what_is_missing():
    with pytest.raises(SheetError, match="Q11"):
        gradeinput.columns(["SIS User ID"] + QS[:10], 11)
    with pytest.raises(SheetError, match="SIS User ID"):
        gradeinput.columns(QS, 11)


def test_find_student():
    st = gradeinput.find_student(ROWS, "1234-5678", MAXES)
    assert (st["row"], st["name"], st["filled"], st["total_is_formula"]) == (3, "Lovelace, Ada", False, False)
    st = gradeinput.find_student(ROWS, "87654321", MAXES)
    assert (st["row"], st["filled"], st["total_is_formula"]) == (4, True, True)
    with pytest.raises(SheetError, match="isn't in the sheet"):
        gradeinput.find_student(ROWS, "11111111", MAXES)
    with pytest.raises(SheetError, match="twice"):
        gradeinput.find_student(ROWS + [ROWS[2]], "12345678", MAXES)
    with pytest.raises(SheetError, match="Points Possible"):
        gradeinput.find_student(ROWS, "12345678", [1] * 11)


def test_a1():
    assert [gradeinput._a1(c) for c in (0, 25, 26, 27, 51, 52)] == ["A", "Z", "AA", "AB", "AZ", "BA"]


def test_read_finds_the_roster_name(client, as_admin, sheet):
    d = client.post(BASE + "read", data=b"\xff\xd8jpeg").get_json()
    assert d["problems"] == [] and d["roster"] == {"name": "Lovelace, Ada", "row": 3, "filled": False}


def test_submit_writes_the_students_cells(client, as_admin, sheet):
    assert client.post(BASE + "submit", json=GOOD).get_json() == {"ok": True, "name": "Lovelace, Ada", "row": 3}
    (cells,) = sheet
    assert cells == {**{(3, 6 + i): float(m) for i, m in enumerate(MAXES)}, (3, 17): float(sum(MAXES))}


def test_submit_never_overwrites_a_formula_total(client, as_admin, sheet):
    body = dict(GOOD, penn_id="87654321", overwrite=True)
    assert client.post(BASE + "submit", json=body).status_code == 200
    (cells,) = sheet
    assert (4, 17) not in cells and len(cells) == 11


def test_submit_wont_overwrite_scores_unless_asked(client, as_admin, sheet):
    resp = client.post(BASE + "submit", json=dict(GOOD, penn_id="87654321"))
    assert resp.status_code == 409 and sheet == []


@pytest.mark.parametrize("bad", [
    {"written_total": 1},
    {"scores": MAXES[:-1]},
    {"scores": [m + 1 for m in MAXES], "written_total": sum(MAXES) + len(MAXES)},
    {"scores": ["x"] * len(MAXES)},
])
def test_submit_refuses_bad_numbers(client, as_admin, sheet, bad):
    assert client.post(BASE + "submit", json=dict(GOOD, **bad)).status_code == 400
    assert sheet == []


def test_submit_unknown_student_is_refused(client, as_admin, sheet):
    resp = client.post(BASE + "submit", json=dict(GOOD, penn_id="11111111"))
    assert resp.status_code == 503 and sheet == []


def test_no_sheet_configured_is_503_not_a_crash(client, as_admin, monkeypatch):
    monkeypatch.delenv("GRADEINPUT_SHEET_ID", raising=False)
    resp = client.post(BASE + "submit", json=GOOD)
    assert resp.status_code == 503
    assert "not set up" in resp.get_json()["error"]


def test_phone_pairing(client, as_admin):
    import re

    page = client.get(BASE).get_data(as_text=True)
    cam = re.search(r'CAM="https://[^/]+([^"]+)"', page).group(1)
    pair = re.search(r'PAIR="([^"]+)"', page).group(1)
    assert client.get(BASE + "photo?p=" + pair).status_code == 204

    client.get("/accounts/logout")  # the phone has no login, only the signed link
    assert client.get(cam).status_code == 200
    assert client.post(cam, data=b"\xff\xd8photo").get_json() == {"ok": True}
    assert client.post(cam.replace("t=", "t=x")).status_code == 404  # tampered token
    assert client.get(BASE + "photo?p=" + pair).status_code == 404   # photos are admin-only

    client.post("/accounts/login", data={"username": "chinmay", "password": PASSWORD})
    resp = client.get(BASE + "photo?p=" + pair)
    assert resp.status_code == 200 and resp.data == b"\xff\xd8photo"
    assert client.get(BASE + "photo?p=" + pair).status_code == 204  # handed over once
    assert client.get(BASE + "photo?p=../../etc").status_code == 404
