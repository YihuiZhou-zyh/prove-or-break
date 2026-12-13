import math

from pet import sim
from pet.protocol import ArenaEntry, check_genome, commitment_of, new_salt, verify_reveal
from pet.scoring import Entry, GenomeRegistry, round_seed, score_round

HK_A = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"
HK_B = "5FLSigC9HGRKVhB9FiEo4Y3koPsNmBmLJbpXg2mp1hXcS59Y"


def _g(seed=1):
    return sim.new_genome(seed)


def test_entry_json_roundtrip():
    e = ArenaEntry("r100", "reveal", 150, genome=_g(), skills=["dash"], salt="ab" * 8, commitment="c" * 64)
    back = ArenaEntry.from_json(e.to_json())
    assert back == e and back.genome == e.genome  # doubles survive JSON exactly


def test_commitment_binds_genome_skills_hotkey_salt():
    g, salt = _g(), new_salt()
    c = commitment_of(g, ["dash", "brace"], HK_A, salt)
    assert verify_reveal(c, g, ["dash", "brace"], salt, HK_A)[0]
    assert verify_reveal(c, g, ["brace", "dash"], salt, HK_A)[0]  # skill order is canonicalised by mask
    assert not verify_reveal(c, g, ["dash"], salt, HK_A)[0]
    assert not verify_reveal(c, g, ["dash", "brace"], salt, HK_B)[0]
    assert not verify_reveal(c, g, ["dash", "brace"], new_salt(), HK_A)[0]
    g2 = list(g)
    g2[7] += 1e-12
    assert not verify_reveal(c, g2, ["dash", "brace"], salt, HK_A)[0]


def test_malformed_genomes_rejected():
    g = _g()
    assert check_genome(g, ["dash"])[0]
    assert not check_genome(g[:-1], ["dash"])[0]
    assert not check_genome(g + [0.0], ["dash"])[0]
    for bad in (math.nan, math.inf, -math.inf, 1e9, "1", None, True):
        g2 = list(g)
        g2[3] = bad
        assert not check_genome(g2, [])[0], bad
    assert not check_genome(g, ["dash", "dash"])[0]
    assert not check_genome(g, ["fly"])[0]
    assert not check_genome("x" * 195, [])[0]


def _entry(hk, g, block, skills=("dash", "brace", "feint")):
    salt = new_salt()
    return Entry(hk, commitment_of(g, list(skills), hk, salt), block, g, list(skills), salt, True)


def test_dedup_earliest_wins_and_simultaneous_split():
    rs = round_seed("0x" + "11" * 32)
    g, other = sim.rivals[3]["fighter"]["genome"], _g(9)
    reg = GenomeRegistry()
    res = score_round(rs, {1: _entry(HK_A, g, 100), 2: _entry(HK_B, other, 100)}, reg, k=1, calib_seeds=1)
    assert all(v.status == "played" for v in res.verdicts)
    # next round: B copies A's genome -> zero for B; A keeps its score
    res2 = score_round(rs, {1: _entry(HK_A, g, 150), 2: _entry(HK_B, g, 150)}, reg, k=1)
    by = {v.uid: v for v in res2.verdicts}
    assert by[2].status == "duplicate" and res2.scores[2] == 0 and by[1].status == "played"
    # fresh registry, both commit the same genome at the same block -> split
    res3 = score_round(rs, {1: _entry(HK_A, g, 7), 2: _entry(HK_B, g, 7)}, GenomeRegistry(), k=1)
    assert res3.scores[1] == res3.scores[2] > 0


def test_round_is_deterministic_and_garbage_scores_zero():
    rs = round_seed("0x" + "ab" * 32)
    ents = {1: _entry(HK_A, sim.rivals[5]["fighter"]["genome"], 5), 2: _entry(HK_B, _g(3), 5)}
    bad = _entry("5Bad", _g(4), 5)
    bad.genome = bad.genome[:10]
    ents[3] = bad
    r1 = score_round(rs, ents, GenomeRegistry(), k=2)
    r2 = score_round(rs, ents, GenomeRegistry(), k=2)
    assert r1.digest == r2.digest and r1.scores == r2.scores
    assert r1.scores[3] == 0 and {v.uid: v.status for v in r1.verdicts}[3] == "rejected"
    # every pair plays K seeds x (normal + mirrored); every player 8 bots x 1 seed x 2
    assert len(r1.matches) == 1 * 2 * 2 + 2 * 8 * 2
    assert abs(sum(1 for m in r1.matches if m[3] == 1) - len(r1.matches) / 2) == 0
