import os,sys,json,math; sys.path.insert(0,os.path.dirname(__file__))
import os,eng
from eng import *
def E0():
    out=english(0,3e-6)
    return out
T4,T5,T6=1e-7,3e-8,1e-8
eng.T4,eng.T5,eng.T6=T4,T5,T6
E=E0()
for w,f in F.items():
    if w in words and 3<=len(w)<=5 and w not in E and f>=1.2e-7 and xw.get(w,0)>=60: E[w]=f
for w in 'erst nae miry reran rems tory trod amen smote roes sera morns oms ort antre rearms taros'.split(): E.setdefault(w,F.get(w,1e-7))
for w in words:                 # crossword setters rate these as good words
    if len(w)>2 and xw.get(w,0)>=50 and w not in E: E[w]=max(F.get(w,0),2e-8)
for w in list(E):
    f=F.get(w,0); s=xw.get(w,0); n=len(w)
    if w in CO or w in one or w in two or w in extra or w in 'erst nae miry reran rems tory trod amen smote roes sera morns ort oms antre tiro tyro rearms taros'.split(): continue
    if w in words:
        if w in xw and s>0 and (n<=4 and s<40 and f<1e-6 or n==5 and s<30 and f<1e-7) or w not in xw and n<=5 and f<3e-6: del E[w]
    elif not (f>=3e-5 or s>=60 and f>=5e-6 and en_names.get(w,10**9)>3000): del E[w]
O={}
for w in words:
    if w not in E and (len(w)>1): O[w]=min(F.get(w,1e-9),3e-8)
for w,s in xw.items():
    if w not in E and w not in O and 3<=len(w)<=12 and s>=45 and F.get(w,0)>=3e-8 and known(w): O[w]=min(F[w],3e-8)
N={}
for k,n,a,b in nm:
    if not n.replace('-','').isalpha() or not all(ord(c)<0x180 for c in n) or len(n)<2: continue
    if b<=(1500 if k=='f' else 3000) or a<=60: 
        s=1/(20+min(b,a*8)); N[n]=max(N.get(n,0),s)
t=sum(N.values()); N={k:v/t for k,v in N.items()}
L=json.load(open(W+'lists.json'))
out={'english':E,'obscure':O,'names':N,'german':L['de'],'spanish':L['es'],'french':L['fr'],'italian':L['it'],'portuguese':L['pt'],'dutch':L['nl'],'swedish':L['sv'],'latin':L['la'],'esperanto':L['eo']}
with open(W+'lists.tsv','w',encoding='utf8') as f:
    for k,d in out.items():
        print(k,len(d))
        for w in sorted(d,key=lambda x:x.encode()): f.write(f'{k}\t{w}\t{math.log10(max(d[w],1e-9)):.3f}\n')
