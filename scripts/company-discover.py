#!/usr/bin/env python3
"""Refresh private operating metadata using existing read-only access.

No scheduler mutation, raw transcripts, shell history, secrets or email bodies.
Incomplete sources retain their previous receipt and get a separate failure.
"""
import argparse
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import stat
import subprocess
_spec = importlib.util.spec_from_file_location('company_inventory', Path(__file__).with_name('company-inventory.py'))
_inventory = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_inventory)
private_root, save, build, DEFAULT_STATE, ROOT = (_inventory.private_root, _inventory.save, _inventory.build, _inventory.DEFAULT_STATE, _inventory.ROOT)


def run(args, cwd=None, timeout=45):
    return subprocess.check_output(args, cwd=cwd, timeout=timeout, stderr=subprocess.PIPE).decode()


def local_codex():
    home = Path.home() / '.codex'
    with sqlite3.connect('file:' + str(home / 'sqlite/codex-dev.db') + '?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        scheduler = [dict(r) for r in db.execute('SELECT id,name,status,kind,rrule,last_run_at,next_run_at,target_thread_id,model,reasoning_effort,execution_environment,project_id FROM automations')]
        runs = [dict(r) for r in db.execute('SELECT thread_id,automation_id,status,created_at,updated_at,archived_reason FROM automation_runs')]
    # The scheduler DB is the execution authority. Config existence is separate;
    # do not infer an enabled job from a leftover TOML file or parse its prompt.
    configs = {p.parent.name: {'path': str(p), 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
               for p in sorted((home / 'automations').glob('*/automation.toml'))}
    automations = [dict(a, config=configs.get(a['id'])) for a in scheduler]
    orphaned = [dict(id=i, **v) for i,v in configs.items() if i not in {a['id'] for a in scheduler}]
    return dict(automations=automations, scheduler=scheduler, runs=runs, orphaned_configs=orphaned)


def claude_local():
    base = Path.home() / 'Library/Application Support/Claude'
    tasks = []
    for parent in ['local-agent-mode-sessions', 'claude-code-sessions']:
        for p in sorted((base / parent).glob('*/*/scheduled-tasks.json')):
            d = json.loads(p.read_text())
            rows = d if isinstance(d, list) else d['scheduledTasks']
            if isinstance(rows, dict):
                rows = [dict(v, id=k) for k, v in rows.items()]
            for row in rows:
                fields = ['id', 'cronExpression', 'fireAt', 'enabled', 'lastRunAt', 'filePath']
                tasks.append(dict({k: row.get(k) for k in fields}, store=str(p)))
    assets = []
    for p in sorted((Path.home() / 'Documents/Claude/Scheduled').glob('*/SKILL.md')):
        assets.append(dict(path=str(p), name=p.parent.name, sha256=hashlib.sha256(p.read_bytes()).hexdigest()))
    return dict(tasks=tasks, skill_assets=assets)


def local_jobs():
    jobs = []
    for p in sorted((Path.home() / 'Library/LaunchAgents').glob('*.plist')):
        d = plistlib.loads(p.read_bytes())
        if not re.search(r'simplememo|obsidian', json.dumps(d), re.I):
            continue
        try:
            output = run(['launchctl', 'print', f'gui/{os.getuid()}/' + d['Label']])
            evidence = [s.strip() for s in output.splitlines() if re.search(r'^\s*(state|runs|last exit code|run interval) =', s)]
            loaded = True
        except subprocess.CalledProcessError:
            loaded, evidence = False, []
        fields = ['Label', 'ProgramArguments', 'StartInterval', 'StartCalendarInterval', 'RunAtLoad', 'StandardOutPath', 'StandardErrorPath']
        jobs.append(dict({k: d.get(k) for k in fields}, loaded=loaded, runtime_evidence=evidence))
    try:
        cron = run(['crontab', '-l'])
        cron_state = dict(state='observed', related_lines=sum(bool(re.search(r'simplememo|obsidian', s, re.I)) for s in cron.splitlines()))
    except subprocess.CalledProcessError:
        cron_state = dict(state='no_user_crontab')
    return dict(jobs=jobs, cron=cron_state)


WORKFLOW_HISTORY_LIMIT = 24
STARTUP_READ_LIMIT = 16
# A runner was never assigned. Do not infer a particular account balance,
# payment failure, or budget from GitHub's disjunctive annotation.
STARTUP_MESSAGE = ('The job was not started because recent account payments have failed '
                   'or your spending limit needs to be increased.')


def github_startup_evidence(workflows):
    reads = 0

    def read(endpoint):
        nonlocal reads
        reads += 1
        return json.loads(run(['gh', 'api', endpoint], timeout=12))

    for w in workflows:
        if not w['cron'] or w['state'] != 'active' or not w['observed_runs']:
            continue
        last = max(w['observed_runs'], key=lambda r: r['created_at'])
        if (last.get('event'), last.get('status'), last.get('conclusion')) != ('schedule', 'completed', 'failure'):
            continue
        repo = 'simplememofast/' + w['repo']
        run_id, attempt = last.get('id'), last.get('run_attempt')
        check = w['startup_check'] = dict(state='unverified', run_id=run_id, run_attempt=attempt)
        if (type(run_id) is not int or run_id < 1 or type(attempt) is not int or attempt < 1
                or last.get('head_branch') != 'main'
                or last.get('html_url') != f'https://github.com/{repo}/actions/runs/{run_id}'
                or not re.fullmatch(r'[a-f0-9]{40}', last.get('head_sha') or '')):
            continue
        if reads + 2 > STARTUP_READ_LIMIT:
            check['state'] = 'request_cap_reached'
            continue
        try:
            page = read(f'repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')
            jobs = page['jobs']
            if not isinstance(jobs, list) or type(page['total_count']) is not int or page['total_count'] != len(jobs):
                raise ValueError('Incomplete job list')
            if len(jobs) != 1:
                check['state'] = 'not_single_job'
                continue
            job = jobs[0]
            job_id = job['id']
            if (type(job_id) is not int or job_id < 1 or type(job['run_id']) is not int
                    or type(job['run_attempt']) is not int or job['run_id'] != run_id or job['run_attempt'] != attempt
                    or job['head_sha'] != last['head_sha'] or job['head_branch'] != 'main'
                    or job['status'] != 'completed' or job['conclusion'] != 'failure'
                    or job['check_run_url'] != f'https://api.github.com/repos/{repo}/check-runs/{job_id}'):
                raise ValueError('Mismatched job')
            if (job['steps'] != [] or type(job['runner_id']) is not int
                    or job['runner_id'] != 0 or job['runner_name'] != ''):
                check['state'] = 'runner_or_steps_present'
                continue
            annotations = read(f'repos/{repo}/check-runs/{job_id}/annotations?per_page=100')
            if not isinstance(annotations, list) or len(annotations) >= 100:
                raise ValueError('Unbounded annotation list')
            matches = [a for a in annotations if a.get('annotation_level') == 'failure'
                       and a.get('path') == '.github' and a.get('message', '').startswith(STARTUP_MESSAGE)]
            if len(matches) == 1:
                check.update(state='account_billing_or_spending_limit', job_id=job_id,
                             head_sha=job['head_sha'], runner_assigned=False, steps=0,
                             annotation_sha256=hashlib.sha256(matches[0]['message'].encode()).hexdigest())
            else:
                check['state'] = 'no_matching_annotation'
        except (OSError, subprocess.SubprocessError, KeyError, ValueError, TypeError, AttributeError):
            check['state'] = 'metadata_read_failed'
    return {'limit': STARTUP_READ_LIMIT, 'requests': reads}


def github():
    workflows = []
    history_reads = 0
    for name in ['simplememo', 'simplememo-api', 'simplememo-ios']:
        repo = ROOT if name == 'simplememo' else Path.home() / name
        run(['git', 'fetch', 'origin', 'main'], cwd=repo)
        sha = run(['git', 'rev-parse', 'origin/main'], cwd=repo).strip()
        remote = 'simplememofast/' + name
        defs = json.loads(run(['gh', 'api', f'repos/{remote}/actions/workflows?per_page=100']))
        if defs['total_count'] > 100:
            raise ValueError('Workflow inventory pagination requires continuation')
        history = json.loads(run(['gh', 'api', f'repos/{remote}/actions/runs?per_page=100']))['workflow_runs']
        for w in defs['workflows']:
            try:
                body = run(['git', 'show', sha + ':' + w['path']], cwd=repo)
            except subprocess.CalledProcessError:
                body = ''
            cron = re.findall(r'^\s*-\s*cron:\s*[\'\"]([^\'\"]+)', body, re.M)
            triggers = re.findall(r'^  (schedule|workflow_dispatch|push|pull_request|workflow_run|repository_dispatch):', body, re.M)
            latest = [r for r in history if r['workflow_id'] == w['id']][:5]
            history_scope = 'at most five matching runs from latest 100 repository runs; older executions not queried'
            lookup = {'state': 'repository_window', 'additional_requests': 0}
            if cron and w['state'] == 'active' and len(latest) < 5:
                if history_reads >= WORKFLOW_HISTORY_LIMIT:
                    lookup = {'state': 'request_cap_reached', 'additional_requests': 0}
                else:
                    history_reads += 1
                    try:
                        direct = json.loads(run(['gh', 'api', f'repos/{remote}/actions/workflows/{w["id"]}/runs?per_page=5']))
                        rows = direct.get('workflow_runs')
                        if not isinstance(rows, list) or len(rows) > 5 or any(
                            not isinstance(r, dict) or r.get('workflow_id') != w['id']
                            or r.get('repository', {}).get('full_name') != remote
                            or type(r.get('id')) is not int or r['id'] < 1
                            for r in rows
                        ):
                            raise ValueError('Unexpected workflow history identity or bound')
                        if len({r['id'] for r in rows}) != len(rows):
                            raise ValueError('Duplicate workflow run identity')
                        for row in rows:
                            created = dt.datetime.fromisoformat(row['created_at'].replace('Z', '+00:00'))
                            updated = dt.datetime.fromisoformat(row['updated_at'].replace('Z', '+00:00'))
                            if (created.tzinfo is None or updated.tzinfo is None or updated < created
                                    or not isinstance(row.get('status'), str) or not row['status']
                                    or not isinstance(row.get('event'), str) or not row['event']
                                    or not re.fullmatch(r'[a-f0-9]{40}', row.get('head_sha') or '')
                                    or (row.get('conclusion') == 'success' and row['status'] != 'completed')):
                                raise ValueError('Incomplete or inconsistent workflow run metadata')
                        # An independently read page may be stale. Same-ID
                        # updates must preserve identity and advance time;
                        # contradictions retain the entire fallback below.
                        merged = {r['id']: r for r in latest}
                        for row in rows:
                            previous = merged.get(row['id'])
                            if previous is not None:
                                identity = ['workflow_id', 'repository', 'created_at', 'head_sha', 'event']
                                for key in identity:
                                    old = previous.get(key)
                                    new = row.get(key)
                                    if key == 'repository':
                                        old, new = old.get('full_name'), new.get('full_name')
                                    if old != new:
                                        raise ValueError('Conflicting workflow run identity')
                                old_time = dt.datetime.fromisoformat(previous['updated_at'].replace('Z', '+00:00'))
                                new_time = dt.datetime.fromisoformat(row['updated_at'].replace('Z', '+00:00'))
                                if new_time < old_time or (new_time == old_time and any(
                                    previous.get(key) != row.get(key)
                                    for key in ['status', 'conclusion', 'run_attempt']
                                )):
                                    raise ValueError('Stale or conflicting workflow run observation')
                            merged[row['id']] = row
                        latest = sorted(merged.values(), key=lambda r: r.get('created_at') or '', reverse=True)[:5]
                        history_scope = 'at most five latest observed runs from workflow-specific page plus repository window; older executions not queried'
                        lookup = {'state': 'workflow_page', 'additional_requests': 1}
                    except (subprocess.SubprocessError, OSError, ValueError, TypeError, AttributeError, KeyError):
                        lookup = {'state': 'workflow_read_failed', 'additional_requests': 1}
            fields = ['id', 'created_at', 'updated_at', 'status', 'conclusion', 'event', 'head_sha', 'html_url',
                      'run_attempt', 'head_branch']
            workflows.append(dict(repo=name, sha=sha, **{k:w[k] for k in ['id', 'name', 'path', 'state']},
                definition_present=bool(body), cron=cron, trigger_types=triggers,
                code_paths=sorted(set(re.findall(r'(?:scripts|growth/scripts)/[A-Za-z0-9_./-]+\.(?:mjs|js|py|sh)', body))),
                source_sha256=hashlib.sha256(body.encode()).hexdigest(),
                observed_runs=[{k:r.get(k) for k in fields} for r in latest], run_read_complete=False,
                history_scope=history_scope, history_lookup=lookup))
    return dict(workflows=workflows, history_lookup_budget={'limit': WORKFLOW_HISTORY_LIMIT, 'requests': history_reads},
                startup_lookup_budget=github_startup_evidence(workflows))


def cloud_routines():
    # The existing normalizer deliberately discards prompts/session context.
    script = """import {execFileSync} from 'node:child_process';
import {collect} from './scripts/routine-observer.mjs';
const credential=JSON.parse(execFileSync('security',['find-generic-password','-s','Claude Code-credentials','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
const d=await collect({token:credential.claudeAiOauth?.accessToken});
process.stdout.write(JSON.stringify(d));"""
    return json.loads(run(['node', '--input-type=module', '-e', script], cwd=ROOT, timeout=90))


CLOUDFLARE_HEALTH_SQL = """WITH recent AS (
SELECT *, ROW_NUMBER() OVER (PARTITION BY job_name,cron_expression ORDER BY started_at DESC,id DESC) AS newest,
MAX(CASE WHEN errors>0 OR last_error IS NOT NULL THEN finished_at END)
  OVER (PARTITION BY job_name,cron_expression) AS failure_cutoff
FROM cron_run_log WHERE started_at >= (unixepoch()-2592000)*1000
), tagged AS (
SELECT *,
  CASE WHEN job_name='ops_alerts' AND started_at>failure_cutoff AND finished_at>=started_at
    AND last_error IS NULL AND errors IS NULL THEN
    CASE WHEN sent>0 THEN 'output'
         WHEN skipped=1 AND reason='alert_email_unset' THEN 'unconfigured'
         WHEN skipped=1 AND sent=0 AND instr(reason,'all_muted:')=1 THEN 'muted'
         WHEN skipped=1 AND sent=0 AND (instr(reason,'billing:ok ')=1 OR instr(reason,'billing:unjudged(')=1
           OR instr(reason,'billing_catalog_and_purchase_rate:unassessable ')=1) THEN 'no_notification'
    END
  END AS ops_disposition
FROM recent
)
SELECT job_name,cron_expression,COUNT(*) AS runs,MAX(started_at) AS last_run,
MAX(CASE WHEN COALESCE(errors,0)=0 AND last_error IS NULL THEN finished_at END) AS last_no_error,
MAX(CASE WHEN errors>0 OR last_error IS NOT NULL THEN finished_at END) AS last_failure,
SUM(CASE WHEN errors>0 OR last_error IS NOT NULL THEN 1 ELSE 0 END) AS failures,
SUM(CASE WHEN sent>0 THEN 1 ELSE 0 END) AS runs_with_output,
MAX(CASE WHEN newest=1 THEN finished_at END) AS latest_finished,
MAX(CASE WHEN newest=1 THEN errors END) AS latest_errors,
MAX(CASE WHEN newest=1 THEN CASE WHEN last_error IS NULL THEN 0 ELSE 1 END END) AS latest_thrown,
MAX(CASE WHEN newest=1 THEN eligible END) AS latest_eligible,
MAX(CASE WHEN newest=1 THEN sent END) AS latest_sent,
MAX(CASE WHEN newest=1 THEN reason END) AS latest_reason,
COUNT(CASE WHEN started_at>failure_cutoff THEN 1 END) AS later_runs,
COUNT(CASE WHEN started_at>failure_cutoff AND finished_at>=started_at
  AND last_error IS NULL AND errors=0 THEN 1 END) AS later_zero_errors,
COUNT(CASE WHEN started_at>failure_cutoff AND finished_at>=started_at
  AND last_error IS NULL AND errors IS NULL THEN 1 END) AS later_missing_errors,
COUNT(CASE WHEN (errors>0 OR last_error IS NOT NULL) AND (
  (job_name='daily_actions' AND (instr(last_error,'daily_actions_delivery: ')=1
    OR instr(' '||reason,' delivery_error=')>0))
  OR (job_name='ops_alerts' AND errors>0 AND reason IN
     ('send_failed','send_failed cloudflare:paused','send_failed cloudflare:unread'))
  OR (job_name='reminder_event_retention' AND errors>0 AND reason='invalid_scheduled_time')
) THEN 1 END) AS known_failures,
COUNT(CASE WHEN ops_disposition='output' THEN 1 END) AS ops_later_output,
COUNT(CASE WHEN ops_disposition='muted' THEN 1 END) AS ops_later_muted,
COUNT(CASE WHEN ops_disposition='no_notification' THEN 1 END) AS ops_later_no_notification,
COUNT(CASE WHEN ops_disposition='unconfigured' THEN 1 END) AS ops_later_unconfigured
FROM tagged GROUP BY job_name,cron_expression"""



# Use the exact existing npx installation when present. A stuck npm launch
# must not prevent a read-only inventory. Check it before the profile launcher
# supplies credentials. Never scan arbitrary CLI directories or try a new token.
WRANGLER_SPEC = 'wrangler@4.129.0'
WRANGLER_FILES = {
    'package.json': '9deabb00f2b40ed3090db4b0ed350136b2e3bc268ba24cc1f9d20ea2079c59fd',
    'bin/wrangler.js': '780661a508810f3b65786895b1ca9aacbc4f55d329ae6b8c1e49ec8433569f77',
    'wrangler-dist/cli.js': '0a7bc2107ca92b2cc6db58b6a36d38d44b549eebd7db7ec34c36db9da7a91264',
}


def wrangler_command():
    # npm's single-spec cache key. An absent install uses the original pin.
    key = hashlib.sha512(WRANGLER_SPEC.encode()).hexdigest()[:16]
    home = Path.home()
    cache = home / '.npm' / '_npx' / key
    if not os.path.lexists(cache):
        return ['npx', WRANGLER_SPEC]
    package = cache / 'node_modules' / 'wrangler'
    for name, expected in WRANGLER_FILES.items():
        file = package / name
        item = home
        for part in file.relative_to(home).parts:
            item = item / part
            info = item.lstat()
            valid_kind = stat.S_ISREG(info.st_mode) if item == file else stat.S_ISDIR(info.st_mode)
            if not valid_kind or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise ValueError('Untrusted local Wrangler path')
        if info.st_size > 32 * 1024 * 1024 or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise ValueError('Unexpected local Wrangler installation')
    launcher = package / 'bin' / 'wrangler.js'
    if not os.access(launcher, os.X_OK):
        raise ValueError('Local Wrangler launcher is not executable')
    return [str(launcher)]


def cloudflare_health():
    runbook = Path.home() / '.config/cloudflare/simplememo/RUNBOOK.md'
    if not runbook.is_file():
        raise ValueError('Read the existing Cloudflare runbook before diagnosis')
    return json.loads(run([str(Path.home()/'.local/bin/simplememo-cf'),'observe',*wrangler_command(),'d1','execute','simplememo_reminders','--remote','--command',CLOUDFLARE_HEALTH_SQL,'--json'], cwd=Path.home()/'simplememo-api',timeout=90))


def readiness_run(health, now):
    """Only the successful daily owner can identify a stored accounting sample."""
    if len(health) != 1 or health[0]['success'] is not True:
        return None
    rows = [r for r in health[0]['results'] if r['job_name'] == 'freee_balance']
    if len(rows) != 1:
        return None
    row = rows[0]
    start, end = row['last_run'], row['latest_finished']
    if (row['cron_expression'] != '0 1 * * *'
            or any(type(row[k]) is not int or row[k] != 0 for k in ('latest_errors', 'latest_thrown'))
            or not str(row['latest_reason']).endswith(' readiness=stored')
            or type(start) is not int or type(end) is not int or row['last_no_error'] != end
            or not now.timestamp() * 1000 - 30 * 3600000 <= start <= end <= now.timestamp() * 1000):
        return None
    return start


def readiness_projection(value, start):
    """Allowlist only what the existing readiness decision uses, never provider text or financial data."""
    observed = dt.datetime.fromtimestamp(start / 1000, dt.timezone.utc)
    day = observed.astimezone(dt.timezone(dt.timedelta(hours=9))).date()
    if (value['ok'] is not True or value['schema'] != 'freee_readiness_v2'
            or value['observed_at'] != observed.isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            or value['complete_audit'] is not False or value['four_way_reconciliation'] != 'not_performed'
            or type(value['source_limit']) is not int or value['source_limit'] != 100):
        raise ValueError('Unexpected accounting observation')
    for period in ('issue', 'upload'):
        if (value['start_' + period + '_date'] != (day - dt.timedelta(days=89)).isoformat()
                or value['end_' + period + '_date'] != day.isoformat()):
            raise ValueError('Unexpected accounting period')
    expenses, invoices, files = (value[k] for k in ('expense_sample', 'issued_invoice_sample', 'file_box_sample'))
    for group, fields in [(expenses, ['receipt_deals_observed', 'receipt_deals_unknown']),
                          (invoices, ['with_deal_link']),
                          (files, ['confirmed', 'deleted', 'ignored', 'unknown_status'])]:
        if (type(group['rows']) is not int or not 0 <= group['rows'] <= 100
                or any(type(group[k]) is not int or not 0 <= group[k] <= group['rows'] for k in fields)
                or (len(fields) > 1 and sum(group[k] for k in fields) != group['rows'])):
            raise ValueError('Invalid readiness counts')
    confirmed = expenses['with_confirmed_receipts']
    if expenses['receipt_deals_unknown']:
        if confirmed is not None:
            raise ValueError('Unknown expense attachments')
    elif type(confirmed) is not int or not 0 <= confirmed <= expenses['rows']:
        raise ValueError('Invalid expense attachment count')
    return dict(schema='freee_readiness_v2', observed_at=value['observed_at'], window_days=90,
                complete_audit=False, four_way_reconciliation='not_performed',
                expense_rows=expenses['rows'], issued_invoice_rows=invoices['rows'], file_rows=files['rows'],
                confirmed_files=files['confirmed'], unknown_attachments=expenses['receipt_deals_unknown'])


def stored_readiness(start):
    # Never use the live accounting or balance endpoints. The only allowed
    # read is this already-stored aggregate in the documented namespace.
    home = Path.home()
    runbook = (home / '.config/cloudflare/simplememo/RUNBOOK.md').read_text()
    namespaces = re.findall(r'^- KV: `RELAY_KV` / `([a-f0-9]{32})`\s*$', runbook, re.M)
    if len(namespaces) != 1:
        raise ValueError('Unverified accounting namespace')
    text = run([str(home / '.local/bin/simplememo-cf'), 'observe', *wrangler_command(),
                'kv', 'key', 'get', 'freee:readiness:latest', '--namespace-id', namespaces[0], '--remote'],
               cwd=home / 'simplememo-api', timeout=40)
    if len(text) > 65536:
        raise ValueError('Unexpected readiness response size')
    return readiness_projection(json.loads(text), start)


def save_cloudflare(discovery, health, now, failures):
    raw = discovery / 'cloudflare-cron-health.json'
    save(raw, health)
    meta = dict(observed_at=now.isoformat(), profile='observe', method='fixed aggregate SELECT',
                scope_days=30, current_run_evidence_version=1, raw_sha256=hashlib.sha256(raw.read_bytes()).hexdigest())
    try:
        start = readiness_run(health, now)
        if start is not None:
            sample = discovery / 'freee-readiness.json'
            save(sample, stored_readiness(start))
            meta['readiness_sha256'] = hashlib.sha256(sample.read_bytes()).hexdigest()
    except Exception:
        failures.append(dict(source='freee-readiness.json', state='refresh_failed', previous_receipt_retained=True))
    # Absence of a new hash prevents an earlier sample from appearing current.
    save(discovery / 'cloudflare-cron-health-meta.json', meta)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-root', type=Path, default=DEFAULT_STATE)
    parser.add_argument('--remote', action='store_true', help='Weekly: GitHub definitions/history and existing Claude read-only observer')
    parser.add_argument('--cloudflare', action='store_true', help='Read D1 cron health and the matching stored accounting sample after reading the Cloudflare runbook')
    args = parser.parse_args()
    state = private_root(args.state_root)
    discovery = private_root(state / 'discovery')
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    failures = []
    sources = [('codex.json', local_codex), ('claude-local.json', claude_local), ('launchd.json', local_jobs)]
    if args.remote:
        sources += [('github.json', github), ('claude-cloud.json', cloud_routines)]
    archive = private_root(state / 'history')
    previous = state / 'automation-registry.json'
    if previous.exists():
        old = json.loads(previous.read_text())
        save(archive / ('registry-' + now.replace(':','-') + '.json'), old)
    for name, collect in sources:
        try:
            value = collect()
            value.setdefault('observed_at', now)
            save(discovery / name, value)
        except Exception:
            failures.append(dict(source=name, state='refresh_failed', previous_receipt_retained=True))
    if args.cloudflare:
        try:
            save_cloudflare(discovery, cloudflare_health(), dt.datetime.now(dt.timezone.utc), failures)
        except Exception:
            failures.append(dict(source='cloudflare-cron-health.json',state='refresh_failed',previous_receipt_retained=True))
    save(discovery / 'refresh.json', dict(observed_at=now, failures=failures))
    registry = build(discovery)
    save(state / 'automation-registry.json', registry)
    print(json.dumps(dict(jobs=len(registry['jobs']), failures=failures, remote_requested=args.remote)))


if __name__ == '__main__':
    main()
