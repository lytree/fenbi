import uiautomator2 as u2, time, re, xml.etree.ElementTree as ET

D=u2.connect('127.0.0.1:16384')

def tree():
    x=D.dump_hierarchy(); x=x if isinstance(x,str) else ET.tostring(x,encoding='unicode')
    return ET.fromstring(x)

def bounds(s):
    m=re.findall(r'-?\d+',s); return [int(v) for v in m]

def click_opt_for(n):
    root=tree()
    # find question_index with text n.
    target=None
    for el in root.iter('node'):
        if el.attrib.get('resource-id','').endswith('question_index') and el.attrib.get('text')==f'{n}.':
            target=el; break
    if target is None:
        print(n,'question_index not visible'); return False
    ty=bounds(target.attrib['bounds'])[1]
    # find clickable LinearLayout option rows below ty
    cands=[]
    for el in root.iter('node'):
        if el.attrib.get('clickable')=='true' and el.attrib.get('class','').endswith('LinearLayout'):
            b=bounds(el.attrib['bounds'])
            if b[1]>=ty and b[2]-b[0]>1500 and 60<=b[3]-b[1]<=140:
                cands.append(b)
    cands.sort(key=lambda b:b[1])
    if not cands:
        print(n,'no option visible', 'q at y',ty); return False
    b=cands[0]
    x,y=(b[0]+b[2])//2,(b[1]+b[3])//2
    D.click(x,y)
    print('answered',n,'at',x,y,'card_y',ty)
    return True

for n in range(1,16):
    D.click(1799,80); time.sleep(0.65)     # open answer card
    # tap item n: first [26,570][96,640], step 105.8
    D.click(26+106*(n-1)+35, 605); time.sleep(0.85)
    ok=click_opt_for(n)
    time.sleep(0.7)
    if not ok:
        D.screenshot(f'fail_{n}.png'); break
D.screenshot('46_after_answer_all.png')
print('DONE')
