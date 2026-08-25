# Direct-mode tests for the self-settling pari-mutuel contract.
#
# Focus: the fixture-specific betting deadline and the verifiable, constrained
# postponement policy — plus proof that the normal resolve/claim path is
# untouched. Every case runs against BOTH leagues (Ligue 1 and the Bundesliga),
# because the two share one contract and differ only in which competition and
# club-name alias table the resolution prompt names.
#
# Run:  python -m pytest tests/ -v      (uses the gltest pytest plugin)
#   or: python tests/test_deadline_and_postpone.py   (standalone, no pytest)
#
# Time model (see repo README): GenLayer exposes the consensus tx time as an
# ISO string on gl.message_raw["datetime"]. gltest's vm.warp() moves
# datetime.now(); we ALSO set gl.message_raw["datetime"] so the contract's
# _now_epoch() (which reads the message) advances too. Both are set by _at().

import os
import json
import datetime as _dt

from gltest.direct import VMContext, deploy_contract, create_address

HERE = os.path.dirname(os.path.abspath(__file__))
CONTRACT = os.path.join(HERE, "..", "prediction_market.py")

GRACE = 10800  # POSTPONE_GRACE_SECS in the contract (3h)
TWO_GEN = 2_000_000_000_000_000_000

# One representative fixture per league. Both kick off inside the 2026/27
# window; the Bundesliga one is deliberately on a different date so a test can
# never accidentally resolve a Ligue 1 market from a Bundesliga page.
FIXTURES = {
    # Paris Saint-Germain v Marseille — Ligue 1, kickoff 2026-08-22T19:00:00Z.
    # PSG is the name trap in this league: "Paris FC" is a DIFFERENT club.
    "FL1": {
        "league": "FL1",
        "home": "Paris Saint-Germain",
        "away": "Marseille",
        "date": "2026-08-22",
        "kickoff": 1787425200,
        "match_id": "fl1_2027_md01_03",
        "competition": "French Ligue 1",
    },
    # Bayern Munich v Borussia Dortmund — Bundesliga, kickoff 2026-08-29T16:30:00Z.
    # "Borussia" alone is the trap here (Dortmund vs Mönchengladbach).
    "BL1": {
        "league": "BL1",
        "home": "Bayern Munich",
        "away": "Borussia Dortmund",
        "date": "2026-08-29",
        "kickoff": 1788021000,
        "match_id": "bl1_2027_md01_09",
        "competition": "German Bundesliga",
    },
}


def _iso(epoch: int) -> str:
    return (
        _dt.datetime(1970, 1, 1, tzinfo=_dt.timezone.utc)
        + _dt.timedelta(seconds=epoch)
    ).isoformat().replace("+00:00", "Z")


def _at(vm, epoch: int) -> None:
    """Set BOTH the harness clock and the contract-visible message datetime.

    Before deploy the genlayer SDK isn't importable yet; vm.warp() alone sets
    vm._datetime, which is injected as the deploy-time message datetime. After
    deploy we also mutate gl.message_raw["datetime"] so the contract's
    _now_epoch() advances (warp only moves datetime.now(), not the message)."""
    iso = _iso(epoch)
    vm.warp(iso)
    import sys
    if "genlayer.gl" in sys.modules:
        sys.modules["genlayer.gl"].message_raw["datetime"] = iso


# ---- BBC/ESPN mock pages -------------------------------------------------
#
# Real BBC/ESPN date pages carry EVERY competition played that day, which is the
# whole reason the contract's prompt pins the league and the club identities.
# The mocks mirror that: each page also contains a decoy fixture from the OTHER
# league, plus (for the trap tests) a same-city or same-name club.


def _finished_page(fx, score_home=2, score_away=1) -> str:
    return (
        f"{fx['competition']}. {fx['home']} {score_home}-{score_away} {fx['away']}. "
        "Full time. Match finished.\n"
        "Other competitions today: Serie A. Inter 0-0 Milan. Full time."
    )


def _postponed_page(fx) -> str:
    return (
        f"{fx['competition']}. {fx['home']} v {fx['away']}. POSTPONED. "
        "The fixture has been called off. No score.\n"
        "Other competitions today: Serie A. Inter 0-0 Milan. Full time."
    )


def _upcoming_page(fx) -> str:
    return (
        f"{fx['competition']}. {fx['home']} v {fx['away']}. Kick off 19:00. Not started.\n"
        "Other competitions today: Serie A. Inter 0-0 Milan. Full time."
    )


