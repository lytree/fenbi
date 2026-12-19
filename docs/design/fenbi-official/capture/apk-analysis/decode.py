import re, subprocess, sys, html
RESDUMP='C:/Users/windit/AppData/Local/Temp/fenbi_official/resdump.txt'
AAPT2='E:/android-sdk/build-tools/35.0.0/aapt2.exe'
APK='C:/Users/windit/AppData/Local/Temp/fenbi_official/fenbi.apk'

idmap={}   # hexid -> name
values={}  # name -> list of (config, value)
cur=None
for line in open(RESDUMP,encoding='utf-8',errors='ignore'):
    m=re.match(r'\s*resource (0x[0-9a-f]+) (\S+)',line)
    if m:
        cur=m.group(2); idmap[m.group(1)]=cur; values[cur]=[]; continue
    m=re.match(r'\s+\(([^)]*)\) (.*)',line)
    if m and cur:
        values[cur].append((m.group(1),m.group(2).strip()))

def resolve(val, depth=0):
    if depth>4: return val
    def rep(m):
        k=m.group(0)
        return idmap.get(k,k)
    out=re.sub(r'0x7f[0-9a-f]{6}', rep, val)
    # deref @type/name for dimen/color? keep name only
    return out

def dump_layout(name):
    for k in idmap:
        pass
    # find path
    ent=values.get('layout/'+name)
    if not ent:
        print('NO LAYOUT',name); return
    m=re.search(r'(res/[^ ]+\.xml)', ' '.join(v for _,v in ent))
    path=m.group(1) if m else None
    out=subprocess.run([AAPT2,'dump','xmltree',APK,'--file',path],capture_output=True,text=True,encoding='utf-8',errors='ignore').stdout
    lines=[]
    for l in out.splitlines():
        l=re.sub(r'http://schemas\.android\.com/apk/res/android:','android:',l)
        l=re.sub(r'http://schemas\.android\.com/apk/res-auto:','app:',l)
        l=re.sub(r'\((0x[0-9a-f]+)\)','',l)
        l=re.sub(r'\(line=\d+\)','',l)
        l=re.sub(r'0x7f[0-9a-f]{6}', lambda m: idmap.get(m.group(0),m.group(0)), l)
        lines.append(l.rstrip())
    print('\n'.join(lines))

if __name__=='__main__':
    for n in sys.argv[1:]:
        print('='*20,n,'='*20)
        dump_layout(n)
