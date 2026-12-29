import os,json,wordfreq,collections
W=os.environ.get('SOURCES','.')+'/'; F=wordfreq.get_frequency_dict('en','large')
words={w.strip().lower() for w in open(W+'x/word-list/package/words.txt') if w.strip().isalpha()}
xw={}
for l in open(W+'collaborative-word-list/xwordlist.dict',encoding='latin1'):
    w,_,s=l.strip().rpartition(';')
    if w.isalpha(): xw[w.lower()]=int(s)
nm=json.load(open(W+'names.json'))
en_names={}
for k,n,a,b in nm:
    if n.isascii() and n.isalpha(): en_names[n.lower()]=min(b,en_names.get(n.lower(),10**9))
import os,glob
WS=set()
for f in glob.glob(W+'wordset-dictionary/data/*.json'):
    for k,v in json.load(open(f)).items():
        if k.isalpha() and k.islower(): WS.add(k)
def known(w):  # in the dictionary itself, or a plain ending on something that is
    if w in WS: return True
    for a,b in (('s',''),('es',''),('ed',''),('ed','e'),('ing',''),('ing','e'),('er',''),('er','e'),('est',''),('est','e'),('ies','y'),('ied','y'),('ier','y'),('iest','y'),('ly',''),('ers',''),('ers','e')):
        if w.endswith(a) and len(w)-len(a)>1 and w[:len(w)-len(a)]+b in WS: return True
    return len(w)>5 and w[-3:] in('ing',) and w[-4]==w[-5] and w[:-4] in WS or len(w)>5 and w[-2:] in('ed','er') and w[-3]==w[-4] and w[:-3] in WS
drop=set('erm'.split())
one=set('a i'.split()); two=set('ad ah am an as at aw ax be by do ed eh el em en er es ex go ha he hi hm ho id if in is it la lo ma me mi mr ms mu my no nu of oh ok om on or ow ox pa pi re so ti to tv uh um up us we ye yo dr st pc cd dj vs'.split())
extra=set('mrs etc oman'.split())
import os,re
CO=set("afghanistan albania algeria andorra angola argentina armenia australia austria azerbaijan bahamas bahrain bangladesh barbados belarus belgium belize benin bhutan bolivia bosnia botswana brazil brunei bulgaria burma burundi cambodia cameroon canada chad chile china colombia comoros congo croatia cuba cyprus denmark djibouti dominica ecuador egypt england eritrea estonia ethiopia fiji finland france gabon gambia georgia germany ghana greece grenada guatemala guinea guyana haiti honduras hungary iceland india indonesia iran iraq ireland israel italy jamaica japan jordan kazakhstan kenya kiribati korea kosovo kuwait laos latvia lebanon lesotho liberia libya lithuania luxembourg macedonia madagascar malawi malaysia maldives mali malta mauritius mexico moldova monaco mongolia montenegro morocco mozambique myanmar namibia nauru nepal netherlands nicaragua niger nigeria norway oman pakistan palau palestine panama paraguay peru philippines poland portugal qatar romania russia rwanda samoa scotland senegal serbia seychelles singapore slovakia slovenia somalia spain sudan suriname sweden switzerland syria taiwan tajikistan tanzania thailand timor togo tonga tunisia turkey turkmenistan tuvalu uganda ukraine uruguay uzbekistan vanuatu venezuela vietnam wales yemen zambia zimbabwe africa america asia europe antarctica troy texas alaska arizona california colorado florida hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland michigan minnesota mississippi missouri montana nebraska nevada ohio oklahoma oregon pennsylvania tennessee utah vermont virginia washington wisconsin wyoming mercury venus mars jupiter saturn uranus neptune pluto zeus thor odin apollo hermes ares athena roman romans greek irish french german italian spanish english israeli iraqi iranian irani persian european african asian american christmas easter januarry february april august september october november december monday tuesday wednesday thursday friday saturday sunday christian muslim buddhist hindu jewish catholic romeo juliet hamlet shakespeare einstein tarzan batman".split())
def english(t, tn):
    out={}
    for w,f in F.items():
        if not (w.isascii() and w.isalpha()): continue
        if len(w)==1: ok=w in one
        elif len(w)==2: ok=w in two
        elif w in words:
            n=len(w)
            if n<=4: ok=known(w) and f>=T4 or f>=1e-5 and xw.get(w,0)>=50
            elif n==5: ok=known(w) and f>=T5 or f>=1e-6
            else: ok=f>=T6
        else: ok=w in CO or w in extra or (f>=tn and (xw.get(w,0)>=50 and en_names.get(w,10**9)<=0) )or (f>=1e-6 and xw.get(w,0)>=60 and en_names.get(w,10**9)>3000)
        if ok: out[w]=f
    return out
if __name__=='__main__':
    def cand(L,t):
        c=collections.Counter(t); return {w for w in L if not collections.Counter(w)-c}
    for T4,T5,T6 in ((1e-7,3e-8,1e-8),(4e-8,1e-8,0),(2e-7,8e-8,2e-8)):
        E=english(0,3e-6); r=[]
        for f,x in(('astro','astronomer'),('dorm','dormitory')):
            ws=set(open(f'{W}ws_{f}.txt').read().split()); m=cand(E,x); r.append((x,'ws',len(ws),'mine',len(m),'missing',len(ws-m),sorted(ws-m)[:25],'extra',len(m-ws),sorted(m-ws)[:60]))
        print(T4,len(E)); [print('  ',*y) for y in r]
