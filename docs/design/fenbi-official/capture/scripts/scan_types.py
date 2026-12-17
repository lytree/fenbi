import uiautomator2 as u2, time, re, xml.etree.ElementTree as ET
D=u2.connect('127.0.0.1:16384')
def dump():
    x=D.dump_hierarchy(); x=x if isinstance(x,str) else ET.tostring(x,encoding='unicode')
    return ET.fromstring(x)
seen={}
for i in range(40):
    root=dump()
    cur=None
    for el in root.iter('node'):
        rid=el.attrib.get('resource-id','')
        if rid.endswith('question_index'): cur=el.attrib.get('text')
        if rid.endswith('question_type'):
            t=el.attrib.get('text'); seen[cur]=t
            if t not in ('单选题',) and cur:
                print('FOUND',cur,t); D.screenshot(f'149_type_{cur}_{t}.png'); raise SystemExit
    D.swipe(960,850,960,300,0.45); time.sleep(0.8)
print('seen', seen)