def _abandoned_page(fx) -> str:
    return (
        f"{fx['competition']}. {fx['home']} v {fx['away']}. ABANDONED. "
        "The match was abandoned after kick-off; no full-time score recorded.\n"
        "Other competitions today: Serie A. Inter 0-0 Milan. Full time."
    )


def _fenced(obj) -> str:
    """Wrap JSON in a ```json fence, as real LLMs do. The contract strips the
    fence then json.loads(). Fenced text is not valid JSON, so gltest's LLM
    mock passes it through as a raw string (matching exec_prompt without
    response_format) instead of auto-parsing it to a dict."""
    return "```json\n" + json.dumps(obj) + "\n```"


def _mock_result(vm, fx, winner: int = 1, score: str = "2:1") -> None:
    page = _finished_page(fx)
    vm.mock_web(r"bbc\.com", {"status": 200, "body": page})
    vm.mock_web(r"espn\.com", {"status": 200, "body": page})
    vm.mock_llm(
        r"FULL-TIME score",
        _fenced({"score": score, "winner": winner, "agreement": "agree"}),
    )


def _mock_postponed_sources(vm, fx, status: str = "postponed") -> None:
    """Back-compat shim: BOTH sources behave identically.

    The contract classifies each source independently and returns
    {primary_status, secondary_status, primary_explicit}. This helper maps a
    single `status` onto both sources so the common scenarios (both agree
    postponed / both finished / both unknown) stay one-liners."""
    if status == "postponed":
        page = _postponed_page(fx)
        out = {
            "primary_status": "postponed",
            "secondary_status": "postponed",
            "primary_explicit": True,
        }
    elif status == "finished":
        page = _finished_page(fx)
        out = {
            "primary_status": "finished",
            "secondary_status": "finished",
            "primary_explicit": False,
        }
    else:  # "unknown"
        page = _upcoming_page(fx)
        out = {
            "primary_status": "unknown",
            "secondary_status": "unknown",
            "primary_explicit": False,
        }
    vm.mock_web(r"bbc\.com", {"status": 200, "body": page})
    vm.mock_web(r"espn\.com", {"status": 200, "body": page})
    vm.mock_llm(r"POSTPONED", _fenced(out))


def _mock_postpone_verdict(
    vm,
    primary_status: str,
    secondary_status: str,
    primary_explicit: bool,
    primary_page: str,
    secondary_page: str = None,
) -> None:
    """Fine-grained control for the conflict / missing-secondary tests: sets the
    two rendered pages and the LLM's per-source verdict independently.

    Pass secondary_page="" to simulate an unavailable secondary — the contract
    renders an empty body and forces secondary_status -> "unavailable" on-chain,
    regardless of what the model returned for that field."""
    vm.mock_web(r"bbc\.com", {"status": 200, "body": primary_page})
    if secondary_page is not None:
        vm.mock_web(r"espn\.com", {"status": 200, "body": secondary_page})
    vm.mock_llm(
        r"POSTPONED",
        _fenced({
            "primary_status": primary_status,
            "secondary_status": secondary_status,
            "primary_explicit": primary_explicit,
        }),
    )


# ---- test harness --------------------------------------------------------

_RESULTS = []


def _deploy(vm, fx):
    """Deploy one market with the full 8-arg constructor.

    URLs are passed explicitly (as deploy.js does) rather than left to the
    constructor's fallback, so the tests exercise the same call shape as
    production."""
    return deploy_contract(
        CONTRACT,
        vm,
        fx["home"],
        fx["away"],
        fx["date"],
        fx["kickoff"],
        f"https://www.bbc.com/sport/football/scores-fixtures/{fx['date']}",
        f"https://www.espn.com/soccer/scoreboard/_/date/{fx['date'].replace('-', '')}",
        fx["league"],
        fx["match_id"],
    )


def solo(fn):
    """Mark a test that deploys its OWN contract.

    gltest's direct mode allows exactly one contract per VMContext, so a test
    that exercises the constructor itself can't also receive the standard
    pre-deployed market. `_run` gives these a bare VM and passes c=None."""
    fn.solo = True
    return fn


