import re, subprocess, sys
RESDUMP='C:/Users/windit/AppData/Local/Temp/fenbi_official/resdump.txt'
AAPT2='E:/android-sdk/build-tools/35.0.0/aapt2.exe'
APK='C:/Users/windit/AppData/Local/Temp/fenbi_official/fenbi.apk'
idmap={}; values={}; cur=None
for line in open(RESDUMP,encoding='utf-8',errors='ignore'):
    m=re.match(r'\s*resource (0x[0-9a-f]+) (\S+)',line)
    if m: cur=m.group(2); idmap[m.group(1)]=cur; values[cur]=[]; continue
    m=re.match(r'\s+\(([^)]*)\) (.*)',line)
    if m and cur: values[cur].append((m.group(1),m.group(2).strip()))
def dump(path):
    out=subprocess.run([AAPT2,'dump','xmltree',APK,'--file',path],capture_output=True,text=True,encoding='utf-8',errors='ignore').stdout
    for l in out.splitlines():
        l=re.sub(r'http://schemas\.android\.com/apk/res/android:','android:',l)
        l=re.sub(r'http://schemas\.android\.com/apk/res-auto:','app:',l)
        l=re.sub(r'\((0x[0-9a-f]+)\)','',l)
        l=re.sub(r'\(line=\d+\)','',l)
        l=re.sub(r'0x7f[0-9a-f]{6}', lambda m: idmap.get(m.group(0),m.group(0)), l)
        print(l.rstrip())
for name in sys.argv[1:]:
    ent=values.get(name)
    if not ent: print('NOT FOUND',name); continue
    m=re.search(r'(res/[^ ]+)', ' '.join(v for _,v in ent))
    if not m: print('NO PATH',name, ent); continue
    print('='*10,name,m.group(1),'='*10)
    dump(m.group(1))
