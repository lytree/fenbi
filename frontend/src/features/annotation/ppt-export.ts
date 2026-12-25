import type { AnnotationQuestion } from './annotation-api'
import { snapshotQuestionCanvas } from './question-export'
import { renderMaterial, renderStem } from '../../shared/render/markdown'
import { answerText, optionListHtml } from '../../shared/render/qview'
import { TYPE_LABEL } from '../editor/paper-store'

export const PPT_MAX_SLIDES=400
const SLIDE_WIDTH=13.333333, SLIDE_HEIGHT=7.5
const content={x:.48,y:.48,w:12.37,h:6.52}
const mime='application/vnd.openxmlformats-officedocument.presentationml.presentation'
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)throw new DOMException('PPT 导出已取消','AbortError')}
export function pageSlices(height:number,boundaries:number[],target=600):{top:number;height:number}[]{
  if(!Number.isFinite(height)||height<=0||!Number.isFinite(target)||target<=0)throw new Error('题面尺寸无效')
  const cuts=[...new Set([0,...boundaries.filter(x=>Number.isFinite(x)&&x>0&&x<height),height])].sort((a,b)=>a-b)
  const output:{top:number;height:number}[]=[]
  let start=0
  while(start<height){
    const within=cuts.filter(x=>x>start&&x<=start+target)
    const next=within.length?within[within.length-1]:cuts.find(x=>x>start)!
    output.push({top:start,height:next-start})
    if(output.length>PPT_MAX_SLIDES)throw new Error('课件页数超过限制，请分卷导出')
    start=next
  }
  return output
}
function options(q:AnnotationQuestion){
  return(q.options??[]).map((o,i)=>typeof o==='string'?{key:String.fromCharCode(65+i),text:o}:{key:o.key??o.k??String.fromCharCode(65+i),text:o.text??o.t??''})
}
function block(parent:HTMLElement,tag:string,cls:string,html:string){
  const el=document.createElement(tag);el.className=cls
  const template=document.createElement('template');template.innerHTML=html
  for(const img of template.content.querySelectorAll('img')){
    const raw=img.getAttribute('src')??''
    if(!/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(raw)&&new URL(raw,document.baseURI).origin!==location.origin)
      throw new Error('题面含外部图片，请先导入本地题库后导出')
    img.removeAttribute('onerror');img.loading='eager'
  }
  el.append(template.content);parent.append(el);return el
}
function makeQuestion(q:AnnotationQuestion,number:number,view:'question'|'answer'|'analysis'){
  const page=document.createElement('div');page.className='awb-page'
  Object.assign(page.style,{position:'relative',inset:'auto',width:'1000px',minHeight:'563px',height:'auto',transform:'none',borderRadius:'0'})
  const body=document.createElement('div');body.className='awb-question-content';page.append(body)
  const head=document.createElement('div');head.className='awb-slide-head';head.textContent=`第 ${number} 题 · ${(TYPE_LABEL as Record<string,string>)[q.type]??q.type}`;body.append(head)
  if(view==='question'){
    if(q.material)block(body,'div','awb-material',renderMaterial(q.material))
    block(body,'div','awb-body-html',renderStem(q.stem||'（题干为空）'))
    block(body,'div','awb-options',optionListHtml({...q,options:options(q)}))
  }else{
    block(body,'div','awb-body-html'+(view==='answer'?' is-answer':''),renderStem(view==='answer'?answerText(q.type,q.answer||'待补'):q.analysis||'暂无解析'))
  }
  // Never initiate off-origin image requests during export. Keep KaTeX's bundled fallback stable.
  for(const el of page.querySelectorAll<HTMLElement>('[onerror]'))el.removeAttribute('onerror')
  for(const el of page.querySelectorAll<HTMLElement>('.qbf-formula'))el.dataset.qbfState='export'
  for(const img of page.querySelectorAll('img')){
    const raw=img.getAttribute('src')??''
    if(!/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(raw)){
      const url=new URL(raw,document.baseURI)
      if(url.origin!==location.origin)throw new Error('题面含外部图片，请先导入本地题库后导出')
    }
    img.loading='eager'
  }
  return page
}
async function ready(page:HTMLElement,signal?:AbortSignal){
  abort(signal)
  if(Array.from(page.querySelectorAll('.pv-note')).some(n=>/图片地址不可用|这张图在手机里没找到/.test(n.textContent??'')))throw new Error('题面存在未加载的图片，请修复后重试')
  const images=Array.from(page.querySelectorAll('img')).filter(x=>!x.closest('[hidden],details:not([open])'))
  await Promise.all(images.map(async img=>{img.loading='eager';await img.decode();if(!img.naturalWidth)throw new Error('题面图片未加载完成')}))
  await document.fonts.ready
  abort(signal)
}
function boundaries(page:HTMLElement){
  const rect=page.getBoundingClientRect(),scale=rect.height/page.offsetHeight||1
  const body=page.querySelector('.awb-question-content')
  if(!body)return[]
  const nodes=Array.from(body.querySelectorAll('.awb-slide-head,.awb-material > div > *, .awb-material > p, .awb-body-html > *, .awb-options .pv-opt,.awb-step-body > *, .awb-script-note'))
  return nodes.map(n=>Math.ceil((n.getBoundingClientRect().bottom-rect.top)/scale))
}
type Deck=InstanceType<typeof import('pptxgenjs').default>
const counts=new WeakMap<Deck,number>()
const sizes=new WeakMap<Deck,number>()
async function addPage(deck:Deck,page:HTMLElement,label:string,signal?:AbortSignal){
  await ready(page,signal)
  const height=page.offsetHeight
  const slices=pageSlices(height,boundaries(page))
  for(let i=0;i<slices.length;i++){
    abort(signal)
    if((counts.get(deck)??0)>=PPT_MAX_SLIDES)throw new Error('课件页数超过限制，请分卷导出')
    const part=slices[i]
    const image=await snapshotQuestionCanvas(page,{x:0,y:part.top/height,width:1,height:part.height/height},signal)
    const data=image.toDataURL('image/png')
    const bytes=(sizes.get(deck)??0)+data.length
    if(bytes>160_000_000)throw new Error('课件图片体积过大，请分卷导出')
    sizes.set(deck,bytes)
    const slide=deck.addSlide();counts.set(deck,(counts.get(deck)??0)+1)
    slide.background={color:'F2D8D3'}
    slide.addShape('roundRect',{x:.2,y:.2,w:SLIDE_WIDTH-.4,h:SLIDE_HEIGHT-.4,line:{color:'CBDFE5',width:.5},fill:{color:'E8F4F8'}})
    const s=Math.min(content.w/image.width,content.h/image.height)
    slide.addImage({data,x:content.x+(content.w-image.width*s)/2,y:content.y+(content.h-image.height*s)/2,w:image.width*s,h:image.height*s})
    slide.addText(slices.length>1?`${label} · ${i+1}/${slices.length}`:label,{x:.4,y:7.08,w:12.53,h:.22,fontSize:10,color:'5B4A83',margin:0,align:'right',fontFace:'Microsoft YaHei'})
  }
}
async function createDeck(title:string){
  const {default:PptxGenJS}=await import('pptxgenjs')
  const deck=new PptxGenJS();deck.layout='LAYOUT_WIDE';deck.author='Fenbi';deck.title=title;deck.subject='Fenbi 讲解课件';return deck
}
async function deckBlob(deck:Deck,signal?:AbortSignal){
  abort(signal);const blob=await deck.write({outputType:'blob',compression:true}) as Blob;abort(signal);return new Blob([blob],{type:mime})
}
export function downloadPptBlob(blob:Blob,name:string){
  const url=URL.createObjectURL(blob),a=document.createElement('a')
  a.href=url;a.download=name.replace(/[\\/:*?"<>|]/g,'_')+'.pptx';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000)
}
/** Export only the rendered, permitted page (including currently visible ink); hidden content is excluded. */
export async function buildCurrentPpt(page:HTMLElement,title:string,signal?:AbortSignal){
  const deck=await createDeck(title);await addPage(deck,page,title,signal);return deckBlob(deck,signal)
}
export async function exportCurrentPpt(page:HTMLElement,title:string,signal?:AbortSignal){downloadPptBlob(await buildCurrentPpt(page,title,signal),title)}
/** Isolated rendering avoids switching the active question or touching annotations. Answers are opt-in. */
export async function buildPaperPpt(root:HTMLElement,questions:AnnotationQuestion[],title:string,includeAnswers:boolean,signal?:AbortSignal,onProgress?:(n:number,total:number)=>void){
  const deck=await createDeck(title),host=document.createElement('div')
  const list=questions.filter(q=>!q.disabled)
  if(!list.length||list.length>PPT_MAX_SLIDES)throw new Error('没有可导出的题目，或试卷过大')
  // An offscreen, laid-out subtree is needed for the same qtext and formula painter.
  Object.assign(host.style,{position:'fixed',left:'-20000px',top:'0',width:'1000px',pointerEvents:'none'})
  host.setAttribute('aria-hidden','true');host.inert=true;root.append(host)
  try{
    for(let i=0;i<list.length;i++){
      abort(signal);onProgress?.(i+1,list.length)
      const q=list[i]
      const modes:('question'|'answer'|'analysis')[]=includeAnswers?['question','answer','analysis']:['question']
      for(const mode of modes){
        const page=makeQuestion(q,i+1,mode);host.replaceChildren(page)
        await addPage(deck,page,`第 ${i+1} 题 · ${mode==='question'?'题面':mode==='answer'?'参考答案':'解析'}`,signal)
      }
    }
    return await deckBlob(deck,signal)
  }finally{host.remove()}
}

export async function exportPaperPpt(root:HTMLElement,questions:AnnotationQuestion[],title:string,includeAnswers:boolean,signal?:AbortSignal,onProgress?:(n:number,total:number)=>void){
  downloadPptBlob(await buildPaperPpt(root,questions,title,includeAnswers,signal,onProgress),title)
}
