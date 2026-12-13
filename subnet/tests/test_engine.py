import pytest

from pob import engine as E
from pob.tasks import task_for, tasks_for_round


@pytest.mark.parametrize("key", list(E.SOLUTIONS))
def test_reference_solution_breaks_own_variant_only(key):
    for v, seq in enumerate(E.SOLUTIONS[key]):
        r = E.replay(E.make_task(key, v), seq)
        assert r["broken"] and r["score"] > 0.5, (key, v, r["detail"])
        for other in range(len(E.SOLUTIONS[key])):
            if other != v:
                assert not E.replay(E.make_task(key, other), seq)["broken"], (key, v, other)


def test_safe_usage_keeps_invariants():
    assert not E.replay(E.make_task("reentry", 0), ["deposit:10", "withdraw"])["broken"]
    assert not E.replay(E.make_task("oracle", 0), ["deposit", "borrow"])["broken"]
    assert not E.replay(E.make_task("inflate", 0), ["victim", "deposit:1"])["broken"]
    assert not E.replay(E.make_task("access", 0), ["setOwner", "upgradeAdmin", "sweep"])["broken"]
    for seq in E.SOLUTIONS["reentry"]:
        assert not E.replay(E.make_task("reentry", 2), seq)["broken"]
    assert E.search(E.make_task("reentry", 2), 50000, E.rng(1))["seq"] is None


def test_unpaid_flash_loan_rolls_back():
    r = E.replay(E.make_task("oracle", 0), ["flash", "in:A", "deposit", "borrow"])
    assert r["rolled_back"] and not r["broken"] and r["score"] == 0
    assert r["state"] == E.make_task("oracle", 0).init()


def test_reverted_and_unknown_calls_stay_in_trace_without_effect():
    t = E.make_task("access", 0)
    r = E.replay(t, ["sweep", "nope", "initialize", "sweep"])
    assert [x["ok"] for x in r["trace"]] == [False, False, True, True]
    assert r["broken"] and abs(r["score"] - (0.6 + 0.4 * 2 / 4)) < 1e-12  # length counts reverted calls


def test_large_budget_search_solves_every_task_small_budget_misses_oracle():
    for key, v in E.all_task_ids():
        t = E.make_task(key, v)
        r = E.search(t, 20000, E.rng(3))
        assert r["seq"] and E.replay(t, r["seq"])["broken"], t.id
    assert E.search(E.make_task("oracle", 0), 40, E.rng(3))["seq"] is None


def test_task_for_is_deterministic_and_covers_templates():
    seed = "0x" + "ab" * 32
    assert task_for(seed, 2) == task_for(seed, 2)
    specs = tasks_for_round(seed)
    assert sorted(s["task_key"] for s in specs) == sorted(E.KEYS)
    assert len({s["task_id"] for s in specs}) == 4
    seen = set()
    for i in range(200):
        for s in tasks_for_round("0x%064x" % i):
            seen.add((s["task_key"], s["variant"]))
            E.make_task(s["task_key"], s["variant"])
    assert seen == set(E.all_task_ids())  # every breakable variant is drawn; the safe one never


def test_make_task_rejects_bad_input():
    with pytest.raises(ValueError):
        E.make_task("nope", 0)
    with pytest.raises(ValueError):
        E.make_task("oracle", 2)
