from sqlmodel import Session

from app.errors import ApiError
from app.models import BASELINE_ID
from app.schemas import Comparison, ComparisonMetric, ComparisonScenario, InterventionList, Metric, RunStatus
from app.services.scenarios import get_row, latest_run


def compare(session: Session, scenario_id: str) -> Comparison:
    scenario = get_row(session, scenario_id)
    baseline_id = scenario.baseline_scenario_id or BASELINE_ID

    proposed_run = latest_run(session, scenario.id, [RunStatus.DONE])
    if proposed_run is None:
        raise ApiError(409, "RUN_NOT_DONE", f"Scenario {scenario.id} has no finished run")
    baseline_run = latest_run(session, baseline_id, [RunStatus.DONE])
    if baseline_run is None:
        raise ApiError(409, "RUN_NOT_DONE", "Baseline has no finished run")

    base = {m["key"]: Metric.model_validate(m) for m in baseline_run.metrics or []}
    metrics = []
    for raw in proposed_run.metrics or []:
        prop = Metric.model_validate(raw)
        b = base.get(prop.key)
        if b is None:
            continue
        delta = prop.value - b.value
        metrics.append(
            ComparisonMetric(
                key=prop.key,
                label=prop.label,
                unit=prop.unit,
                better=prop.better,
                baseline=b.value,
                proposed=prop.value,
                delta=round(delta, 1),
                delta_pct=round(delta / b.value * 100, 1) if b.value else None,
                improved=delta < 0 if prop.better == "lower" else delta > 0,
            )
        )

    return Comparison(
        scenario=ComparisonScenario(
            id=scenario.id,
            name=scenario.name,
            interventions=InterventionList.validate_python(scenario.interventions),
        ),
        baseline_run_id=baseline_run.id,
        proposed_run_id=proposed_run.id,
        metrics=metrics,
    )
