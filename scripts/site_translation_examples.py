"""Keep demonstrated spoken commands literal and explain their source language."""
from html import escape
from site_translation_units import Parser, all_nodes, SPOKEN_PAGES

NOTICES = {
    'ja': '以下の音声フレーズは、日本語設定の例です。Siriの言語と、端末に登録されたショートカットを確認してください。',
    'en': 'The app’s Siri phrases exist only in Japanese and English. The examples below are in Japanese; in English, say “Send a memo with Simple Memo”. If Siri is set to another language, it may not recognize them.',
    'zh-Hans': '本应用的 Siri 语音指令只有日语和英语。下方是日语示例；用英语时请说“Send a memo with Simple Memo”。如果 Siri 设为其他语言，可能无法识别。',
    'zh-Hant': '本 App 的 Siri 語音指令只有日文和英文。下方是日文範例；用英文時請說「Send a memo with Simple Memo」。如果 Siri 設為其他語言，可能無法辨識。',
    'ko': '이 앱의 Siri 명령은 일본어와 영어로만 등록되어 있습니다. 아래는 일본어 예시이며, 영어로는 “Send a memo with Simple Memo”라고 말하면 됩니다. Siri가 다른 언어로 설정되어 있으면 인식하지 못할 수 있습니다.',
    'es': 'Las frases de Siri de la app solo existen en japonés y en inglés. Los ejemplos de abajo están en japonés; en inglés, di «Send a memo with Simple Memo». Si Siri está en otro idioma, puede que no las reconozca.',
    'pt-BR': 'As frases da Siri deste app só existem em japonês e em inglês. Os exemplos abaixo estão em japonês; em inglês, diga “Send a memo with Simple Memo”. Se a Siri estiver em outro idioma, talvez não as reconheça.',
    'id': 'Frasa Siri untuk aplikasi ini hanya ada dalam bahasa Jepang dan Inggris. Contoh di bawah ini berbahasa Jepang; dalam bahasa Inggris, ucapkan “Send a memo with Simple Memo”. Jika Siri diatur ke bahasa lain, frasa ini mungkin tidak dikenali.',
    'ar': 'عبارات Siri في هذا التطبيق متوفرة باليابانية والإنجليزية فقط. الأمثلة أدناه باليابانية، وبالإنجليزية قل “Send a memo with Simple Memo”. إذا كانت لغة Siri مختلفة فقد لا يتعرّف عليها.',
    'tr': 'Uygulamanın Siri komutları yalnızca Japonca ve İngilizce olarak vardır. Aşağıdaki örnekler Japoncadır; İngilizce olarak “Send a memo with Simple Memo” deyin. Siri başka bir dildeyse bu komutları tanımayabilir.',
}


def add_notice(source, source_file, locale):
    if source_file not in SPOKEN_PAGES or locale == 'ja':
        return source
    if source_file == 'obsidian/index.html':
        heading = next(node for node in all_nodes(Parser(source).root)
                       if node.tag == 'h2' and 'シンプルメモで残す' in source[node.inner:node.end])
        note = '\n<p class="lpr-section-sub" data-translation-example-note="">' + escape(NOTICES[locale]) + '</p>\n'
        return source[:heading.start] + note + source[heading.start:]
    heading = next(node for node in all_nodes(Parser(source).root) if node.tag == 'h1')
    note = '\n<p class="guide-note" data-translation-example-note="">' + escape(NOTICES[locale]) + '</p>\n'
    return source[:heading.stop] + note + source[heading.stop:]
