import os,re,json,collections,wordfreq,math,unicodedata,glob
W=os.environ.get('SOURCES','.')+'/'
from wordfreq import get_frequency_dict
def subs(l,n=3):
    d={}
    for line in open(f'{W}gh_FrequencyWords/content/2018/{l}/{l}_full.txt',encoding='utf8'):
        p=line.rsplit(' ',1)
        if len(p)==2 and int(p[1])>=n: d[p[0]]=int(p[1])
    return d
def wiki(l,n):
    f=glob.glob(f'{W}gh_wikipedia-word-frequency/results/{l}wiki-*.txt')[0]; d={}
    for line in open(f,encoding='utf8'):
        w,c=line.rsplit(' ',1); c=int(c)
        if c<n: break
        d[w]=c
    return d
def npm(p): 
    f=glob.glob(f'{W}x/{p}/package/*.json'); f=[x for x in f if 'package.json' not in x][0]; d=json.load(open(f)); return d if isinstance(d,list) else list(d.values())[0]
ok=re.compile(r"^[a-zàáâãäåāăąçćĉċčðďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõöøōŏőŕŗřśŝşšșţťŧțùúûüũūŭůűųŵýŷÿźżžßæœþ]+$")
EN={w:f for w,f in get_frequency_dict('en','large').items()}
import os,zipfile,pickle,gzip
OTHER={l:get_frequency_dict(l,'large') for l in 'en de es fr it nl pt sv pl fi'.split()}
NAMES=set(open(W+'names.txt',encoding='utf8').read().split('\n'))
def foreign(x,code):
    f=OTHER[code].get(x,0)
    o=[OTHER[l].get(x,0) for l in OTHER if l!=code]
    if max(o)>6*f and f<1e-5: return True            # at home somewhere else
    return x in NAMES and f<1e-5 and sum(v>f/4 for v in o)>=4   # a name, equally common everywhere
out={}
def lang(code,src,short):
    """src: set of allowed words or None for agreement between three sources"""
    wf=get_frequency_dict(code,'large'); res={}
    if src is None:
        s,w=subs(code),wiki(code,20)
        words=[x for x in wf if x in s and x in w and wf[x]>=2e-8*1.0]
        # words far commoner in English than here are visitors
        words=[x for x in words if EN.get(x,0)<20*wf[x] or wf[x]>2e-5]
        words=[x for x in words if not foreign(x,code)]
    else:
        s=subs(code,1); words=[x for x in src if x.lower() in wf or x.lower() in s]
    for x in words:
        x=x.lower().replace("'",'')
        if not ok.match(x) or len(x)<=2 and x not in short: continue
        res[x]=max(res.get(x,0),wf.get(x,3e-9))
    out[code]=res; print(code,len(res))
S=lambda s:set(s.split())
lang('fr',npm('french'),S("a à y ô ai an as au bu ça ce ci de dé do du dû eh en es et eu ex fa fi go ha hé ho if il je la là le lé li lu ma me mi mû ne né ni nu oh on or os ou où pi pu qu ra ré ri ru sa se si su sû ta te té tu ut un us va vu"))
lang('es',npm('spanish'),S("a e o u y ah al ay da dé de di do el en es eh fe fa fu ha he id ir ja la le lo me mi mí mu ni no oh os oí ol pi pe re sé se si sí so su ta te té ti tu tú un va ve vi ya yo"))
lang('nl',npm('dutch'),S("u af al as be bh da de do ee eg ei en er ex fa ga go ha hé he hé hi ho ik in is ja je ka la lo ma me mi mm na nu of oh om op os pi po re si ski ta te ti tl tv uf ui uk va ve wc we wo ze zo"))
lang('de',None,S("ab ah äh am an au da du eh ei er es ex go ha he hm ho im in ja je la na ob oh öl om pi re sä so tu uh um ur wo zu ü"))
lang('it',None,S("a e è i o ad ah ai al ci co da dà dì di do ed eh fa fu go ha ho il in io la là le li lì lo ma me mi ne né no od oh pi po re sa se sé sì si so sta su te ti tu tè un uh us va ve vi"))
lang('pt',None,S("a à e é o ó ai ao aí ar as às ás da dá de dê do dó eh em ei eu fá fé há ia ir já la lá lê lo mi má me na no nó nu oh ó os ou pá pé pó ré rã ri se sé sê si só sã sol tá te tê ti tu um uf us va vá vê vi vó xá"))
lang('sv',None,S("i å ö ad af al an ar as at av be bi bo bu bå by da de dö du då ed eg ej ek el em en er et få fe gå ge gå ha hå he ho hö id il in is ja jo ju ko la le lo lä må mi mo mö mu my nå ni nu ny nö oj ok om or os på pi po rå ra re ro rö rä sa se si så så ta te ti to tå tö tu ur ut ve vi vy yr är ål åm ås åt är öl öm ör ös öv"))
# Latin: words of the classical and medieval texts
c=collections.Counter(); df=collections.Counter()
for f in glob.glob(W+'ll/**/*.txt',recursive=True):
    t=open(f,encoding='utf8',errors='ignore').read().lower(); t=''.join(x for x in unicodedata.normalize('NFD',t) if not unicodedata.combining(x))
    ws=[w for w in re.findall(r"[a-z]+",t)]
    c.update(ws); df.update(set(ws))
n=sum(c.values()); short=S("a e o i ab ac ad an at da de ea ei em en eo es et ex fi fu he hi ii id in is it me mi ne ni ob os pe re se si te tu ut va ve vi")
roman=re.compile('^[ivxlcdm]+$')
out['la']={w:k/n for w,k in c.items() if df[w]>=4 and (len(w)>2 or w in short) and not (roman.match(w) and w not in S('vi mi mille civili dic dici didici illi mili vidi vici vici civi dixi lili mixi vixi livid ilici vili dii vidi divi villi milli illic illim cilici dilidi vilici'))
  and not (EN.get(w,0)>1e-6 and k<60) and not re.search('[w]|k(?!al)',w)}
print('la',len(out['la']),n)
# Esperanto
e=subs('eo',1); n=sum(e.values()); eok=re.compile(r"^[abcĉdefgĝhĥijĵklmnoprsŝtuŭvz]+$"); end=re.compile(r"(oj?n?|aj?n?|en?|i|[aiou]s|u|aŭ|n?ur)$")
small=S("la mi vi ne ĉu de al ni en li ke por ĉi sed ili ĝi ŝi ĉar se nur nun do jes kaj kiel tiel ĉiel neniel iel ol da plej pli tre tro jam ĝis sen sub sur sin si vin min nin ĝin lin ŝin ilin oni ci ol pri per pro post kun kontraŭ ekster krom laŭ malgraŭ preter super trans tra inter ĉe ĉirkaŭ dum el ek eĉ hej ho ha nu ju des unu du tri kvar kvin ses sep ok naŭ dek cent mil nek aŭ ĉiu kiu tiu iu neniu ĉio kio tio io nenio kie tie ĉie ie nenie kia tia ĉia ia kial tial kiam tiam ĉiam iam neniam kiom tiom ĉiom iom nenies ties kies ĉies for tuj ajn mem plu jen ĵus ja se")
out['eo']={w:k/n for w,k in e.items() if eok.match(w) and (w in small or len(w)>3 and end.search(w) and (k>=2 or w.endswith(('as','is','os','ojn','ajn','oj','aj')))) and not (EN.get(w,0)>5e-6 and w not in small and k<8)}
for w in small: out['eo'].setdefault(w,1e-6)
print('eo',len(out['eo']))
json.dump(out,open(W+'lists.json','w'),ensure_ascii=False)
