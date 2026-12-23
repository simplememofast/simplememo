#!/usr/bin/env python3
"""Bing の検索データを読む許可を取り直し、GitHub の Secret 3つを入れ替える。AI は要らない。5分ほど。

    python3 scripts/bing-reconsent.py

許可は約30日で切れる。切れると SEO Daily の「Bing search read-only」だけが落ちる（サイトの公開は止まらない）。
使うのは、gh で simplememofast にログインしてある Mac。値は画面にもファイルにも出さない。
くわしくは docs/bing-webmaster-collection.md の「Re-consent」。
"""
import contextlib
import errno
import getpass
import http.client
import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

REPO = 'simplememofast/simplememo'
CLIENT = 'SimpleMemo SEO Reports 2 (read only)'
# Bing は localhost と 127.0.0.1 を戻り先として受け付けない。「.localhost」で終わる名前は
# ブラウザが必ずその機械自身につなぐ（RFC 6761）ので、許可のコードは外へ出ない。
REDIRECT = 'http://simplememo.localhost:8765/bing/callback'
AUTHORIZE = 'https://www.bing.com/webmasters/oauth/authorize'
TOKEN = 'https://www.bing.com/webmasters/oauth/token'
READ = ('https://www.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats?siteUrl='
        + urllib.parse.quote('https://simplememofast.com/', safe=''))


class Stop(Exception):
    """ここで止める。文は画面に出るので、値を入れない。"""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None  # 鍵の入った要求を、別の相手へ送り直さない


def fetch(label, hint, url, data=None, headers=None):
    try:
        request = urllib.request.Request(url, data=data, headers=headers or {})
        with urllib.request.build_opener(NoRedirect).open(request, timeout=20) as r:
            return json.loads(r.read(8 * 1024 * 1024))
    except urllib.error.HTTPError as e:
        if e.code == 429 or e.code >= 500:
            hint = 'Bing の側の不調か混雑らしい。しばらく置いてやり直す'
        raise Stop(f'{label}: 断られた（HTTP {e.code}）。{hint}') from None  # 本文は値を含みうるので出さない
    except (OSError, ValueError, http.client.HTTPException) as e:
        raise Stop(f'{label}: つながらないか、返事が読めない（{type(e).__name__}）') from None


def ask_value(ask, label):
    value = ask(f'{label}を貼って Enter（画面には出ない）: ').strip()
    if not value or re.search(r'\s', value):
        raise Stop(f'{label}が空か、途中に空白がある')
    return value


@contextlib.contextmanager
def callback():
    """戻り先で、許可のコードを1回だけ受け取る。"""
    target = urllib.parse.urlsplit(REDIRECT)
    got, arrived, shown = {}, threading.Event(), threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # 既定の記録は、コードの入った URL を出す

        def do_GET(self):
            path, _, query = self.path.partition('?')
            params = dict(p.partition('=')[::2] for p in query.split('&'))
            hit = path == target.path and bool(params.get('code') or params.get('error'))
            body = '' if hit else '端末に戻ってください。このタブは閉じて構いません。' if path == '/done' else 'ここではありません。'
            self.send_response(303 if hit else 200 if path == '/done' else 404)
            if hit:
                self.send_header('Location', '/done')  # コードの入った URL を、アドレス欄に残さない
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body.encode())))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body.encode())
            if hit and not arrived.is_set():
                got['code'] = urllib.parse.unquote(params.get('code', ''))  # 「+」は空白にしない
                arrived.set()
            if path == '/done':
                shown.set()

    servers = []
    try:
        for family, host in ((socket.AF_INET, '127.0.0.1'), (socket.AF_INET6, '::1')):
            kind = type('Server', (http.server.ThreadingHTTPServer,), {'address_family': family, 'daemon_threads': True})
            try:
                server = kind((host, target.port), Handler)
            except OSError as e:
                if e.errno == errno.EADDRINUSE:
                    raise Stop(f'{target.port} 番が使われている。別の窓で動いたままのこの道具か、ほかのアプリを閉じてからやり直す') from None
                continue  # IPv6 の無い機械では、IPv4 だけで待つ
            servers.append(server)
            threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        if not servers:
            raise Stop('戻り先の受け取り口を開けない')

        def wait(seconds):
            if not arrived.wait(seconds):
                raise Stop('時間切れ。許可の画面から戻ってこなかった')
            if not got['code']:
                raise Stop('許可されなかった')
            return got['code']
        yield wait
    finally:
        if arrived.is_set():
            shown.wait(3)  # ブラウザが「端末に戻ってください」を読み終えてから閉じる
        for server in servers:
            server.shutdown()
            server.server_close()


