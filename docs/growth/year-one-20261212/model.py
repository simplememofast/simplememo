"""Offline decision model. USD; expected cohorts, not recognized company accounts."""

from dataclasses import asdict, dataclass, replace
import json
import math


@dataclass(frozen=True)
class Plan:
    annual: float = 29.99
    monthly: float = 2.99
    annual_share: float = 0.70
    churn: float = 0.08
    refund: float = 0.03
    price_factor: float = 1.0
    fee: float = 0.15
    direct_per_install: float = 0.10
    direct_per_paid_month: float = 0.22
    fixed_direct: float = 24000
    paid_rate: float = 0.021
    store_rate: float = 0.25
    web_rate: float = 0.05
    weights: tuple = (1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 12)


def schedule(plan, buyers):
    if len(plan.weights) != 12 or min(plan.weights) < 0 or sum(plan.weights) <= 0:
        raise ValueError('Expected 12 nonnegative months and positive volume')
    if not all(0 <= rate <= 1 for rate in (plan.annual_share, plan.churn, plan.refund, plan.fee)):
        raise ValueError('Invalid probability')
    if not all(0 < rate <= 1 for rate in (plan.web_rate, plan.store_rate, plan.paid_rate)):
        raise ValueError('Zero or invalid conversion: no finite acquisition plan')
    if min(plan.annual, plan.monthly, plan.price_factor) <= 0 or plan.refund == 1:
        raise ValueError('No attainable positive price')
    if min(buyers, plan.direct_per_install, plan.direct_per_paid_month, plan.fixed_direct) < 0:
        raise ValueError('Negative volume or cost')
    active_yearly = active_monthly = 0
    factor = plan.price_factor * (1 - plan.refund)
    rows = []
    for month, weight in enumerate(plan.weights, 1):
        new = buyers * weight / sum(plan.weights)
        yearly = new * plan.annual_share
        active_yearly += yearly
        active_monthly = active_monthly * (1 - plan.churn) + new - yearly
        installs = new / plan.paid_rate
        monthly_value = active_monthly * plan.monthly
        billings = factor * (yearly * plan.annual + monthly_value)
        service = factor * (active_yearly * plan.annual / 12 + monthly_value)
        paid_months = active_yearly + active_monthly
        direct = (paid_months * plan.direct_per_paid_month + installs * plan.direct_per_install
                  + plan.fixed_direct / 12)
        gross = service * (1 - plan.fee) - direct
        rows.append(dict(month=month, new=new, paid_months=paid_months, installs=installs,
                         billings=billings, service=service, direct=direct, gross=gross,
                         service_run_rate=12 * service))
    return rows


def solve(plan, target=1_000_000):
    if target <= 0:
        raise ValueError('A positive target is required')
    unit = schedule(plan, 1)
    bill = sum(row['billings'] for row in unit)
    value = sum(row['service'] for row in unit)
    buyers = math.ceil(target / value)
    rows = schedule(plan, buyers)
    totals = {key: sum(row[key] for row in rows) for key in
              ('new', 'paid_months', 'installs', 'billings', 'service', 'direct', 'gross')}
    installs = totals['installs']
    service = totals['service']
    variable = totals['direct'] - plan.fixed_direct
    margin = totals['gross'] / service
    budget = service * (0.5 - plan.fee) - totals['direct']
    unit_slack = (budget + plan.fixed_direct) / buyers
    margin_minimum = (math.ceil(plan.fixed_direct / unit_slack) if unit_slack > 0 else
                      (0 if unit_slack == 0 and plan.fixed_direct == 0 else None))
    both = max(buyers, margin_minimum) if margin_minimum is not None else None
    return dict(assumptions=asdict(plan), buyers=buyers, billings_buyers=math.ceil(target / bill),
                service_unit=value, billings_unit=bill, totals=totals, margin=margin,
                max_install_cost=plan.direct_per_install + budget / installs,
                slack=budget, joint_minimum=both, contribution_per_buyer=(service * (1 - plan.fee) - variable) / buyers,
                web_sessions=installs / (plan.store_rate * plan.web_rate),
                store_visits=installs / plan.store_rate, rows=rows)


def verify(plan):
    result = solve(plan)
    unit = 0
    for offset, weight in enumerate(plan.weights):
        periods = 12 - offset
        receipts = sum((1 - plan.churn) ** age for age in range(periods))
        value = (plan.annual_share * plan.annual * periods / 12
                 + (1 - plan.annual_share) * plan.monthly * receipts)
        unit += weight * value * plan.price_factor * (1 - plan.refund) / sum(plan.weights)
    assert math.isclose(unit, result['service_unit'], rel_tol=1e-12)
    assert (result['buyers'] - 1) * unit < 1_000_000 <= result['buyers'] * unit
    totals = result['totals']
    assert math.isclose(totals['gross'], totals['service'] * (1 - plan.fee) - totals['direct'])
    assert totals['billings'] + 1e-7 >= totals['service']
    assert math.isclose(result['web_sessions'] * plan.web_rate * plan.store_rate * plan.paid_rate, result['buyers'])
    if result['joint_minimum'] is not None:
        rows = schedule(plan, result['joint_minimum'])
        assert sum(row['gross'] - row['service'] * 0.5 for row in rows) >= -1e-7
        if result['joint_minimum'] > result['buyers']:
            prior = schedule(plan, result['joint_minimum'] - 1)
            assert sum(row['gross'] - row['service'] * 0.5 for row in prior) < 0
    else:
        assert result['contribution_per_buyer'] <= result['service_unit'] * 0.5 + 1e-8
    return result


base = Plan()
cases = {
    'ramp': base,
    'flat': replace(base, weights=(1,) * 12),
    'early': replace(base, weights=tuple(reversed(base.weights))),
    'yearly': replace(base, annual_share=1),
    'monthly': replace(base, annual_share=0),
    'fee30': replace(base, fee=.30),
    'waste': replace(base, direct_per_install=.25),
    'low': replace(base, paid_rate=.01, price_factor=.85, churn=.15, fee=.30, refund=.06),
    'efficient': replace(base, paid_rate=.05, store_rate=.35, web_rate=.08),
    'efficient30': replace(base, paid_rate=.05, store_rate=.35, web_rate=.08, fee=.30),
    'price': replace(base, annual=49.99, monthly=4.99, paid_rate=.03),
    'combined': replace(base, paid_rate=.05, annual=49.99, monthly=4.99, fee=.30, price_factor=.85),
}

if __name__ == '__main__':
    results = {key: verify(plan) for key, plan in cases.items()}
    print(json.dumps(results, indent=2, allow_nan=False))
