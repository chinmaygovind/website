API = "/accounts/api/progress/per-guide"


def test_progress_needs_a_login(client):
    assert client.get(API).status_code == 401
    assert client.post(API, json={"read": {}}).status_code == 401


def test_progress_is_kept_per_account(client, logged_in):
    logged_in("alice")
    assert client.get(API).json["data"] == {}
    client.post(API, json={"read": {"tire": [0]}})
    assert client.post(API, json={"read": {"tire": [0, 1]}}).json == {"ok": True}
    assert client.get(API).json["data"] == {"read": {"tire": [0, 1]}}
    client.get("/accounts/logout")
    logged_in("bob")
    assert client.get(API).json["data"] == {}


def test_progress_refuses_junk(client, logged_in):
    logged_in()
    assert client.post(API, json=[1]).status_code == 400
    assert client.post(API, data="nope").status_code == 400
    assert client.post(API, json={"x": "a" * 70000}).status_code == 413
    assert client.get("/accounts/api/progress/other").status_code == 404
