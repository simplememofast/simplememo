"""Validate and restore protected translation markup; reject incomplete output."""
import re, json, collections, html, sys
from functools import lru_cache
from pathlib import Path

MARK=re.compile(r'ZXQ\d+|</?sm\d+>')
@lru_cache(maxsize=4096)
def normalize(s):
 s=re.sub(r'&lt;(/?sm\d+)&gt;',lambda m:'<'+m[1].lower()+'>',s,flags=re.I)
 s=re.sub(r'<\s*(/?)\s*sm\s*(\d+)\s*>',lambda m:'<'+m[1]+'sm'+str(int(m[2]))+'>',s,flags=re.I)
 s=re.sub(r'ZXQ\s*(\d+)',lambda m:'ZXQ'+str(int(m[1])).zfill(4),s,flags=re.I)
 return s

# Only text and its verdict are shared. The same marker may stand for
# different links or numbers on another page, so render always restores it.
@lru_cache(maxsize=4096)
def validate(source,target,locale='en'):
 target=normalize(target)
 if not target.strip():return 'empty'
 if re.search(r'<[/!A-Za-z]',MARK.sub('',html.unescape(target))):return 'unknown_markup'
 marks=MARK.findall(target)
 if collections.Counter(MARK.findall(source))!=collections.Counter(marks):return 'markers'
 stack=[]
 for mark in marks:
  if mark.startswith('<'):
   if mark.startswith('</'):
    if not stack or stack.pop()!=mark[2:-1]:return 'nesting'
   else:stack.append(mark[1:-1])
 if stack:return 'unclosed'
 # Keeping an empty <a> or heading span while moving its words outside the
 # element passes marker counts but removes the usable label. Protected
 # names/numbers still count as content, and short grammatical spans may move.
 for match in re.finditer(r'<(sm\d+)>([\s\S]*?)</\1>',source):
  if sum(c.isalpha() for c in MARK.sub('',match[2]))<3:continue
  translated=re.search('<'+match[1]+r'>([\s\S]*?)</'+match[1]+'>',target)
  if translated and not re.search(r'\w',re.sub(r'</?sm\d+>','',translated[1])):
   return 'empty_inline'
 # Japanese source prose must not remain in non-Japanese translations.
 plain=MARK.sub('',target)
 if locale!='ja' and re.search(r'[\u3041-\u3096\u30a1-\u30fa]',plain):return 'untranslated_japanese'
 if locale not in ('ja','zh-Hans','zh-Hant') and re.search(r'[\u3400-\u4dbf\u4e00-\u9fff]',plain):return 'untranslated_cjk'
 source_letters=sum(char.isalpha() for char in MARK.sub('',source))
 target_letters=sum(char.isalpha() for char in plain)
 if source_letters>=8 and target_letters==0:return 'missing_prose'
 if source_letters>=60 and target_letters<source_letters*.2:return 'unexpectedly_short'
 return None

