"""Genera src/main/tts/english.txt: palabras en inglés escritas como las leería bien una voz en español.

espeak-ng (el de sherpa-onnx) dice cómo suena cada palabra en inglés; aquí se pasa a letras con los sonidos del
español y se comprueba, con el espeak de español, que la grafía suena así. Se quitan las que ya se leen bien.

Uso (Windows, con las dependencias de npm instaladas y native/tts preparado):
  python scripts/build-english.py                 rehace las palabras que ya están
  python scripts/build-english.py palabra ...     y añade esas
No añadas palabras que también existan en español («base», «resume»): se leerían siempre en inglés.
"""
import ctypes as ct
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "src", "main", "tts", "english.txt")


def load():
    folder = os.path.join(ROOT, "node_modules", "sherpa-onnx-win-x64")
    os.add_dll_directory(folder)
    dll = ct.CDLL(os.path.join(folder, "sherpa-onnx-c-api.dll"), winmode=0)
    dll.espeak_Initialize.argtypes = [ct.c_int, ct.c_int, ct.c_char_p, ct.c_int]
    dll.espeak_SetVoiceByName.argtypes = [ct.c_char_p]
    dll.espeak_TextToPhonemes.argtypes = [ct.POINTER(ct.c_void_p), ct.c_int, ct.c_int]
    dll.espeak_TextToPhonemes.restype = ct.c_char_p
    if dll.espeak_Initialize(2, 0, os.path.join(ROOT, "native", "tts", "espeak-ng-data").encode(), 0) <= 0:
        raise SystemExit("espeak-ng no arrancó: ejecuta antes node scripts/prepare-tts.mjs")
    return dll


def ipa(dll, text):
    buffer = ct.create_string_buffer(text.encode("utf-8"))
    pointer = ct.c_void_p(ct.addressof(buffer))
    out = []
    while pointer.value:
        out.append((dll.espeak_TextToPhonemes(ct.byref(pointer), 1, 2) or b"").decode("utf-8"))
    return " | ".join(x for x in out if x)


# ---------- De sonidos en inglés a letras en español ----------
# '@' es la vocal neutra (se dice como se escribe), 'A' la de «box», 'O' la de «home», 'D' la «t» suave de «meeting».

V={'iː':'i','ɪ':'i','i':'i','ᵻ':'i','ʊ':'u','uː':'u','u':'u','ɛ':'e','e':'e','eɪ':'ei','æ':'a','ʌ':'a','ɐ':'a','ə':'@','ɚ':'@r','ɜː':'er','ɑː':'A','ɑ':'A','ɔː':'o','ɔ':'o','oː':'o','o':'o','oʊ':'O','aɪ':'ai','aʊ':'au','ɔɪ':'oi','aɪɚ':'aier','aɪə':'aia','iə':'i@','a':'a'}
C={'p':'p','b':'b','t':'t','d':'d','k':'k','ɡ':'g','f':'f','v':'v','θ':'t','ð':'d','s':'s','z':'s','ʃ':'S','ʒ':'J','tʃ':'C','dʒ':'J','h':'h','m':'m','n':'n','ŋ':'N','l':'l','ɹ':'r','ɾ':'D','j':'y','w':'w','ʔ':'t','x':'k','r':'r'}
K=sorted([*V,*C],key=len,reverse=True)
def tokens(ipa):
    ipa=ipa.replace('\u0329','').replace('\u0303',''); out=[]; st=0; i=0
    while i<len(ipa):
        c=ipa[i]
        if c in 'ˈˌ': st=2 if c=='ˈ' else 1; i+=1; continue
        if c in ' ː-|': i+=1; continue
        for k in K:
            if ipa.startswith(k,i): break
        else: return None
        if k in V: out.append(('v',V[k],st)); st=0
        else: out.append(('c',C[k],0))
        i+=len(k)
    return out
def spelled(word):
    w=word.lower(); w=re.sub(r'(?<=[^aeiouy])e(s?)$',r'\1',w) if len(re.findall('[aeiouy]+',w))>1 and not re.search(r'(?:[cs]h|[sxz]|[cg])es$',w) else w
    return re.findall('[aeiouy]+',re.sub('^y(?=[aeiou])','',re.sub('(?<=q)u|(?<=g)u(?=[ei])','',w)))