def _run(name, fn, fx):
    vm = VMContext()
    vm.sender = create_address("deployer")
    _at(vm, fx["kickoff"] - 7 * 24 * 3600)  # deploy a week before kickoff
    label = f"{name} [{fx['league']}]"
    try:
        with vm.activate():
            c = None if getattr(fn, "solo", False) else _deploy(vm, fx)
            fn(vm, c, fx)
        _RESULTS.append((label, True, ""))
        print(f"  PASS  {label}")
    except Exception as e:
        _RESULTS.append((label, False, str(e)))
        print(f"  FAIL  {label}: {e}")


def _stake(vm, c, who, pick, amount=TWO_GEN):
    vm.sender = create_address(who)
    vm.value = amount
    c.submit_prediction(pick)
    vm.value = 0


# ========================================================================
# LEAGUE WIRING — the dual-league additions
# ========================================================================

def case_league_and_match_id_are_stored(vm, c, fx):
    info = c.get_match_info()
    assert info["league"] == fx["league"], info
    assert info["match_id"] == fx["match_id"], info
    assert info["team1"] == fx["home"] and info["team2"] == fx["away"], info


def case_sources_are_bbc_and_espn_only(vm, c, fx):
    # The resolution surface is exactly two URLs, and they are the BBC and ESPN
    # pages for THIS fixture's date. Nothing else may creep in.
    src = c.get_sources()
    assert src["primary"] == (
        f"https://www.bbc.com/sport/football/scores-fixtures/{fx['date']}"
    ), src
    assert src["secondary"] == (
        "https://www.espn.com/soccer/scoreboard/_/date/"
        + fx["date"].replace("-", "")
    ), src
    assert "bbc.com" in src["primary"] and "espn.com" in src["secondary"]


@solo
def case_constructor_derives_urls_when_blank(vm, _c, fx):
    # deploy.js passes URLs explicitly, but the constructor must still derive
    # the canonical BBC + ESPN pair when they're left empty — that fallback is
    # what keeps a hand-deployed market on the same two sources.
    vm.sender = create_address("deployer")
    c = deploy_contract(
        CONTRACT, vm,
        fx["home"], fx["away"], fx["date"], fx["kickoff"],
        "", "", fx["league"], fx["match_id"],
    )
    src = c.get_sources()
    assert src["primary"] == (
        f"https://www.bbc.com/sport/football/scores-fixtures/{fx['date']}"
    ), src
    assert src["secondary"] == (
        "https://www.espn.com/soccer/scoreboard/_/date/"
        + fx["date"].replace("-", "")
    ), src


@solo
def case_unknown_league_is_rejected(vm, _c, fx):
    # A typo'd league code would silently produce a prompt naming the wrong
    # competition (e.g. La Liga's "PD"), so the constructor refuses it outright.
    vm.sender = create_address("deployer")
    try:
        deploy_contract(
            CONTRACT, vm,
            fx["home"], fx["away"], fx["date"], fx["kickoff"],
            "", "", "PD", fx["match_id"],
        )
    except Exception as e:
        assert "league must be" in str(e), e
        return
    raise AssertionError("deploy with league='PD' should have reverted")


def case_resolution_prompt_names_this_league(vm, c, fx):
    # The prompt the validators run must pin the RIGHT competition, so a date
    # page carrying both leagues can't settle the wrong fixture.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + 2 * 3600)

    page = _finished_page(fx)
    vm.mock_web(r"bbc\.com", {"status": 200, "body": page})
    vm.mock_web(r"espn\.com", {"status": 200, "body": page})

    # gltest matches the mock by regex against the prompt: registering the
    # competition name as the pattern only fires if the prompt contains it.
    vm.mock_llm(
        fx["competition"],
        _fenced({"score": "2:1", "winner": 1, "agreement": "agree"}),
    )
    vm.sender = create_address("cron")
    c.resolve()
    info = c.get_match_info()
    assert info["status"] == "resolved", info
    assert info["result"] == "home", info


# ========================================================================
# BETTING DEADLINE / IRREVERSIBLE CLOSE
# ========================================================================

def case_bet_before_kickoff_ok(vm, c, fx):
    _at(vm, fx["kickoff"] - 3600)  # 1h before
    _stake(vm, c, "alice", "home")
    info = c.get_my_prediction(create_address("alice"))
    assert info["has_predicted"] is True, info
    assert int(c.get_pools()["home"]) == TWO_GEN


def case_bet_one_second_before_kickoff_ok(vm, c, fx):
    _at(vm, fx["kickoff"] - 1)
    _stake(vm, c, "alice", "draw")
    assert int(c.get_pools()["draw"]) == TWO_GEN