def korean_brand_particles(unit,target):
 # The translation engine sees opaque markers, so it cannot select a
 # Korean particle from the pronunciation of the protected product name.
 # Only adjust standalone particles after explicitly reviewed names.
 endings={
  'SimpleMemo':'', 'Simple Memo':'', 'Memo Inbox':'', 'Obsidian':'n', 'Obsidian Sync':'',
  'iPhone':'n', 'iPad':'', 'Apple':'l', 'Apple Watch':'', 'Apple Notes':'',
  'Apple Intelligence':'', 'iCloud':'', 'App Store':'', 'Gmail':'l',
  'Outlook':'k', 'Google':'l', 'Google Keep':'p', 'Microsoft':'',
  'OneNote':'', 'Notion':'n', 'Todoist':'', 'Evernote':'', 'Captio':'',
  'Captioo':'', 'Drafts':'', 'Free':'', 'Pro':'', 'Plus':'',
  'Markdown':'n', 'API':'', 'URL':'l', 'GitHub':'', 'YURIKA, K.K.':'',
  'Siri':'', 'iOS':'', 'AirPods':'t', 'Wi-Fi':'', 'Apple Ads':'', 'Outbox':'', 'Vault':'', 'Obsidian Publish':'',
  'LINE':'n', 'Keep':'p', 'LINE Keep':'p', 'Google Drive':'', 'Google Workspace':'', 'Gemini':'',
  'Dropbox':'', 'Microsoft 365':'', 'ChatGPT':'', 'OpenAI':'', 'Cloudflare':'', 'Resend':'', 'Zapier':'',
  'Anytype':'p', 'Logseq':'k', 'Simplenote':'', 'Craft':'', 'Standard Notes':'', 'Bear':'',
  'Capacities':'', 'Tana':'', 'TickTick':'k', 'Heptabase':'', 'Roam Research':'', 'UpNote':'', 'Dynalist':'',
  'Proton Mail':'l', 'Email Me':'', 'Mail to Self':'', 'Zettelkasten':'n', 'GTD':'', 'PKM':'m',
  'AES-GCM':'m', 'AES-256':'k', 'TLS':'', 'SMTP':'', 'HTTPS':'', 'OAuth':'', 'CSS':'', 'HTML':'l', 'JSON':'n',
  'JavaScript':'', 'SimpleMemo Developer':''}
 pairs={'은':('은','는'),'는':('은','는'),'이':('이','가'),'가':('이','가'),
        '을':('을','를'),'를':('을','를'),'과':('과','와'),'와':('과','와'),
        '으로':('으로','로'),'로':('으로','로')}
 # Longer forms lose the same 이 after a vowel (Outbox란, Keep이란). They are
 # only read as particles when they touch the name.
 pairs.update({form:('이'+tail,tail) for tail in ('란','라는','라고','라면','라도','나','며') for form in ('이'+tail,tail)})
 def replace(m):
  value=unit['tokens'][m[1]]['value'];particle=m[4]
  # Files and addresses are read by their last part (.md, .com).
  ending=endings.get(value,'' if value.endswith('.md') else 'm' if value.endswith('.com') else None)
  if ending is None or m[3] and particle not in ('으로','은','는','이','가','을','를','과','와','로'):return m[0]
  consonant=bool(ending) and not (ending=='l' and particle in ('으로','로'))
  return m[1]+m[2]+m[3]+pairs[particle][0 if consonant else 1]
 return re.sub(r'(ZXQ\d+)((?:</sm\d+>)*)(\s*)(이라는|이라고|이라면|이라도|라는|라고|라면|라도|이란|이나|이며|으로|란|나|며|은|는|이|가|을|를|과|와|로)(?:\((?:으로|은|는|이|가|을|를|과|와|로)\))?(?=$|[\s.,:;!?…])',replace,target)

def arabic_counts(unit,target):
 # After marker validation, spell out singulars and duals only for the
 # specified noun forms. Step numbers and different token values stay literal.
 singulars={'سطرٍ':'واحد','إصدارٍ':'واحد','تذكيرًا':'واحدًا',
            'نسخةٍ':'واحدة','ملاحظةٍ':'واحدة','محادثةٌ':'واحدة','مرّةً':'واحدةً'}
 duals={('لمدة','سنة'):'لمدة عامين',('إلى','علامة تبويب'):'إلى علامتَي تبويب',
        ('إلى','مرحلة'):'إلى مرحلتين',('في','دقيقة أو أقل'):'في دقيقتين أو أقل'}
 def singular(m):
  if unit['tokens'][m[2]]['raw']!='1':return m[0]
  return m[1]+' '+singulars[m[1]]
 def dual(m):
  if unit['tokens'][m[2]]['raw']!='2':return m[0]
  return duals.get((m[1],m[3]),m[0])
 target=re.sub(r'(سطرٍ|إصدارٍ|تذكيرًا|نسخةٍ|ملاحظةٍ|محادثةٌ|مرّةً) (ZXQ\d+)\b',singular,target)
 return re.sub(r'(لمدة|إلى|في) (ZXQ\d+) (سنة|علامة تبويب|مرحلة|دقيقة أو أقل)\b',dual,target)

# 株式会社ユリカ（YURIKA, K.K.） gives the company in two scripts. Outside Japanese both are the same name.
COMPANY=re.compile(r'(YURIKA, K\.K\.) ?[(（]\1[)）]')

def render(unit,target,attribute=False,locale='en'):
 error=validate(unit['text'],target,locale)
 if error:raise ValueError(error)
 target=normalize(target)
 if locale=='ko':target=korean_brand_particles(unit,target)
 if locale=='ar':target=arabic_counts(unit,target)
 out=[];last=0
 for m in MARK.finditer(target):
  out.append(html.escape(html.unescape(target[last:m.start()]),quote=attribute));mark=m[0]
  if mark.startswith('ZXQ'):
   token=unit['tokens'][mark];value=token.get('locales',{}).get(locale,token['value']);raw=token['raw']
   out.append(value if raw.startswith('<') and not attribute else html.escape(value,quote=attribute))
  else:
   out.append(unit['tags'][mark.strip('</>')]['close' if mark.startswith('</') else 'open'])
  last=m.end()
 out.append(html.escape(html.unescape(target[last:]),quote=attribute))
 return unit.get('prefix','')+COMPANY.sub(r'\1',''.join(out))+unit.get('suffix','')
