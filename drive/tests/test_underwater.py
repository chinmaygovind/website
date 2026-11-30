"""A road under its own sea is priced as slower; a sea under the road is not."""

import copy
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import laptime  # noqa: E402
import tracks  # noqa: E402


def test_the_medals_price_the_water_and_only_when_the_road_is_under_it():
    dry = tracks.BY_SLUG["cove"]
    assert laptime.ideal_lap(dry) == dry["ideal"]
    wet = copy.deepcopy(dry)
    wet["pal"]["water"]["y"] = max(e["p"][1] for e in wet["line"]) + 5
    assert laptime.ideal_lap(wet) > dry["ideal"] * 1.1
