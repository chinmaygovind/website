"""The CIS 5810 Exam 2 study guide opens only for a logged-in account.

CI checks out the site without the coursework pages, so the open cases assert
only that the gate lets the request through (no redirect), not a 200."""


from urllib.parse import urlencode


def test_the_guide_and_its_slides_send_a_stranger_to_log_in(client):
    for path in ("/cis5810/midterm2", "/cis5810/midterm2/", "/cis5810/midterm2/slides/blend-14.jpg",
                 "/cis5800/final/", "/cis5800/final/slides/epi-10.jpg", "/ese2100/final/", "/per/guide/"):
        resp = client.get(path)
        assert resp.status_code == 302, path
        assert resp.headers["Location"].endswith("/accounts/signin?" + urlencode({"next": path})), path


def test_logging_in_opens_the_guide(client, logged_in):
    logged_in()
    assert client.get("/cis5810/midterm2/").status_code != 302
    assert client.get("/cis5810/midterm2/slides/blend-14.jpg").status_code != 302


def test_the_other_coursework_pages_stay_public(client):
    assert client.get("/cis5810/midterm1/").status_code != 302


def test_logging_in_returns_to_the_page_that_asked(client, logged_in):
    nxt = client.get("/cis5810/midterm2/?x=1").headers["Location"].split("?", 1)[1]
    assert nxt == urlencode({"next": "/cis5810/midterm2/?x=1"})
    logged_in()
    assert client.get("/accounts/signin?" + nxt).headers["Location"].endswith("/cis5810/midterm2/?x=1")


def test_login_ignores_a_next_that_leaves_the_site(client, logged_in):
    logged_in()
    for bad in ("https://evil.example/", "//evil.example/", "/\\evil.example", "https://cgovind.com.evil.example/"):
        loc = client.get("/accounts/signin?" + urlencode({"next": bad})).headers["Location"]
        assert "evil" not in loc, bad
    ok = "https://gto.cgovind.com/stats"
    assert client.get("/accounts/signin?" + urlencode({"next": ok})).headers["Location"] == ok