def case_bet_at_exact_kickoff_reverts(vm, c, fx):
    _at(vm, fx["kickoff"])
    vm.sender = create_address("late")
    vm.value = TWO_GEN
    with vm.expect_revert("betting closed"):
        c.submit_prediction("home")
    vm.value = 0


def case_bet_after_kickoff_reverts(vm, c, fx):
    _at(vm, fx["kickoff"] + 60 * 45)  # 45' into the match
    vm.sender = create_address("late")
    vm.value = TWO_GEN
    with vm.expect_revert("betting closed"):
        c.submit_prediction("away")
    vm.value = 0


def case_bet_after_result_known_reverts(vm, c, fx):
    # Long after full time: still closed (superset of "after kickoff").
    _at(vm, fx["kickoff"] + 3 * 3600)
    vm.sender = create_address("sharp")
    vm.value = TWO_GEN
    with vm.expect_revert("betting closed"):
        c.submit_prediction("home")
    vm.value = 0


def case_deadline_is_irreversible_after_resolve(vm, c, fx):
    # Bet, resolve, then even a "past" timestamp cannot reopen betting.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + 2 * 3600)
    _mock_result(vm, fx, winner=1)
    vm.sender = create_address("anyone")
    c.resolve()
    assert c.get_match_info()["status"] == "resolved"
    # Try to sneak a bet in with a pre-kickoff clock — status gate blocks it.
    _at(vm, fx["kickoff"] - 3600)
    vm.sender = create_address("cheater")
    vm.value = TWO_GEN
    with vm.expect_revert("predictions closed"):
        c.submit_prediction("home")
    vm.value = 0


# ========================================================================
# HAPPY PATH STILL WORKS (deadline change didn't break settlement)
# ========================================================================

def case_resolve_and_claim_pays_winner(vm, c, fx):
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")   # winner
    _stake(vm, c, "bob", "away")     # loser
    _at(vm, fx["kickoff"] + 2 * 3600)
    _mock_result(vm, fx, winner=1, score="2:1")
    vm.sender = create_address("cron")
    c.resolve()
    info = c.get_match_info()
    assert info["status"] == "resolved", info
    assert info["result"] == "home", info
    assert info["final_score"] == "2:1", info
    # Winner claims the whole pool (4 GEN). Fund contract balance for payout.
    vm.deal(vm._contract_address, 2 * TWO_GEN)
    vm.sender = create_address("alice")
    c.claim()
    assert c.get_my_prediction(create_address("alice"))["claimed"] is True


def case_resolve_unfinished_leaves_market_open(vm, c, fx):
    # winner = -1 (not finished, or the two sources disagree) must NOT settle
    # anything — the market stays open for a later retry.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + 30 * 60)
    page = _upcoming_page(fx)
    vm.mock_web(r"bbc\.com", {"status": 200, "body": page})
    vm.mock_web(r"espn\.com", {"status": 200, "body": page})
    vm.mock_llm(
        r"FULL-TIME score",
        _fenced({"score": "-", "winner": -1, "agreement": "conflict"}),
    )
    vm.sender = create_address("cron")
    c.resolve()
    info = c.get_match_info()
    assert info["status"] == "open", info
    assert info["result"] == "", info
    assert int(info["resolve_attempts"]) == 1, info


# ========================================================================
# POSTPONEMENT: VERIFIABLE + CONSTRAINED
# ========================================================================

def case_postpone_too_early_reverts(vm, c, fx):
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    # During the grace window (match may still be in play) → must revert on time.
    _at(vm, fx["kickoff"] + GRACE - 1)
    _mock_postponed_sources(vm, fx, "postponed")
    vm.sender = create_address("anyone")
    with vm.expect_revert("too early"):
        c.mark_postponed()


def case_postpone_confirmed_opens_refunds(vm, c, fx):
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postponed_sources(vm, fx, "postponed")
    vm.sender = create_address("anyone")
    c.mark_postponed()
    assert c.get_match_info()["status"] == "refunding"
    # Everyone can reclaim their own stake 1:1.
    vm.deal(vm._contract_address, 2 * TWO_GEN)
    vm.sender = create_address("alice")
    c.refund()
    assert c.get_my_prediction(create_address("alice"))["claimed"] is True


