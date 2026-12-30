"""Offline metadata tests; no GitHub request, collector or scheduler is run."""
import importlib.util
import datetime as dt
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('discovery', Path(__file__).with_name('company-discover.py'))
DISCOVERY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(DISCOVERY)
REPO = 'simplememofast/simplememo'


def workflow(ident, cron=True, state='active'):
    return {'id': ident, 'name': 'Job ' + str(ident), 'path': '.github/workflows/job-' + str(ident) + '.yml',
            'state': state, 'cron_test': cron}


def observed(ident, job=10, outcome='success'):
    return {'id': ident, 'workflow_id': job, 'repository': {'full_name': REPO},
            'created_at': '2026-09-13T22:57:11Z', 'updated_at': '2026-09-13T22:57:41Z',
            'status': 'completed', 'conclusion': outcome, 'event': 'schedule', 'head_sha': 'a' * 40,
            'html_url': 'https://github.com/' + REPO + '/actions/runs/' + str(ident)}


class MetadataTests(unittest.TestCase):
    def collect(self, definitions, history, responses, cap=24):
        calls = []

        def run(args, cwd=None, **kwargs):
            calls.append(args)
            if args[:2] == ['git', 'fetch']:
                return ''
            if args[:2] == ['git', 'rev-parse']:
                return 'a' * 40
            if args[:2] == ['git', 'show']:
                w = next(w for w in definitions if args[2].endswith(':' + w['path']))
                return 'on:\n  schedule:\n    - cron: "0 21 * * *"\n' if w['cron_test'] else 'on:\n  workflow_dispatch:\n'
            self.assertEqual(args[:2], ['gh', 'api'])
            endpoint = args[2]
            main = endpoint.startswith('repos/' + REPO + '/')
            if '/actions/workflows?' in endpoint:
                return json.dumps({'total_count': len(definitions) if main else 0,
                                   'workflows': definitions if main else []})
            if '/actions/runs?' in endpoint:
                return json.dumps({'workflow_runs': history if main else []})
            ident = int(endpoint.split('/workflows/')[1].split('/')[0])
            self.assertTrue(endpoint.endswith('/runs?per_page=5'))
            response = responses[ident]
            if isinstance(response, Exception):
                raise response
            return json.dumps(response)

        with patch.object(DISCOVERY, 'run', run), patch.object(DISCOVERY, 'WORKFLOW_HISTORY_LIMIT', cap):
            result = DISCOVERY.github()
        return result, calls

    def test_busy_repository_retains_actual_daily_success(self):
        history = [observed(i, job=99) for i in range(100, 200)]
        result, calls = self.collect([workflow(10)], history, {10: {'workflow_runs': [observed(1)]}})
        row = result['workflows'][0]
        self.assertEqual(row['observed_runs'][0]['id'], 1)
        self.assertEqual(row['history_lookup']['state'], 'workflow_page')
        self.assertFalse(row['run_read_complete'])
        self.assertEqual(result['history_lookup_budget']['requests'], 1)
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / 'github.json').write_text(json.dumps(result))
            registry = DISCOVERY._inventory.build(folder)
            job = next(j for j in registry['jobs'] if j['id'] == 'github:simplememo:10')
            self.assertEqual(job['last_successful_run']['id'], 1)
            self.assertEqual(job['health']['state'], 'success')
            self.assertEqual(job['health']['business_success'], 'not_inferred')
        self.assertTrue(all(args[:2] != ['gh', 'workflow'] for args in calls))

    def test_no_duplicate_lookup_for_full_inactive_or_manual_history(self):
        definitions = [workflow(10), workflow(20, state='disabled_manually'), workflow(30, cron=False)]
        result, _ = self.collect(definitions, [observed(i) for i in range(1, 6)], {})
        self.assertEqual(result['history_lookup_budget']['requests'], 0)
        self.assertEqual(len(result['workflows'][0]['observed_runs']), 5)
        self.assertTrue(all(w['history_lookup']['state'] == 'repository_window' for w in result['workflows']))

    def test_partial_read_failure_and_global_cap_preserve_fallback_and_other_jobs(self):
        definitions = [workflow(10), workflow(20), workflow(30)]
        fallback = observed(1, outcome='failure')
        result, _ = self.collect(definitions, [fallback], {
            10: subprocess.CalledProcessError(1, 'gh'), 20: {'workflow_runs': [observed(2, job=20)]}}, cap=2)
        rows = result['workflows']
        self.assertEqual([w['history_lookup']['state'] for w in rows],
                         ['workflow_read_failed', 'workflow_page', 'request_cap_reached'])
        self.assertEqual(rows[0]['observed_runs'][0]['conclusion'], 'failure')
        self.assertEqual(rows[1]['observed_runs'][0]['conclusion'], 'success')
        self.assertEqual(result['history_lookup_budget'], {'limit': 2, 'requests': 2})
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / 'github.json').write_text(json.dumps(result))
            registry = DISCOVERY._inventory.build(folder)
            gaps = [g for g in registry['known_gaps'] if g['id'].startswith('github-history:')]
            self.assertEqual(len(gaps), 2)
            job = next(j for j in registry['jobs'] if j['id'] == 'github:simplememo:10')
            self.assertEqual(job['last_failure']['id'], 1)

    def test_wrong_owner_malformed_or_unbounded_pages_cannot_replace_observed_failure(self):
        responses = [None, {'workflow_runs': None}, {'workflow_runs': [observed(2, job=20)]},
                     {'workflow_runs': [{**observed(2), 'repository': {'full_name': 'other/repo'}}]},
                     {'workflow_runs': [observed(2), observed(2)]},
                     {'workflow_runs': [{**observed(2), 'created_at': None}]},
                     {'workflow_runs': [{**observed(2), 'updated_at': '2026-09-12T00:00:00Z'}]},
                     {'workflow_runs': [{**observed(2), 'status': 'in_progress'}]},
                     {'workflow_runs': [{**observed(2), 'head_sha': None}]},
                     {'workflow_runs': [observed(i) for i in range(2, 8)]}]
        for response in responses:
            with self.subTest(response=response):
                result, _ = self.collect([workflow(10)], [observed(1, outcome='failure')], {10: response})
                row = result['workflows'][0]
                self.assertEqual(row['history_lookup']['state'], 'workflow_read_failed')
                self.assertEqual(row['observed_runs'][0]['conclusion'], 'failure')

    def test_direct_rerun_metadata_replaces_same_id_without_duplicate_or_losing_other_rows(self):
        history = [observed(1, outcome='failure'), observed(2)]
        later = {**observed(1), 'updated_at': '2026-09-14T22:57:41Z'}
        result, _ = self.collect([workflow(10)], history, {10: {'workflow_runs': [later]}})
        rows = result['workflows'][0]['observed_runs']
        self.assertEqual(len(rows), 2)
        self.assertEqual(next(r for r in rows if r['id'] == 1)['conclusion'], 'success')

    def test_stale_conflicting_or_changed_identity_cannot_erase_newer_failure(self):
        fallback = {**observed(1, outcome='failure'), 'updated_at': '2026-09-14T22:57:41Z'}
        responses = [observed(1),
                     {**observed(1), 'updated_at': fallback['updated_at']},
                     {**observed(1), 'updated_at': '2026-09-15T22:57:41Z', 'head_sha': 'b' * 40},
                     {**observed(1), 'updated_at': '2026-09-15T22:57:41Z', 'event': 'push'},
                     {**observed(1), 'updated_at': '2026-09-15T22:57:41Z',
                      'created_at': '2026-09-14T22:57:11Z'}]
        for response in responses:
            with self.subTest(response=response):
                result, _ = self.collect([workflow(10)], [fallback],
                                         {10: {'workflow_runs': [observed(3), response]}})
                row = result['workflows'][0]
                self.assertEqual(row['history_lookup']['state'], 'workflow_read_failed')
                self.assertEqual(len(row['observed_runs']), 1)
                self.assertEqual(row['observed_runs'][0]['conclusion'], 'failure')
                self.assertEqual(row['observed_runs'][0]['updated_at'], fallback['updated_at'])

    def test_identical_same_time_observation_is_not_a_failure(self):
        fallback = observed(1, outcome='failure')
        result, _ = self.collect([workflow(10)], [fallback], {10: {'workflow_runs': [fallback]}})
        self.assertEqual(result['workflows'][0]['history_lookup']['state'], 'workflow_page')
        self.assertEqual(result['workflows'][0]['observed_runs'][0]['conclusion'], 'failure')


class StartupEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.row = dict(workflow(10), repo='simplememo', sha='a'*40, cron=['0 0 * * *'],
                        trigger_types=['schedule'], history_lookup={'state': 'workflow_page'},
                        observed_runs=[dict(observed(42, outcome='failure'), run_attempt=2, head_branch='main')])
        self.job = dict(run_id=42, run_attempt=2, id=19, head_sha='a'*40, head_branch='main',
                        status='completed', conclusion='failure', runner_name='', runner_id=0, steps=[],
                        check_run_url=f'https://api.github.com/repos/{REPO}/check-runs/19')
        self.note = dict(annotation_level='failure', path='.github', message=DISCOVERY.STARTUP_MESSAGE+' private detail')

    def probe(self, rows, job=None, notes=None, total=1, failure=False, cap=16):
        def get(args, **kwargs):
            self.assertEqual(args[:2], ['gh','api'])
            self.assertEqual(len(args), 3)
            if failure:
                raise subprocess.TimeoutExpired(args, 5)
            if args[2] == f'repos/{REPO}/actions/runs/42/attempts/2/jobs?per_page=100':
                return json.dumps(dict(total_count=total, jobs=[job if job is not None else self.job]))
            self.assertEqual(args[2], f'repos/{REPO}/check-runs/19/annotations?per_page=100')
            return json.dumps([self.note] if notes is None else notes)
        with patch.object(DISCOVERY,'run',get), patch.object(DISCOVERY,'STARTUP_READ_LIMIT',cap):
            return DISCOVERY.github_startup_evidence(rows)

    def normalize(self, row):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp)/'github.json').write_text(json.dumps(dict(workflows=[row],observed_at='2026-09-14T08:00:00Z')))
            registry = DISCOVERY._inventory.build(Path(tmp))
            return next(j for j in registry['jobs'] if j['id']=='github:simplememo:10')

    def test_only_this_attempt_with_explicit_runner_refusal_is_grouped(self):
        self.assertEqual(self.probe([self.row]), {'limit':16, 'requests':2})
        job = self.normalize(self.row)
        self.assertEqual(job['execution_state'],'scheduled')
        self.assertEqual(job['health']['state'],'failure')
        self.assertEqual(job['health']['business_success'],'not_inferred')
        check = job['health']['startup_check']
        self.assertEqual(check['state'],'account_billing_or_spending_limit')
        self.assertEqual((check['job_id'],check['run_id'],check['run_attempt']), (19,42,2))
        self.assertEqual(len(check['annotation_sha256']),64)
        self.assertNotIn('private detail',json.dumps(self.row))
        self.row['observed_runs'][0]['run_attempt'] = 3
        self.assertNotIn('startup_check',self.normalize(self.row)['health'])
        self.row['observed_runs'][0]['run_attempt'] = 2
        newer = dict(observed(43), run_attempt=1, head_branch='main',
                     created_at='2026-09-14T01:00:00Z', updated_at='2026-09-14T01:01:00Z')
        self.row['observed_runs'].append(newer)
        job = self.normalize(self.row)
        self.assertEqual(job['health']['state'],'success')
        self.assertNotIn('startup_check',job['health'])
        self.assertEqual(job['last_failure']['id'],42)
        self.assertEqual(self.probe([self.row])['requests'],0)

    def test_disabled_crons_and_event_runs_are_not_reported_as_running_or_retried(self):
        for state in ['disabled_manually','disabled_inactivity']:
            row = dict(self.row,state=state)
            self.assertEqual(self.probe([row])['requests'],0)
            job = self.normalize(row)
            self.assertEqual(job['execution_state'],'disabled')
            self.assertEqual(job['health']['state'],'inactive')
            self.assertTrue(job['schedule'])
        for event in ['workflow_dispatch','push','pull_request']:
            row = dict(self.row,observed_runs=[dict(self.row['observed_runs'][0],event=event)])
            self.assertEqual(self.probe([row])['requests'],0)
        self.assertEqual(self.probe([dict(self.row,cron=[])])['requests'],0)

    def test_unknowns_partial_lists_job_failures_and_mismatches_cannot_establish_a_hold(self):
        cases = [dict(total=2), dict(total=0), dict(notes=[]), dict(notes=[self.note]*100),
                 dict(notes=[self.note,self.note]), dict(notes=[dict(self.note,annotation_level='notice')]),
                 dict(notes=[dict(self.note,path='test.log')]), dict(notes=[dict(self.note,message='limit exceeded')]),
                 dict(notes=[None]), dict(failure=True)]
        for change in [dict(steps=[{}]),dict(runner_name='runner'),dict(runner_id=1),dict(run_attempt=1),
                       dict(runner_id=False),dict(runner_id=0.0),dict(steps=None),
                       dict(head_branch='other'),dict(check_run_url='https://example.org'),
                       dict(id=0),dict(head_sha='f'*40),dict(run_id=41),dict(conclusion='cancelled')]:
            cases.append(dict(job=dict(self.job,**change)))
        for case in cases:
            with self.subTest(case=case):
                self.probe([self.row],**case)
                self.assertNotEqual(self.row['startup_check']['state'],'account_billing_or_spending_limit')
                self.assertNotIn('annotation_sha256',self.row['startup_check'])
                self.assertEqual(self.row['observed_runs'][0]['conclusion'],'failure')
        row2=dict(self.row,id=11)
        self.assertEqual(self.probe([self.row,row2],cap=3)['requests'],2)
        self.assertEqual(row2['startup_check']['state'],'request_cap_reached')
        self.assertEqual(self.normalize(dict(row2,id=10))['health']['state'],'failure')


class StoredReadinessTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime(2026, 12, 29, 1, 15, tzinfo=dt.timezone.utc)
        self.start = int(self.now.replace(minute=0).timestamp() * 1000)
        self.row = dict(job_name='freee_balance', cron_expression='0 1 * * *', last_run=self.start,
                        latest_finished=self.start+5000, last_no_error=self.start+5000,
                        latest_errors=0, latest_thrown=0, latest_reason='details readiness=stored')
        self.health = [dict(success=True, results=[self.row])]
        self.value = dict(ok=True, schema='freee_readiness_v2', observed_at='2026-12-29T01:00:00.000Z',
                          source_limit=100, complete_audit=False, four_way_reconciliation='not_performed',
                          start_issue_date='2026-10-01', start_upload_date='2026-10-01',
                          end_issue_date='2026-12-29', end_upload_date='2026-12-29',
                          expense_sample=dict(rows=2, receipt_deals_observed=1, receipt_deals_unknown=1,
                                              with_confirmed_receipts=None, provider_note='not copied'),
                          issued_invoice_sample=dict(rows=2, with_deal_link=0),
                          file_box_sample=dict(rows=1, confirmed=1, deleted=0, ignored=0, unknown_status=0))

    def test_only_one_stored_key_and_no_raw_provider_fields(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            runbook = home / '.config/cloudflare/simplememo/RUNBOOK.md'
            runbook.parent.mkdir(parents=True)
            runbook.write_text('- KV: `RELAY_KV` / `' + 'a'*32 + '`\n')
            errors = []
            with patch.object(Path, 'home', return_value=home), \
                    patch.object(DISCOVERY, 'wrangler_command', return_value=['pinned']), \
                    patch.object(DISCOVERY, 'run', return_value=json.dumps(self.value)) as get:
                DISCOVERY.save_cloudflare(home, self.health, self.now, errors)
                get.assert_called_once_with([str(home/'.local/bin/simplememo-cf'), 'observe', 'pinned',
                    'kv', 'key', 'get', 'freee:readiness:latest', '--namespace-id', 'a'*32, '--remote'],
                    cwd=home/'simplememo-api', timeout=40)
                runbook.write_text('')
                with self.assertRaises(ValueError):
                    DISCOVERY.stored_readiness(self.start)
                self.assertEqual(get.call_count, 1)
            self.assertEqual(errors, [])
            file = home / 'freee-readiness.json'
            self.assertEqual(file.stat().st_mode & 0o077, 0)
            self.assertNotIn('not copied', file.read_text())
            self.assertEqual(json.loads(file.read_text())['unknown_attachments'], 1)
            meta = home / 'cloudflare-cron-health-meta.json'
            self.assertEqual(json.loads(meta.read_text())['readiness_sha256'], hashlib.sha256(file.read_bytes()).hexdigest())
            old = file.read_bytes()
            with patch.object(DISCOVERY,'stored_readiness',side_effect=ValueError('not copied')):
                DISCOVERY.save_cloudflare(home,self.health,self.now,errors)
            self.assertEqual(file.read_bytes(), old)
            self.assertNotIn('readiness_sha256',json.loads(meta.read_text()))
            self.assertEqual(errors[0]['source'],'freee-readiness.json')
            self.assertNotIn('not copied',json.dumps(errors))

    def test_only_fresh_successful_daily_storage_triggers_the_read(self):
        for delta in [dict(latest_thrown=1), dict(latest_errors=False), dict(last_run=self.start-31*3600000),
                      dict(cron_expression='* * * * *'), dict(last_no_error=self.start),
                      dict(latest_reason='readiness=failed'), dict(job_name='other')]:
            self.assertIsNone(DISCOVERY.readiness_run([dict(success=True,results=[dict(self.row,**delta)])], self.now))
        self.assertIsNone(DISCOVERY.readiness_run([dict(success=True,results=[self.row,self.row])], self.now))

    def test_invalid_counts_mixed_timeframes_and_overclaims_are_rejected(self):
        for change in [dict(ok=False), dict(observed_at='2026-12-29T01:00:00.001Z'), dict(complete_audit=True),
                       dict(four_way_reconciliation='verified'), dict(source_limit=101),
                       dict(end_issue_date='2026-12-28'), dict(start_upload_date='2026-09-30'),
                       dict(expense_sample=dict(self.value['expense_sample'],with_confirmed_receipts=0)),
                       dict(file_box_sample=dict(self.value['file_box_sample'],confirmed=0)),
                       dict(issued_invoice_sample=dict(rows=1,with_deal_link=True))]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                DISCOVERY.readiness_projection(dict(self.value,**change), self.start)


if __name__ == '__main__':
    unittest.main()
