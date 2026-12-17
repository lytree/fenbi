import sys, json, time, re
import uiautomator2 as u2
D = u2.connect('emulator-5554')

def nodes(depth=0):
    out=[]
    def rec(n, d):
        a=n.attrib
        if a.get('clickable')=='true' or a.get('text') or a.get('content-desc') or a.get('resource-id'):
            out.append(dict(text=a.get('text',''), desc=a.get('content-desc',''), rid=a.get('resource-id','').split('/')[-1],
                            cls=a.get('class','').split('.')[-1], click=a.get('clickable')=='true', bounds=a.get('bounds',''),
                            scrollable=a.get('scrollable')=='true'))
        for c in n:
            rec(c,d+1)
    import xml.etree.ElementTree as ET
    x=D.dump_hierarchy()
    x=x if isinstance(x,str) else ET.tostring(x,encoding='unicode')
    rec(ET.fromstring(x), 0)
    return out

def fmt(ns):
    for n in ns:
        if n['text'] or n['desc'] or n['click']:
            print(('*' if n['click'] else ' '), repr(n['text'])[:60], '|', repr(n['desc'])[:30], '|', n['rid'], '|', n['cls'], '|', n['bounds'])

if __name__=='__main__':
    cmd=sys.argv[1]
    if cmd=='dump':
        fmt(nodes())
    elif cmd=='shot':
        D.screenshot(sys.argv[2])
        print('saved',sys.argv[2])