def case_postpone_when_actually_finished_reverts(vm, c, fx):
    # The key anti-abuse case: a match that FINISHED cannot be turned into a
    # refund by calling mark_postponed — a source reports a finished result.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postponed_sources(vm, fx, "finished")  # both sources report finished
    vm.sender = create_address("loser")
    with vm.expect_revert("finished result"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"  # stays open → can resolve


def case_postpone_unknown_reverts(vm, c, fx):
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postponed_sources(vm, fx, "unknown")
    vm.sender = create_address("anyone")
    with vm.expect_revert("does not confirm postponement"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"


def case_refund_blocked_until_contract_reports_refunding(vm, c, fx):
    # Refunds must be exposed ONLY after the contract itself reports
    # STATUS_REFUNDING. While the market is still 'open' — even past the grace
    # window, when an off-chain source might already call it "postponed" —
    # refund() must revert. It opens only once a VERIFIED mark_postponed() has
    # flipped the on-chain status.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")

    # Past grace, still open on-chain: refund is NOT available.
    _at(vm, fx["kickoff"] + GRACE + 60)
    vm.sender = create_address("alice")
    with vm.expect_revert("refunds not available"):
        c.refund()
    assert c.get_match_info()["status"] == "open"

    # A verified postponement flips the contract to refunding.
    _mock_postponed_sources(vm, fx, "postponed")
    vm.sender = create_address("anyone")
    c.mark_postponed()
    assert c.get_match_info()["status"] == "refunding"

    # ONLY now does refund() succeed.
    vm.deal(vm._contract_address, 2 * TWO_GEN)
    vm.sender = create_address("alice")
    c.refund()
    assert c.get_my_prediction(create_address("alice"))["claimed"] is True


def case_postpone_cannot_unwind_resolved(vm, c, fx):
    # Once resolved, mark_postponed is refused (status gate).
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + 2 * 3600)
    _mock_result(vm, fx, winner=1)
    vm.sender = create_address("cron")
    c.resolve()
    assert c.get_match_info()["status"] == "resolved"
    _at(vm, fx["kickoff"] + 5 * 3600)
    _mock_postponed_sources(vm, fx, "postponed")
    vm.sender = create_address("loser")
    with vm.expect_revert("still open"):
        c.mark_postponed()


# ========================================================================
# POSTPONEMENT: CONFLICTS, MISSING SECONDARY, ABANDONED-AFTER-PLAY
# ========================================================================

def case_postpone_abandoned_after_play_opens_refunds(vm, c, fx):
    # A match that KICKED OFF and was then abandoned (no full-time score), with
    # both sources explicitly agreeing "abandoned", opens the refund path.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + GRACE + 3600)  # play began, then called
    _mock_postpone_verdict(
        vm,
        primary_status="postponed",
        secondary_status="postponed",
        primary_explicit=True,
        primary_page=_abandoned_page(fx),
        secondary_page=_abandoned_page(fx),
    )
    vm.sender = create_address("anyone")
    c.mark_postponed()
    assert c.get_match_info()["status"] == "refunding"


def case_postpone_conflict_primary_postponed_secondary_finished_reverts(vm, c, fx):
    # CONFLICT: primary says postponed, secondary shows a finished score.
    # A finished result on EITHER source must block refunds → stays open.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postpone_verdict(
        vm,
        primary_status="postponed",
        secondary_status="finished",
        primary_explicit=True,
        primary_page=_postponed_page(fx),
        secondary_page=_finished_page(fx),
    )
    vm.sender = create_address("loser")
    with vm.expect_revert("finished result"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"


def case_postpone_conflict_primary_finished_secondary_postponed_reverts(vm, c, fx):
    # CONFLICT the other way: primary shows a finished score, secondary says
    # postponed. Still blocked — a decided match is never refunded.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postpone_verdict(
        vm,
        primary_status="finished",
        secondary_status="postponed",
        primary_explicit=False,
        primary_page=_finished_page(fx),
        secondary_page=_postponed_page(fx),
    )
    vm.sender = create_address("loser")
    with vm.expect_revert("finished result"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"


def case_postpone_missing_secondary_explicit_primary_opens_refunds(vm, c, fx):
    # Safe missing-secondary policy: secondary unavailable (empty render) but
    # the primary is EXPLICIT → fall back to primary-only and open refunds.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _stake(vm, c, "bob", "away")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postpone_verdict(
        vm,
        primary_status="postponed",
        secondary_status="unavailable",
        primary_explicit=True,
        primary_page=_postponed_page(fx),
        secondary_page="",  # unavailable → contract forces "unavailable"
    )
    vm.sender = create_address("anyone")
    c.mark_postponed()
    assert c.get_match_info()["status"] == "refunding"


