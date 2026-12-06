"""The phone clicker relay for the CIS 5810 deck (app.clicker)."""


def test_clicker_round_trip(client, tmp_path, monkeypatch):
    import app as site
    monkeypatch.setattr(site, "CLICKER_DIR", str(tmp_path))
    url = "/api/clicker/abcDEF123456"
    assert client.get(url).get_json()["seq"] == 0
    client.post(url, json={"cmd": "next"})
    assert client.post(url, json={"cmd": "cam3"}).get_json()["cmd"] == "cam3"
    client.post(url, json={"cmd": "prev"})
    client.post(url, json={"slide": 5, "step": 2, "steps": 5})
    got = client.get(url).get_json()
    assert (got["seq"], got["cmd"], got["slide"], got["step"], got["steps"]) == (3, "prev", 5, 2, 5)
    assert client.post(url, json={"cmd": "cam9"}).status_code == 400
    assert client.post(url, json={"slide": "5", "step": 0, "steps": 1}).status_code == 400
    assert client.get("/api/clicker/short").status_code == 404
    assert client.get("/api/clicker/../../etc").status_code == 404
