"""Course directories: one spelling each, and the old ones still answer.

`/cis-1600/...` was renamed `/cis1600/...` and CIS 4810 was folded into its
cross-listed `/cis5810/`. Both old prefixes had been handed out (the Secret
Santa emails link the dashed one), so they 301 with the rest of the path and
the query kept.
"""

import pytest


@pytest.mark.parametrize("old,new", [
    ("/cis-1600", "/cis1600/"),
    ("/cis-1600/", "/cis1600/"),
    ("/cis-1600/secret-santa-26/", "/cis1600/secret-santa-26/"),
    ("/cis-1600/merch/img/a.png?x=1", "/cis1600/merch/img/a.png?x=1"),
    ("/cis4810/final-presentation/", "/cis5810/final-presentation/"),
    ("/cis4810/final-project-demo/data/runs.json", "/cis5810/final-project-demo/data/runs.json"),
])
def test_old_course_paths_301_to_the_new_ones(client, old, new):
    r = client.get(old)
    assert r.status_code == 301, old
    assert r.headers["Location"] == new


def test_similar_names_are_not_caught(client):
    assert client.get("/cis1600x").status_code != 301
    assert client.get("/cis48100/").status_code != 301
