"""Bing の許可を取り直す道具の契約。Bing・gh・ブラウザは手元の偽物で、外へは通信しない。"""
import contextlib
import faulthandler
import http.server
import importlib.util
import io
import json
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import urllib.parse
import urllib.request

spec = importlib.util.spec_from_file_location('tool', Path(__file__).with_name('bing-reconsent.py'))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

ID, SECRET, CODE, ACCESS, REFRESH = VALUES = ('client-id_1' + 'a' * 21, 'client-secret-' + '2' * 72, 'co+de/3%=', 'access-4', 'refresh-5')
NAMES = ['BING_WEBMASTER_CLIENT_ID', 'BING_WEBMASTER_CLIENT_SECRET', 'BING_WEBMASTER_REFRESH_TOKEN']
TOKEN = {'access_token': ACCESS, 'refresh_token': REFRESH, 'expires_in': 3600, 'scope': 'Read'}
BACK = '/bing/callback?code=' + urllib.parse.quote(CODE, safe='+')  # 「+」がそのまま届いても変えない


def serve(handler):
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    return server


class ReconsentTests(unittest.TestCase):
    def run_tool(self, back=(BACK,), token=(200, TOKEN), read=(200, {'d': [{}, {}]}), typed=(ID, SECRET), gh_fails='never', seconds=10):
        """道具を1回動かし、(止めた理由, 画面の文字, gh への命令, 相手に届いた要求, ブラウザの最後の画面) を返す。"""
        seen, pages, browsers, typed = [], [], [], iter(typed)

        class Bing(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def answer(self):
                body = self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode()
                seen.append((self.path, dict(urllib.parse.parse_qsl(body)), self.headers.get('Authorization')))
                status, reply = token if self.path == '/token' else read
                self.send_response(status)
                if status == 302:
                    self.send_header('Location', '/elsewhere')
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())
            do_GET = do_POST = answer

        bing = serve(Bing)  # 口を選ぶより先に開ける（後だと、まれに同じ番号になる）
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            port = s.getsockname()[1]

        def browse(url):
            self.consent = urllib.parse.urlsplit(url)

            def visit():
                for path in back:
                    try:
                        with urllib.request.urlopen(f'http://127.0.0.1:{port}{path}', timeout=5) as r:
                            pages.append((r.status, r.url))
                    except urllib.error.HTTPError as e:
                        pages.append((e.code, e.url))
            browsers.append(threading.Thread(target=visit))
            browsers[0].start()
            return True

        out, stopped = io.StringIO(), None
        with tempfile.TemporaryDirectory() as d:
            gh, log = Path(d, 'gh'), Path(d, 'log')
            gh.write_text(f'#!/bin/sh\necho "$*" >> {log}\nif [ "$2" = set ]; then cat >> {log}; echo >> {log}; fi\n'
                          f'case "$*" in *{gh_fails}*) echo {SECRET}; exit 1;; esac\n')
            gh.chmod(0o700)
            base = f'http://127.0.0.1:{bing.server_port}'
            with patch.object(tool, 'REDIRECT', f'http://simplememo.localhost:{port}/bing/callback'), \
                    patch.object(tool, 'TOKEN', base + '/token'), patch.object(tool, 'READ', base + '/read'), \
                    patch.object(tool.subprocess, 'run', wraps=tool.subprocess.run) as run, \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                try:
                    tool.reconsent(str(gh), ask=lambda _: next(typed), browse=browse, seconds=seconds)
                except tool.Stop as e:
                    stopped = str(e)
            for browser in browsers:
                browser.join()
            calls = log.read_text().splitlines()
        self.assertTrue(all(c.kwargs.get('capture_output') for c in run.call_args_list))  # gh の返事も画面に出さない
        bing.shutdown()
        bing.server_close()
        for value in (*VALUES, BACK.partition('=')[2]):
            self.assertNotIn(value, out.getvalue() + (stopped or ''))
        if back and browsers:
            self.assertEqual((pages[-1][0], urllib.parse.urlsplit(pages[-1][1])[2:4]), (200, ('/done', '')))
        return stopped, out.getvalue(), calls, seen, pages

    def test_consent_becomes_three_secrets_without_showing_a_value(self):
        stopped, out, calls, seen, pages = self.run_tool(back=('/favicon.ico', '/other?code=x', '/bing/callback?x=1', BACK))
        self.assertIsNone(stopped)
        self.assertEqual(calls, ['secret list --repo simplememofast/simplememo'] + [
            line for name, value in zip(NAMES, (ID, SECRET, REFRESH))
            for line in (f'secret set {name} --repo simplememofast/simplememo', value)])
        redirect = seen[0][1].pop('redirect_uri')
        self.assertRegex(redirect, r'^http://simplememo\.localhost:\d+/bing/callback$')
        self.assertEqual(seen, [('/token', {'grant_type': 'authorization_code', 'code': CODE, 'client_id': ID, 'client_secret': SECRET}, None),
                                ('/read', {}, 'Bearer ' + ACCESS)])
        self.assertEqual(dict(urllib.parse.parse_qsl(self.consent.query)),
                         {'response_type': 'code', 'client_id': ID, 'redirect_uri': redirect, 'scope': 'webmaster.read'})
        # 関係のない要求では終わらず、コードの入った URL はアドレス欄に残らない
        self.assertEqual([status for status, _ in pages], [404, 404, 404, 200])
        self.assertIn('2行を読めた', out)

    def test_no_secret_changes_unless_every_step_is_right(self):
        echo = {'error': SECRET, 'error_description': CODE}
        for why, options in {
            '断られた（HTTP 400）。値の写し間違い': {'token': (400, echo)},
            '断られた（HTTP 302）': {'token': (302, echo)},
            '断られた（HTTP 503）。Bing の側の不調': {'token': (503, echo)},  # 貼った値を疑わせない
            '断られた（HTTP 429）。Bing の側の不調': {'read': (429, echo)},
            '返事に鍵が入っていない': {'token': (200, {'access_token': ACCESS, 'scope': 'Read'})},
            '読み取りより広い許可': {'token': (200, {**TOKEN, 'scope': 'Manage'})},
            '断られた（HTTP 403）。シンプルメモでないアカウント': {'read': (403, echo)},
            '0行。シンプルメモでないアカウント': {'read': (200, {'d': []})},
            '許可されなかった': {'back': ('/bing/callback?error=access_denied',)},
            '時間切れ': {'back': (), 'seconds': 0.1},
            '同じ値が2回': {'typed': (ID, ID)},
            'クライアント IDが空': {'typed': (' ', SECRET)},
            'シークレットを貼っていないか': {'typed': (SECRET, ID)},  # 逆に貼ったら、ブラウザを開く前に止める
            'シークレットが空か、途中に空白': {'typed': (ID, SECRET + ' x')},
        }.items():
            with self.subTest(why):
                stopped, _, calls, seen, _ = self.run_tool(**options)
                self.assertIn(why, stopped)
                self.assertEqual(calls, ['secret list --repo simplememofast/simplememo'])
                self.assertNotIn('/elsewhere', [path for path, *_ in seen])

    def test_typed_values_are_hidden_and_a_cut_reply_is_explained(self):
        self.assertIs(tool.reconsent.__defaults__[0], tool.getpass.getpass)
        with patch.object(tool.urllib.request.OpenerDirector, 'open', side_effect=tool.http.client.IncompleteRead(b'')), \
                self.assertRaisesRegex(tool.Stop, '返事が読めない'):
            tool.fetch('x', '', tool.READ)

    def test_gh_problems_are_reported(self):
        stopped, _, calls, seen, _ = self.run_tool(gh_fails='list', typed=())
        self.assertIn('gh auth login', stopped)  # 値を聞く前に止まる
        self.assertEqual((len(calls), seen), (1, []))
        stopped, _, calls, _, _ = self.run_tool(gh_fails=NAMES[1])
        self.assertIn(NAMES[1] + ' を入れられなかった', stopped)
        self.assertNotIn(REFRESH, calls)

    def test_a_busy_port_is_reported_before_the_browser_opens(self):
        for family, host in ((socket.AF_INET, '127.0.0.1'), (socket.AF_INET6, '::1')):
            with self.subTest(host), socket.socket(family) as busy:
                try:
                    busy.bind((host, 0))
                except OSError:
                    continue  # IPv6 の無い機械
                busy.listen()
                with patch.object(tool, 'REDIRECT', f'http://simplememo.localhost:{busy.getsockname()[1]}/bing/callback'), \
                        self.assertRaisesRegex(tool.Stop, '番が使われている'), tool.callback():
                    self.fail('開けないはずの口が開いた')


if __name__ == '__main__':
    faulthandler.dump_traceback_later(60, exit=True)  # 固まったら、CI を待たせずに落とす
    unittest.main()
