"""Replay the 100 amendments and recheck the published stress grid offline."""

import hashlib
import math
import re
from pathlib import Path

import model


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def stress(number):
    if not 1 <= number <= 100:
        raise ValueError('Expected a round in 1..100')
    rates = [.005, .01, .015, .021, .025, .03, .04, .05, .075, .10]
    costs = [.02, .04, .06, .08, .10, .12, .15, .20, .25, .30]
    row, column = divmod(number - 1, 10)
    plan = model.replace(model.base, paid_rate=rates[row], direct_per_install=costs[column])
    result = model.verify(plan)
    independent = 1 - plan.fee - (
        costs[column] / rates[row] + plan.direct_per_paid_month * result['totals']['paid_months'] / result['buyers']
        + plan.fixed_direct / result['buyers']
    ) / result['service_unit']
    assert math.isclose(independent, result['margin'], abs_tol=1e-10)
    return plan, result


def stress_text(number):
    plan, result = stress(number)
    status = '通過' if result['margin'] >= .5 else '棄却'
    return (f'有料化 {plan.paid_rate:.1%}、DL費 ${plan.direct_per_install:.2f} → '
            f'粗利率 {result["margin"]:.2%}、{status}')


def amend(chapters, number, decision):
    index, position = divmod(number - 1, 4)
    if position == 0:
        chapters[index] += '\n\n### 採否を変える条件\n'
    chapters[index] += f'\n- {number:03d}｜{decision}'


def check():
    if not __debug__:
        raise RuntimeError('Run verification without -O or -OO')
    directory = Path(__file__).parent
    chapters = {}
    for path in sorted(directory.glob('[A-Z][0-9]*.md')):
        for item in re.split('(?m)(?=^## )', path.read_text(encoding='utf-8').strip()):
            if not item:
                continue
            label = re.match(r'^## ([A-Z]\d+)　', item)[1]
            assert label not in chapters, label
            chapters[label] = item.strip()
    expected = [chapters[f'B{number:02d}'] for number in range(1, 26)]
    drafts = [text.split('\n\n### 採否を変える条件')[0] for text in expected]
    grid = [line.strip('|').split('|') for line in chapters['D03'].splitlines() if line.startswith('|')]
    assert len(grid) == 12 and all(len(row) == 11 for row in grid)
    approvals = 0
    for number in range(1, 101):
        log = chapters[f'P{(number - 1) // 4 + 1:02d}']
        entry = log.split(f'### {number:03d}｜')[1].split('\n### ')[0]
        decision = re.search(r'(?m)^- 決定｜(.+)$', entry)[1]
        before = fingerprint('\n\n'.join(drafts))
        amend(drafts, number, decision)
        after = fingerprint('\n\n'.join(drafts))
        assert before != after and f'{before} → {after}' in entry, number
        validation = stress_text(number)
        assert validation in entry, number
        row, column = divmod(number - 1, 10)
        plan, result = stress(number)
        assert grid[row + 2][0].strip() == f'{plan.paid_rate:.1%}'
        assert int(grid[0][column + 1]) == round(plan.direct_per_install * 100)
        shown = grid[row + 2][column + 1].strip()
        assert shown == f'{result["margin"]:.1%}' and (float(shown[:-1]) >= 50) == validation.endswith('通過'), number
        approvals += validation.endswith('通過')
    assert drafts == expected
    topics = {key for key in chapters if key.startswith('T')}
    details = '\n'.join(text for key, text in chapters.items() if key.startswith('U'))
    pairs = re.findall(r'(?m)^### (T\d+) · \S+　`(/[^`]*?)`', details)
    for card in re.split(r'(?m)^### ', details):
        if '両版とも30表示未満' in card:
            current = re.search(r'→　([\d,]+) / [\d,]+　｜ CTR', card)[1]
            peer = re.search(r'版は([\d,]+) / [\d,]+。両版とも30表示未満', card)[1]
            assert max(int(value.replace(',', '')) for value in (current, peer)) < 30, card.splitlines()[0]
    assert len(pairs) == len({route for topic, route in pairs}) == 2332
    assert {topic for topic, route in pairs} == topics and len(topics) == 249
    forward = [(topic, lang, page) for topic in topics for lang, page in re.findall(
        r'(?m)^\| (\S+) \| [^\n]+\| (U\d+) \|$', chapters[topic])]
    reverse = [(topic, lang, page) for page, text in chapters.items() if page.startswith('U')
               for topic, lang in re.findall(r'(?m)^### (T\d+) · (\S+)　`', text)]
    assert len(forward) == len(pairs) and sorted(forward) == sorted(reverse)
    assert len({fingerprint(text) for text in chapters.values()}) == len(chapters)
    assert len(chapters) == 1164 and approvals == 35
    for plan in model.cases.values():
        model.verify(plan)
    print(f'{len(chapters)} pages, {len(pairs)} paths, 100 revisions, {approvals}/100 stress cases at or above 50%')


if __name__ == '__main__':
    check()