def reconsent(gh, ask=getpass.getpass, browse=webbrowser.open, seconds=600):
    if subprocess.run([gh, 'secret', 'list', '--repo', REPO], capture_output=True).returncode:
        raise Stop('gh で Secret を扱えない。「gh auth login」で simplememofast にログインしてからやり直す')

    print(f'''1/3 Bing の画面から、2つの値を写す
    https://www.bing.com/webmasters/ を開く。左上に simplememofast.com が無ければ、右上の丸い印からシンプルメモのアカウントに切り替える
    右上の歯車 → API アクセス → OAuth クライアント
    → 「{CLIENT}」を開き、「コピー」を押す
    「再生成」とゴミ箱は押さない''')
    client_id = ask_value(ask, 'クライアント ID')
    # ID は32文字、シークレットは86文字だった。逆に貼ると、シークレットがブラウザの履歴に残ってしまう
    if not re.fullmatch(r'[0-9A-Za-z_-]{1,40}', client_id):
        raise Stop('クライアント ID にしては長すぎるか、使えない文字がある。シークレットを貼っていないか見る')
    secret = ask_value(ask, 'クライアント シークレット')
    if client_id == secret:
        raise Stop('同じ値が2回貼られた')

    with callback() as wait:
        if not browse(AUTHORIZE + '?' + urllib.parse.urlencode({
                'response_type': 'code', 'client_id': client_id, 'redirect_uri': REDIRECT, 'scope': 'webmaster.read'})):
            raise Stop('ブラウザを開けない')
        print('''2/3 ブラウザに許可の画面を開いた。書いてある操作が「データを表示」だけなら「許可」を押す（10分以内）
    エラーや違う画面なら、control+C で止めてやり直す（ID の写し間違いか、名前に「2」の無い古い接続）''')
        code = wait(seconds)
        token = fetch('許可の引き換え', '値の写し間違いが多い', TOKEN, urllib.parse.urlencode({
            'grant_type': 'authorization_code', 'code': code, 'client_id': client_id,
            'client_secret': secret, 'redirect_uri': REDIRECT}).encode())
        access, refresh = (token.get(k) if isinstance(token, dict) else None for k in ('access_token', 'refresh_token'))
        if not access or not refresh:
            raise Stop('許可の引き換え: 返事に鍵が入っていない')
        if 'manage' in str(token.get('scope')).lower():
            raise Stop('読み取りより広い許可が付いている')
        other = 'シンプルメモでないアカウントで許可した可能性がある'
        data = fetch('読み取りの試し', other, READ, headers={'Authorization': 'Bearer ' + access})
        rows = data.get('d') if isinstance(data, dict) else None
        if not isinstance(rows, list) or not rows:
            raise Stop(f'読み取りの試し: 0行。{other}')
        print(f'3/3 {len(rows)}行を読めた。GitHub の Secret を入れ替える')
        for name, value in (('BING_WEBMASTER_CLIENT_ID', client_id), ('BING_WEBMASTER_CLIENT_SECRET', secret),
                            ('BING_WEBMASTER_REFRESH_TOKEN', refresh)):
            # 値は標準入力で渡す。引数に置くと、ほかのアプリから見える
            if subprocess.run([gh, 'secret', 'set', name, '--repo', REPO], input=value.encode(), capture_output=True).returncode:
                raise Stop(f'{name} を入れられなかった。3つがそろっていない')
            print('    入れた:', name)
    print('終わり。次の SEO Daily（毎日 06:00 ごろ）で「Bing search read-only」が成功すれば合格')


def main():
    try:
        reconsent(shutil.which('gh') or os.path.expanduser('~/.local/bin/gh'))
    except Stop as e:
        sys.exit(f'止めた: {e}\n同じ命令で、はじめからやり直せる')
    except FileNotFoundError:
        sys.exit('止めた: gh（GitHub の道具）が見つからない')
    except (KeyboardInterrupt, EOFError):
        sys.exit('\n止めた: 途中でやめた\n同じ命令で、はじめからやり直せる')


if __name__ == '__main__':
    main()