def case_postpone_missing_secondary_not_explicit_stays_open(vm, c, fx):
    # Missing secondary AND primary not explicit → too weak; stay OPEN.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postpone_verdict(
        vm,
        primary_status="postponed",
        secondary_status="unavailable",
        primary_explicit=False,  # e.g. just missing a score, no explicit word
        primary_page=_postponed_page(fx),
        secondary_page="",
    )
    vm.sender = create_address("anyone")
    with vm.expect_revert("primary not explicit"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"


def case_postpone_secondary_unknown_stays_open(vm, c, fx):
    # Primary explicitly postponed, but secondary present and "unknown" (does
    # not confirm) → conservative: stay OPEN.
    _at(vm, fx["kickoff"] - 3600)
    _stake(vm, c, "alice", "home")
    _at(vm, fx["kickoff"] + GRACE + 60)
    _mock_postpone_verdict(
        vm,
        primary_status="postponed",
        secondary_status="unknown",
        primary_explicit=True,
        primary_page=_postponed_page(fx),
        secondary_page=_upcoming_page(fx),
    )
    vm.sender = create_address("anyone")
    with vm.expect_revert("secondary source does not confirm"):
        c.mark_postponed()
    assert c.get_match_info()["status"] == "open"


# ---- pytest wrappers (so `pytest tests/` discovers them too) -------------

_ALL = [
    case_league_and_match_id_are_stored,
    case_sources_are_bbc_and_espn_only,
    case_constructor_derives_urls_when_blank,
    case_unknown_league_is_rejected,
    case_resolution_prompt_names_this_league,
    case_bet_before_kickoff_ok,
    case_bet_one_second_before_kickoff_ok,
    case_bet_at_exact_kickoff_reverts,
    case_bet_after_kickoff_reverts,
    case_bet_after_result_known_reverts,
    case_deadline_is_irreversible_after_resolve,
    case_resolve_and_claim_pays_winner,
    case_resolve_unfinished_leaves_market_open,
    case_postpone_too_early_reverts,
    case_postpone_confirmed_opens_refunds,
    case_postpone_when_actually_finished_reverts,
    case_postpone_unknown_reverts,
    case_refund_blocked_until_contract_reports_refunding,
    case_postpone_cannot_unwind_resolved,
    case_postpone_abandoned_after_play_opens_refunds,
    case_postpone_conflict_primary_postponed_secondary_finished_reverts,
    case_postpone_conflict_primary_finished_secondary_postponed_reverts,
    case_postpone_missing_secondary_explicit_primary_opens_refunds,
    case_postpone_missing_secondary_not_explicit_stays_open,
    case_postpone_secondary_unknown_stays_open,
]


def _make_pytest(fn, league):
    name = f"test_{fn.__name__[len('case_'):]}_{league.lower()}"

    def _wrapped():
        _run(fn.__name__, fn, FIXTURES[league])
        _label, ok, err = _RESULTS[-1]
        assert ok, err

    _wrapped.__name__ = name
    _wrapped.__doc__ = f"{fn.__name__} against {FIXTURES[league]['competition']}"
    return name, _wrapped


# Expose pytest-visible test_* functions at module scope — every case twice,
# once per league. The cases themselves are named case_* precisely so pytest
# does NOT collect them directly: they take (vm, c, fx), which are supplied by
# `_run`, not by pytest fixtures.
for _fn in _ALL:
    for _lg in ("FL1", "BL1"):
        _name, _wrapper = _make_pytest(_fn, _lg)
        globals()[_name] = _wrapper


if __name__ == "__main__":
    print("Running direct-mode tests for prediction_market.py (FL1 + BL1)\n")
    for _lg in ("FL1", "BL1"):
        print(f"--- {FIXTURES[_lg]['competition']} "
              f"({FIXTURES[_lg]['home']} v {FIXTURES[_lg]['away']}) ---")
        for _fn in _ALL:
            _run(_fn.__name__, _fn, FIXTURES[_lg])
        print()
    passed = sum(1 for _, ok, _ in _RESULTS if ok)
    total = len(_RESULTS)
    print(f"{passed}/{total} passed")
    if passed != total:
        for name, ok, err in _RESULTS:
            if not ok:
                print(f"  FAIL {name}: {err}")
        raise SystemExit(1)
    print("ALL GREEN")
