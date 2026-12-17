from accounts.superlatives import QUESTIONS, STAFF, clean

API = "/cis1600/superlatives-26/api/"
DUO = len(QUESTIONS) - 1


def test_clean_keeps_only_staff_and_real_questions():
    out = clean({"0": "Kate Li", "1": "Not A TA", "99": "Kate Li", "0why": "x",
                 "30why": " because ", str(DUO): ["Kate Li", "Ava Zhao"], "2": ["Kate Li"]})
    assert out == {"0": "Kate Li", "30why": "because", str(DUO): ["Ava Zhao", "Kate Li"]}
    assert clean({str(DUO): ["Kate Li", "Kate Li"]}) == {}
    assert len(set(STAFF)) == len(STAFF) == 23


def test_voting_needs_login_and_replaces_your_ballot(client, logged_in):
    assert client.post(API + "vote", json={"answers": {"0": "Kate Li"}}).status_code == 401
    assert client.get(API + "status").json["user"] is None
    logged_in("alice")
    assert client.post(API + "vote", json={"answers": {"0": "nobody"}}).status_code == 400
    client.post(API + "vote", json={"answers": {"0": "Kate Li"}})
    client.post(API + "vote", json={"answers": {"0": "Ava Zhao"}})
    s = client.get(API + "status").json
    assert s["answers"] == {"0": "Ava Zhao"} and s["count"] == 1
    assert not s["admin"] and "results" not in s


def test_only_admin_sees_tallies(client, logged_in):
    logged_in("bob")
    client.post(API + "vote", json={"answers": {"0": "Kate Li", str(DUO): ["Kate Li", "Ava Zhao"]}})
    client.get("/accounts/logout")
    logged_in("chinmay")
    client.post(API + "vote", json={"answers": {"0": "Kate Li", "31": "Ava Zhao", "31why": "lol"}})
    r = client.get(API + "status").json["results"]
    assert [v[:2] for v in r[0]["votes"]] == [["Kate Li", 2]] and len(r[0]["votes"][0][2]) == 2
    assert r[DUO]["votes"][0][:2] == ["Ava Zhao & Kate Li", 1]
    assert r[31]["whys"] == [{"pick": "Ava Zhao", "why": "lol", "who": "chinmay"}]


def test_results_viewer_sees_tallies_but_is_not_admin(client, logged_in):
    logged_in("NOkigbo")
    client.post(API + "vote", json={"answers": {"0": "Kate Li"}})
    s = client.get(API + "status").json
    assert not s["admin"] and s["results"][0]["votes"][0][:2] == ["Kate Li", 1]
    assert client.get("/admin").status_code != 200


def test_new_ta_question_only_takes_new_tas():
    i = next(k for k, q in enumerate(QUESTIONS) if q[1] == "new")
    assert clean({str(i): "Tina Hou"}) == {str(i): "Tina Hou"}
    assert clean({str(i): "Kate Li"}) == {}


def test_rizz_questions_leave_out_two():
    for i, q in enumerate(QUESTIONS):
        if q[1] == "rizz":
            assert clean({str(i): "David Fu"}) == {} and clean({str(i): "Nicholas Tarsis"}) == {}
            assert clean({str(i): "Kate Li"}) == {str(i): "Kate Li"}


def test_duo_keeps_its_why():
    out = clean({str(DUO): ["Kate Li", "Ava Zhao"], "%dwhy" % DUO: "inseparable"})
    assert out["%dwhy" % DUO] == "inseparable"
    from accounts.superlatives import tally
    assert tally([out])[DUO]["whys"] == [{"pick": "Ava Zhao & Kate Li", "why": "inseparable", "who": ""}]