def respell(word,ipa):
    """[(letras, acento)] en letras propias; None si no se puede"""
    t=tokens(ipa)
    if not t or not any(a=='v' for a,_,_ in t): return None
    nv=[x for x in t if x[0]=='v']; sp=spelled(word); same=len(sp)==len(nv); vi=0; out=[]
    for n,(kind,s,st) in enumerate(t):
        prev=t[n-1] if n else None; nxt=t[n+1] if n+1<len(t) else None
        if kind=='v':
            g=sp[vi] if same else ''; letter=(g[-1] if g[:1]=='i' else g[:1]); vi+=1
            letter='i' if letter=='y' else letter
            if '@' in s: s=s.replace('@',letter or ('e' if 'r' in s or (nxt and nxt[1] in 'lnm') or re.search('(?:n|l)ess$',word) and n>=len(t)-2 else 'a'))
            if s=='A': s='o' if letter=='o' or (not same and 'o' in word and 'a' not in word) else 'a'
            if s=='O': s='ou' if st==2 else 'o'
            if s=='i' and same and letter=='e' and st==0 and nxt and nxt[1] in 'dD' and word.endswith('ed'): s='e'
            out.append(('v',s,st))
        else:
            if s=='D': s='d' if 'd' in word and 't' not in word else 't'
            out.append(('c',s,0))
    # simplificaciones de final: script → skrip, y s doble
    if len(out)>2 and [x[1] for x in out[-2:]]==['p','t']: out.pop()
    r=[]
    for x in out:
        if r and x[0]=='c' and r[-1][0]=='c' and r[-1][1]==x[1]: continue
        if r and x[1]=='r' and x[0]=='c' and r[-1][1].endswith('r'): continue
        r.append(x)
    return r
AC=dict(a='á',e='é',i='í',o='ó',u='ú')
def write(r,accent):
    main=[n for n,x in enumerate(r) if x[0]=='v' and x[2]==2] or [n for n,x in enumerate(r) if x[0]=='v' and x[2]==1] or [n for n,x in enumerate(r) if x[0]=='v']
    s=''
    for n,(k,p,_) in enumerate(r):
        nx=r[n+1] if n+1<len(r) else None; first=nx[1][0] if nx and nx[0]=='v' else ''
        if k=='v':
            s+=(AC[p[0]]+p[1:]) if accent and n==main[0] else p; continue
        if p=='g': s+='gu' if first in ('e','i') and first or nx and nx[1]=='y' else 'g'
        elif p=='S': s+='sh' if n==0 or not first else 'ch'
        elif p=='C': s+='ch'
        elif p=='J': s+='y' if first else 'ch'
        elif p=='h': s+='j'
        elif p=='N': s+='n' if nx and nx[1] in('k','g') else 'ng'+('u' if first in('e','i') and first else '')
        elif p=='y': s+='y' if first and (n==0 or r[n-1][0]=='v') else 'i'
        elif p=='w': s+='w' if n==0 or r[n-1][0]=='v' else 'ü' if s.endswith('g') and first in ('e','i') and first else 'u'
        else: s+=p
    return s
def target(r):
    """sonidos esperados, en el alfabeto reducido de reduce()"""
    main=[n for n,x in enumerate(r) if x[0]=='v' and x[2]==2] or [n for n,x in enumerate(r) if x[0]=='v' and x[2]==1] or [n for n,x in enumerate(r) if x[0]=='v']
    s=''
    for n,(k,p,_) in enumerate(r):
        nx=r[n+1] if n+1<len(r) else None
        if k=='v': s+=("'" if n==main[0] else '')+p
        elif p=='S': s+='S' if n==0 or not(nx and nx[0]=='v') else 'C'
        elif p=='J': s+='y' if nx and nx[0]=='v' else 'C'
        elif p=='N': s+='n' if nx is None or nx[1] in('k','g') else 'ng'
        elif p=='y': s+='y' if n==0 or r[n-1][0]=='v' else 'i'
        elif p=='w': s+='u'
        else: s+=p
    return s
def reduce(es):
    es=es.replace('tʃ','C').replace('ʃ','S')
    for a,b in dict(β='b',ð='d',ɣ='g',ɾ='r',ʝ='y',ŋ='n',ɪ='i',ʊ='u',ɛ='e',ɔ='o',w='u',j='i',θ='s',x='h',ɡ='g',ʎ='y',ɲ='n').items(): es=es.replace(a,b)
    es=re.sub('[ː ˌ|]','',es).replace('v','b'); return es.replace("ˈ","'")


def main():
    dll = load()
    with open(OUT, encoding="utf-8") as f:
        words = {line.split(" ")[0] for line in f if line.strip()} | {w.lower() for w in sys.argv[1:]}
    dll.espeak_SetVoiceByName(b"en-us")
    sounds = {w: ipa(dll, w) for w in sorted(words)}
    dll.espeak_SetVoiceByName(b"es-419")
    lines, odd = [], 0
    for word, sound in sounds.items():
        parts = respell(word, sound)
        if not parts:
            continue
        want = target(parts).replace("v", "b")
        plain, accented = write(parts, False), write(parts, True)
        # Sin tilde si ya se acentúa bien: así salen los diptongos que la voz conoce.
        best = next((s for s in (plain, accented) if reduce(ipa(dll, s)) == want), None)
        if best is None:
            best, odd = accented, odd + 1
        if ipa(dll, best) != ipa(dll, word):
            lines.append(f"{word} {best}")
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    print(f"{len(lines)} palabras; {odd} suenan parecido pero no igual")


main()
