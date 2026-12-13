from pob.protocol import BreakTask, commitment_of, new_salt, verify_reveal
from pob.scoring import score_round, update_moving_average

ALICE, BOB = "5Alice", "5Bob"


def test_commitment_binds_hotkey_task_calls_salt():
    calls, salt = ["initialize", "sweep"], new_salt()
    c = commitment_of("t1", calls, ALICE, salt)
    assert c != commitment_of("t1", calls, BOB, salt)
    assert c != commitment_of("t2", calls, ALICE, salt)
    assert c != commitment_of("t1", ["sweep"], ALICE, salt)
    assert c != commitment_of("t1", calls, ALICE, new_salt())
    assert verify_reveal("t1", c, calls, salt, ALICE)[0]
    assert not verify_reveal("t1", c, calls, salt, BOB)[0]  # copied commitment, other hotkey


def test_breaktask_roundtrip_and_validation():
    t = BreakTask("access", 1, "x-0", "commit", 123)
    t.commitment = "ab" * 32
    u = BreakTask.from_json(t.to_json())
    assert u == t
    for bad in (b'{"task_key":"a","variant":0,"task_id":"x","phase":"steal","deadline":1}', b"[]"):
        try:
            BreakTask.from_json(bad)
            raise AssertionError("accepted bad request")
        except ValueError:
            pass


def test_equal_split_and_copycat_zero():
    spec = {"task_key": "access", "variant": 0, "task_id": "r-0-access#0"}
    tid, calls = spec["task_id"], ["initialize", "sweep"]
    hk = {0: "5A", 1: "5B", 2: "5C", 3: "5D"}
    s0, s1, s3 = new_salt(), new_salt(), new_salt()
    commits = {0: {tid: commitment_of(tid, calls, "5A", s0)}, 1: {tid: commitment_of(tid, calls, "5B", s1)},
               2: {tid: commitment_of(tid, calls, "5A", s0)},  # copied A's commitment
               3: {tid: commitment_of(tid, ["sweep", "sweep"], "5D", s3)}}  # spam
    reveals = {0: {tid: (calls, s0)}, 1: {tid: (calls, s1)}, 2: {tid: (calls, s0)}, 3: {tid: (["sweep", "sweep"], s3)}}
    rs, verdicts = score_round([spec], hk, commits, reveals)
    assert rs[0] == rs[1] == 0.5 and rs[2] == 0 and rs[3] == 0
    assert any(v.uid == 2 and v.status == "bad-reveal" for v in verdicts)
    ma = update_moving_average({0: 1.0}, rs, 0.5)
    assert ma[0] == 0.75 and ma[1] == 0.25
