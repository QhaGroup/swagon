"""Intervalos de confianza pareados por semilla y su efecto en el Impact Score."""

from app.schemas import ComparisonMetric
from app.services.comparison import _compare_metrics, _impact_score, paired_ci, t975
from app.metrics import build_metric


def test_t975_table():
    assert t975(1) == 12.706 and t975(7) == 2.365 and t975(22) == 2.086 and t975(5000) == 1.96


def test_paired_ci_needs_two_replicas():
    assert paired_ci([3.0]) == (None, None, None)
    assert paired_ci([]) == (None, None, None)


def test_paired_ci_excludes_zero_only_for_consistent_effects():
    low, high, sig = paired_ci([10.0, 11.0, 9.0, 10.5])
    assert sig and low > 0 and low < 10.1 < high
    low, high, sig = paired_ci([4.0, -3.0, 6.0, -2.0])  # promedio 1,25 pero cambia de signo: ruido
    assert sig is False and low < 0 < high
    assert paired_ci([0.0, 0.0, 0.0])[2] is False  # idénticos: sin diferencia


def _metrics(base: dict, prop: dict):
    def avg(seeds):
        keys = next(iter(seeds.values()))
        return [build_metric(k, sum(s[k] for s in seeds.values()) / len(seeds)).model_dump() for k in keys]

    return _compare_metrics(avg(base), avg(prop), base, prop)


def test_metric_ci_and_noise_does_not_move_the_score():
    keys = ["avg_travel_time", "avg_waiting_time", "max_queue_length", "throughput", "pending_trips", "co2_total"]
    base = {str(s): {k: 100.0 + d for k in keys} for s, d in zip(range(42, 46), [0, 5, -5, 2])}
    noisy = {str(s): {k: 100.0 + d for k in keys} for s, d in zip(range(42, 46), [4, 1, -2, 5])}  # +2 ± ruido
    metrics = _metrics(base, noisy)
    tt = next(m for m in metrics if m.key == "avg_travel_time")
    assert tt.significant is False and tt.ci95_low < 0 < tt.ci95_high
    score = _impact_score(metrics, [], [], replications=4)
    assert score.score == 50
    assert "ruido" in score.rationale[0]

    worse = {str(s): {k: v * 1.15 for k, v in m.items()} for s, m in base.items()}  # +15% consistente
    metrics = _metrics(base, worse)
    tt = next(m for m in metrics if m.key == "avg_travel_time")
    assert tt.significant is True and tt.ci95_low > 0
    assert _impact_score(metrics, [], [], replications=4).score < 50


def test_old_runs_without_replicates_keep_previous_behaviour():
    m = _compare_metrics(
        [build_metric("avg_travel_time", 100).model_dump()], [build_metric("avg_travel_time", 110).model_dump()]
    )[0]
    assert isinstance(m, ComparisonMetric) and m.significant is None and m.ci95_low is None
    assert _impact_score([m], [], []).score < 50
