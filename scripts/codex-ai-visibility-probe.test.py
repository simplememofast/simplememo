import copy
import datetime as dt
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('probe', Path(__file__).with_name('codex-ai-visibility-probe.py'))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class CodexProbeTests(unittest.TestCase):
    def test_owner_stop_blocks_every_collection_entry_except_an_owner_request(self):
        with patch.object(probe, 'COLLECTION_STOPPED_ON', '2026-12-23'), patch.object(probe, 'collect') as collect, \
                patch.object(probe, 'scheduled_collect') as scheduled, patch('builtins.print') as output:
            for argv in [['--scheduled'], [], ['--scheduled', '--owner-requested']]:
                output.reset_mock()
                probe.main(argv)
                result = json.loads(output.call_args.args[0])
                self.assertEqual((result['status'], result['model_calls']), ('stopped_by_owner', 0))
            collect.assert_not_called()
            scheduled.assert_not_called()
            probe.main(['--owner-requested'])
            collect.assert_called_once_with()
            scheduled.assert_not_called()

    def test_clearing_the_stop_restores_both_collection_entries(self):
        with patch.object(probe, 'COLLECTION_STOPPED_ON', None), patch.object(probe, 'collect') as collect, \
                patch.object(probe, 'scheduled_collect', return_value={'status': 'not_due'}) as scheduled, \
                patch('builtins.print'):
            probe.main(['--scheduled'])
            scheduled.assert_called_once_with()
            collect.assert_not_called()
            probe.main([])
            collect.assert_called_once_with()

    def test_stopped_entry_touches_no_login_reservation_or_report(self):
        # 本物の入口を、codex が無い空の環境で動かす。止まっていれば何も探さず、何も作らない。
        if not probe.COLLECTION_STOPPED_ON:
            self.skipTest('collection is running')
        before = probe.REPORT.read_bytes()
        with tempfile.TemporaryDirectory() as home:
            for flags in [['--scheduled'], []]:
                done = subprocess.run([sys.executable, '-B', probe.__file__, *flags], capture_output=True, text=True,
                                      timeout=30, env={'HOME': home, 'PATH': home})
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(json.loads(done.stdout)['status'], 'stopped_by_owner')
            self.assertEqual(list(Path(home).iterdir()), [])
        self.assertEqual(probe.REPORT.read_bytes(), before)

    def test_collection_and_its_daily_freshness_check_stop_and_restart_together(self):
        workflow = (probe.ROOT / '.github/workflows/ai-visibility-probe.yml').read_text()
        lines = [line.split('#')[0].rstrip() for line in workflow.splitlines()]
        self.assertIn('  workflow_dispatch:', lines)
        self.assertEqual('  schedule:' in lines, not probe.COLLECTION_STOPPED_ON,
                         'Restarting the collection needs its daily check, and stopping it removes both')

    def test_scheduled_slot_is_not_early_and_catches_up_after_wednesday(self):
        tz = dt.timezone(dt.timedelta(hours=9))
        with patch.object(probe, 'collect') as collect:
            for value in ['2026-09-14T06:00:00', '2026-09-16T06:46:59']:
                self.assertEqual(probe.scheduled_collect(dt.datetime.fromisoformat(value).replace(tzinfo=tz))['status'], 'not_due')
            collect.assert_not_called()
        local, slot = probe.scheduled_slot(dt.datetime(2026, 9, 17, 6, tzinfo=tz))
        self.assertGreater(local, slot)
        self.assertEqual(slot.isoformat(), '2026-09-16T06:47:00+09:00')

    def test_proxy_denial_leaves_slot_open_until_first_actual_attempt(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / 'private'
            report = Path(directory) / 'missing.json'
            at = dt.datetime(2026, 9, 17, 6, tzinfo=dt.timezone(dt.timedelta(hours=9)))
            denied = subprocess.CompletedProcess([], 56, '403')
            connected = subprocess.CompletedProcess([], 0, '200')
            with patch.object(probe, 'STATE', state), patch.object(probe, 'REPORT', report), \
                    patch.dict(probe.os.environ, {'HTTPS_PROXY': 'http://proxy.invalid'}, clear=True), \
                    patch.object(probe, 'preflight'), \
                    patch.object(probe.subprocess, 'run', side_effect=[denied, connected]) as curl, \
                    patch.object(probe, 'collect', side_effect=ValueError('collection failed')) as collect:
                with self.assertRaisesRegex(ValueError, 'CONNECT.*403'):
                    probe.scheduled_collect(at)
                self.assertFalse(report.exists())
                self.assertEqual(list(state.glob('scheduled-*.json')), [])
                collect.assert_not_called()
                args = curl.call_args.args[0]
                self.assertEqual(args[:2], ['curl', '--disable'])
                self.assertIn('--head', args)
                self.assertEqual(args[-2:], ['%{http_connect}', 'https://chatgpt.com/'])
                with self.assertRaisesRegex(ValueError, 'collection failed'):
                    probe.scheduled_collect(at)
                self.assertEqual(probe.scheduled_collect(at)['status'], 'weekly_attempt_reserved')
                self.assertEqual(curl.call_count, 2)
                collect.assert_called_once_with()

    def test_proxy_check_respects_local_gates_and_skips_direct_connections(self):
        with patch.dict(probe.os.environ, {}, clear=True), \
                patch.object(probe, 'preflight', side_effect=ValueError('stop')) as gate, \
                patch.object(probe.subprocess, 'run') as curl:
            probe.check_scheduled_proxy()
            gate.assert_not_called()
            probe.os.environ['https_proxy'] = 'http://proxy.invalid'
            with self.assertRaisesRegex(ValueError, 'stop'):
                probe.check_scheduled_proxy()
            curl.assert_not_called()

    def test_inconclusive_proxy_check_preserves_cli_path(self):
        with patch.dict(probe.os.environ, {'ALL_PROXY': 'http://proxy.invalid'}, clear=True), \
                patch.object(probe, 'preflight'), \
                patch.object(probe.subprocess, 'run', side_effect=[
                    FileNotFoundError(), subprocess.TimeoutExpired('curl', 10),
                    subprocess.CompletedProcess([], 0, '000')]):
            for _ in range(3):
                probe.check_scheduled_proxy()

    @patch.dict(probe.os.environ, {}, clear=True)
    def test_failed_scheduled_attempt_cannot_restart_paid_questions(self):
        with tempfile.TemporaryDirectory() as directory:
            state=Path(directory) / 'private'; report=Path(directory) / 'missing.json'
            at=dt.datetime(2026,9,17,6,tzinfo=dt.timezone(dt.timedelta(hours=9)))
            with patch.object(probe,'STATE',state), patch.object(probe,'REPORT',report), \
                    patch.object(probe,'collect',side_effect=ValueError('fixture failure')) as collect:
                with self.assertRaises(ValueError): probe.scheduled_collect(at)
                result=probe.scheduled_collect(at)
                self.assertEqual(result['status'],'weekly_attempt_reserved')
                self.assertEqual(result['attempt_state'],'failed_or_output_unverified')
                self.assertEqual(collect.call_count,1)
                self.assertEqual((state/'scheduled-2026-W38.json').stat().st_mode & 0o077,0)

    def test_current_week_output_needs_no_new_question_or_reservation(self):
        with tempfile.TemporaryDirectory() as directory:
            state=Path(directory)/'private'; file=Path(directory)/'report.json'
            file.write_text(json.dumps(self.report()))
            at=dt.datetime(2026,9,17,6,tzinfo=dt.timezone(dt.timedelta(hours=9)))
            with patch.object(probe,'STATE',state),patch.object(probe,'REPORT',file), \
                    patch.object(probe,'current_week',return_value=True),patch.object(probe,'collect') as collect:
                self.assertEqual(probe.scheduled_collect(at)['status'],'current_week_output_present')
                collect.assert_not_called()
                self.assertEqual(list(state.glob('scheduled-*.json')),[])

    @patch.dict(probe.os.environ, {}, clear=True)
    def test_stale_previous_week_does_not_prevent_one_recovery_attempt(self):
        with tempfile.TemporaryDirectory() as directory:
            state=Path(directory)/'private';file=Path(directory)/'report.json'
            report=self.report();old=(dt.datetime.now(dt.timezone.utc)-dt.timedelta(days=20)).isoformat()
            report.update(started_at=old,observed_at=old);file.write_text(json.dumps(report))
            at=dt.datetime(2026,9,17,6,tzinfo=dt.timezone(dt.timedelta(hours=9)))
            with patch.object(probe,'STATE',state),patch.object(probe,'REPORT',file), \
                    patch.object(probe,'collect',side_effect=ValueError('attempt reached')) as collect:
                with self.assertRaisesRegex(ValueError,'attempt reached'):probe.scheduled_collect(at)
                self.assertEqual(collect.call_count,1)

    def test_reserved_attempt_does_not_hide_completed_cache_in_new_worktree(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'data').mkdir();file=root/'data/ai-visibility-probe.json'
            state=root/'private';folder=state/'runs'/'completed';folder.mkdir(parents=True);state.chmod(0o700)
            report=self.report();(folder/'report.json').write_text(json.dumps(report))
            file.write_text(json.dumps({'series':'claude-sonnet-web-v1'}))
            (state/'scheduled-2026-W38.json').write_text(json.dumps({'status':'reserved'}))
            at=dt.datetime(2026,9,17,6,tzinfo=dt.timezone(dt.timedelta(hours=9)))
            with patch.object(probe,'ROOT',root),patch.object(probe,'STATE',state),patch.object(probe,'REPORT',file), \
                    patch.object(probe,'preflight'),patch.object(probe,'collect') as collect:
                result=probe.scheduled_collect(at)
                self.assertEqual(result['status'],'restored_current_week_output');self.assertEqual(result['model_calls'],0)
                self.assertEqual(json.loads(file.read_text()),report);collect.assert_not_called()

    def events(self, ident=1):
        return [
            {'type': 'thread.started', 'thread_id': f'00000000-0000-4000-8000-{ident:012d}'},
            {'type': 'turn.started'},
            {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'Searching first.'}},
            {'type': 'item.started', 'item': {'id': 's1', 'type': 'web_search', 'action': {'type': 'other'}}},
            {'type': 'item.completed', 'item': {'id': 's1', 'type': 'web_search', 'action': {'type': 'search', 'query': 'note app'}}},
            {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'Use Apple Notes.\nSources:\nhttps://simplememofast.com/'}},
            {'type': 'turn.completed', 'usage': {'input_tokens': 50, 'output_tokens': 20}},
        ]

    def summary(self, events=None, code=0):
        return probe.summarize('\n'.join(json.dumps(e) for e in (events or self.events())), code)

    def report(self):
        rows = [{'question_id': f'Q{i}', 'question': q, **self.summary(self.events(i))}
                for i, q in enumerate(probe.legacy.QUESTIONS, 1)]
        return probe.build_report(rows, '00000000-0000-4000-8000-000000000099', probe.now(), 'codex-cli fixture')

    def test_completed_search_and_final_answer_are_required(self):
        result = self.summary()
        self.assertEqual(result['status'], 'ok')
        self.assertTrue(result['answer'].startswith('Use Apple'))
        self.assertEqual(result['verified_search_calls'], 1)
        self.assertFalse(result['mention'])
        self.assertTrue(result['own_site_citation'])
        self.assertIsNone(result['cost_usd'])

    def test_url_or_search_start_alone_does_not_prove_search(self):
        for drop in [3, 4]:
            events = self.events(); events.pop(drop)
            result = self.summary(events)
            self.assertEqual(result['status'], 'unverified')
            self.assertIsNone(result['mention'])

    def test_open_page_is_not_search(self):
        events = self.events(); events[4]['item']['action']['type'] = 'open_page'
        self.assertEqual(self.summary(events)['status'], 'unverified')

    def test_failed_search_item_is_not_verified(self):
        for fields in [{'status': 'failed'}, {'is_error': True}, {'error': 'unavailable'}]:
            events = self.events(); events[4]['item'].update(fields)
            self.assertEqual(self.summary(events)['status'], 'unverified')

    def test_process_turn_or_stream_failure_is_not_success(self):
        self.assertEqual(self.summary(code=1)['status'], 'unverified')
        for event in [{'type': 'turn.failed'}, {'type': 'error'}]:
            self.assertEqual(self.summary(self.events() + [event])['status'], 'unverified')
        self.assertEqual(self.summary(self.events()[:-1])['status'], 'unverified')
        self.assertEqual(self.summary(self.events() + [{'type': 'turn.completed'}])['status'], 'unverified')

    def test_context_contamination_is_rejected(self):
        for kind in ['command_execution', 'mcp_tool_call', 'file_change']:
            result = self.summary(self.events() + [{'type': 'item.completed', 'item': {'type': kind}}])
            self.assertEqual(result['error'], 'unexpected_tools')

    def test_duplicate_search_completion_is_counted_once(self):
        events = self.events(); events.insert(5, copy.deepcopy(events[4]))
        self.assertEqual(self.summary(events)['verified_search_calls'], 1)

    def test_report_shape_and_independence(self):
        report = self.report(); probe.validate_report(report, healthy=True)
        for change in [
            lambda d: d.update(series='claude-sonnet-web-v1'),
            lambda d: d.update(total_cost_usd=0),
            lambda d: d['protocol'].update(repository_context=True),
            lambda d: d['observations'][1].update(thread_id=d['observations'][0]['thread_id']),
            lambda d: d['observations'][0].update(verified_search_calls=0),
            lambda d: d['observations'][0].update(turn_completed=False),
            lambda d: d['observations'][0].update(question='brand seeded question'),
            lambda d: d['observations'].pop(),
        ]:
            broken = copy.deepcopy(report); change(broken)
            with self.assertRaises(ValueError): probe.validate_report(broken)

    def test_partial_and_stale_are_unhealthy_without_reclassifying_history(self):
        report = self.report()
        report['observations'][0]['status'] = 'unverified'
        report['status'] = 'partial'
        report = probe.legacy.recalculate_report(report)
        probe.validate_report(report)
        with self.assertRaises(ValueError): probe.validate_report(report, healthy=True)
        report = self.report(); stamp = dt.datetime.fromisoformat(report['observed_at'])
        for at in [stamp - dt.timedelta(seconds=1), stamp + dt.timedelta(days=8, seconds=1)]:
            with self.assertRaises(ValueError): probe.validate_report(report, healthy=True, at=at)

    def test_health_warns_during_last_two_days_including_expiry_without_collecting(self):
        report = self.report()
        stamp = dt.datetime.fromisoformat(report['observed_at'])
        expiry = stamp + dt.timedelta(days=8)
        with patch.object(probe, 'collect') as collect, patch('builtins.print') as output:
            probe.check_health(report, at=stamp + dt.timedelta(days=6, microseconds=-1))
            output.assert_not_called()
            for age in [6, 7, 8]:
                output.reset_mock()
                probe.check_health(report, at=stamp + dt.timedelta(days=age))
                output.assert_called_once()
                message = output.call_args.args[0]
                self.assertTrue(message.startswith('::warning '))
                self.assertIn(expiry.isoformat(), message)
            collect.assert_not_called()

    def test_health_reports_invalid_dates_as_errors_and_preserves_history(self):
        report = self.report()
        stamp = dt.datetime.fromisoformat(report['observed_at'])
        for delta, reason in [(dt.timedelta(microseconds=-1), 'future'),
                              (dt.timedelta(days=8, microseconds=1), 'over 8 days')]:
            with patch('builtins.print') as output, self.assertRaisesRegex(ValueError, reason):
                probe.check_health(report, at=stamp + delta)
            output.assert_called_once()
            self.assertTrue(output.call_args.args[0].startswith('::error '))
        probe.validate_report(report)

    def test_health_names_the_actual_reason_whether_or_not_collection_is_stopped(self):
        old = self.report(); stamp = dt.datetime.fromisoformat(old['observed_at'])
        partial = self.report()
        partial['observations'][0]['status'] = 'unverified'; partial['status'] = 'partial'
        partial = probe.legacy.recalculate_report(partial)
        for stopped, context in [('2026-12-23', 'stopped by owner decision on 2026-12-23'), (None, 'Check the weekly collector')]:
            for report, at, reason in [(old, stamp + dt.timedelta(days=9), 'over 8 days old'),
                                       (partial, dt.datetime.fromisoformat(partial['observed_at']), 'incomplete')]:
                with patch.object(probe, 'COLLECTION_STOPPED_ON', stopped), patch('builtins.print') as output, \
                        self.assertRaisesRegex(ValueError, reason):
                    probe.check_health(report, at=at)
                message = output.call_args.args[0]
                self.assertIn(reason, message)
                self.assertIn(context, message)

    def test_branded_question_is_excluded(self):
        report = self.report(); report['observations'][-1]['answer'] = 'Simple Memo'
        report = probe.legacy.recalculate_report(report)
        self.assertTrue(report['observations'][-1]['mention'])
        self.assertEqual(report['unaided_mention_rate'], 0)
        self.assertEqual(report['unaided_valid_questions'], 4)

    def test_neutral_command_and_api_key_boundary(self):
        args = probe.command()
        for flag in ['--ignore-user-config', '--ephemeral', 'read-only', 'project_doc_max_bytes=0']:
            self.assertIn(flag, args)
        for feature in probe.DISABLED: self.assertIn(feature, args)
        with patch.dict(probe.os.environ, {'CODEX_API_KEY': 'test-only'}):
            with self.assertRaisesRegex(ValueError, 'API-key'): probe.preflight()

    def test_saved_api_key_or_missing_login_cannot_collect(self):
        for auth in [subprocess.CompletedProcess([], 0, '', 'Logged in using an API key'),
                     subprocess.CompletedProcess([], 1, '', 'Not logged in')]:
            with patch.dict(probe.os.environ, {}, clear=True), patch.object(probe.subprocess, 'run', return_value=auth) as run:
                with self.assertRaisesRegex(ValueError, 'ChatGPT login'): probe.preflight()
                self.assertEqual(run.call_count, 1)

    def test_global_budget_failure_stops_before_task_checks(self):
        auth = subprocess.CompletedProcess([], 0, '', 'Logged in using ChatGPT')
        stop = json.dumps({'stopped': False, 'agents': {'owner-session': {'stopped': False}}})
        with patch.dict(probe.os.environ, {}, clear=True), patch.object(Path, 'read_text', return_value=stop), \
                patch.object(probe.subprocess, 'run', side_effect=[auth, subprocess.CalledProcessError(1, ['node'])]) as run:
            with self.assertRaises(subprocess.CalledProcessError): probe.preflight()
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args.args[0][2:], ['--check'])

    def test_new_worktree_reuses_completed_private_run_without_model_calls(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); (root / 'data').mkdir()
            state = root / 'private'; folder = state / 'runs' / 'completed'; folder.mkdir(parents=True)
            report = self.report(); (folder / 'report.json').write_text(json.dumps(report))
            canonical = root / 'data/ai-visibility-probe.json'
            canonical.write_text(json.dumps({'series': 'claude-sonnet-web-v1'}))
            with patch.object(probe, 'ROOT', root), patch.object(probe, 'STATE', state), \
                    patch.object(probe, 'REPORT', canonical), patch.object(probe, 'preflight'), \
                    patch.object(probe, 'collect_one') as collect_one, patch.object(probe.subprocess, 'check_output') as version:
                probe.collect()
                self.assertEqual(json.loads(canonical.read_text()), report)
                self.assertEqual(len(list((root / 'data/ai-visibility-history').glob('*.json'))), 1)
                collect_one.assert_not_called(); version.assert_not_called()


if __name__ == '__main__':
    unittest.main()
