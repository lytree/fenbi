import type { BoardRegion } from './BoardRegionSelector'

export type QuestionCaptureArea = { left:number; top:number; width:number; height:number; region:BoardRegion }
const maxPixels=12_000_000, maxSide=8192
const maxNodes=5000, maxSvgChars=24_000_000
const ignore = '.awb-page-loading,.awb-text-editor,.awb-selection-actions,.awb-stroke-selection,.awb-board-region,.awb-question-region,[data-export-ignore],script,style,link,iframe,video,audio,object,embed,input,textarea,select'
const resourceProps=/url\(/i
const cssUrl=/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi
const isDataImage=(url:string)=>/^data:image\/(?:png|jpeg|jpg|gif|webp|bmp|svg\+xml|avif)(?:;|,)/i.test(url)
const check=(signal?:AbortSignal)=>{if(signal?.aborted)throw new DOMException('截图已取消','AbortError')}

/** Clip the transformed question surface to the actual scroll viewport (excluding its scrollbar). */
export function visibleQuestionArea(page:HTMLElement, viewport:HTMLElement): QuestionCaptureArea|null {
  const p=page.getBoundingClientRect(),v=viewport.getBoundingClientRect()
  if(p.width<=0||p.height<=0||viewport.clientWidth<=0||viewport.clientHeight<=0)return null
  const left=Math.max(p.left,v.left+viewport.clientLeft),top=Math.max(p.top,v.top+viewport.clientTop)
  const right=Math.min(p.right,v.left+viewport.clientLeft+viewport.clientWidth),bottom=Math.min(p.bottom,v.top+viewport.clientTop+viewport.clientHeight)
  if(right-left<2||bottom-top<2)return null
  return {left,top,width:right-left,height:bottom-top,region:{x:(left-p.left)/p.width,y:(top-p.top)/p.height,width:(right-left)/p.width,height:(bottom-top)/p.height}}
}
export function mapQuestionRegion(base:BoardRegion, selection:BoardRegion):BoardRegion {
  return {x:base.x+selection.x*base.width,y:base.y+selection.y*base.height,width:base.width*selection.width,height:base.height*selection.height}
}
export function cropGeometry(width:number,height:number,region?:BoardRegion){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('题面尚未完成布局')
  const r=region??{x:0,y:0,width:1,height:1}
  if(![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)throw new Error('无效截图选区')
  const left=Math.max(0,r.x*width),top=Math.max(0,r.y*height),right=Math.min(width,(r.x+r.width)*width),bottom=Math.min(height,(r.y+r.height)*height)
  if(right-left<1||bottom-top<1)throw new Error('选区不在题面内')
  const w=right-left,h=bottom-top
  const scale=Math.min(1.6,maxSide/Math.max(w,h),Math.sqrt(maxPixels/(w*h)))
  return {left,top,width:w,height:h,pixelWidth:Math.max(1,Math.floor(w*scale)),pixelHeight:Math.max(1,Math.floor(h*scale))}
}
export function includeQuestionNode(node:Node):boolean {
  if(node.nodeType===Node.TEXT_NODE){const e=node.parentElement;const closed=e?.closest("details:not([open])");return !closed||!!e?.closest("summary")}
  if(!(node instanceof Element))return false
  if(node.matches(ignore)||(node.tagName==='BUTTON'&&!node.matches('.awb-text-note')))return false
  // Never export a collapsed reference/analysis body, even though it still exists in DOM.
  const closed=node.closest('details:not([open])')
  if(closed&&node!==closed&&!node.closest('summary'))return false
  const style=getComputedStyle(node)
  return style.display!=='none' && style.visibility!=='hidden'
}
function safeResource(value:string):string {
  if(isDataImage(value))return value
  const url=new URL(value,document.baseURI)
  if(url.origin!==location.origin||!['http:','https:','blob:'].includes(url.protocol))throw new Error('题面含无法安全导出的跨域资源，请先将图片导入题库')
  return url.href
}
function blobData(blob:Blob):Promise<string>{
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('图片资源读取失败'));reader.onload=()=>resolve(String(reader.result));reader.readAsDataURL(blob)})
}
function imagePixels(image:HTMLImageElement){
  const w=image.naturalWidth,h=image.naturalHeight
  if(!w||!h)throw new Error('图片未加载完成')
  const scale=Math.min(1,maxSide/Math.max(w,h),Math.sqrt(maxPixels/(w*h)))
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.floor(w*scale));canvas.height=Math.max(1,Math.floor(h*scale))
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('浏览器无法读取题面图片')
  ctx.drawImage(image,0,0,canvas.width,canvas.height)
  try{const data=canvas.toDataURL('image/png');if(!isDataImage(data))throw new Error('图片画布不可用');return data}catch{throw new Error('图片无法安全导出，请将其导入题库后重试')}
}

/** Copy only rendered DOM into a detached SVG foreignObject. All assets are loaded locally, never captured from the OS desktop. */
export async function snapshotQuestionCanvas(page:HTMLElement,region?:BoardRegion,signal?:AbortSignal):Promise<HTMLCanvasElement> {
  check(signal)
  const width=page.offsetWidth,height=page.offsetHeight
  const crop=cropGeometry(width,height,region)
  if(page.querySelectorAll('*').length>maxNodes)throw new Error('题面内容过大，请切换至逐步讲稿后截图')
  const assets=new Map<string,Promise<string>>()
  let encodedSize=0
  const remember=(data:string)=>{encodedSize+=data.length;if(encodedSize>maxSvgChars)throw new Error('题面图片过大，请分步截图');return data}
  const localData=(raw:string)=>{
    const url=safeResource(raw)
    if(isDataImage(url))return Promise.resolve(url)
    if(!assets.has(url))assets.set(url,(async()=>{
      check(signal)
      const response=await fetch(url,{credentials:'same-origin',redirect:'error',signal})
      if(!response.ok)throw new Error('题面资源读取失败')
      const blob=await response.blob()
      if(!blob.type.startsWith('image/')||blob.size>16_000_000)throw new Error('不支持导出的图片资源')
      return remember(await blobData(blob))
    })())
    return assets.get(url)!
  }
  let pseudoCount=0
  const pseudoRules:string[]=[]
  // A source-local fragment may be kept within the detached subtree. Don't resolve external SVG symbol definitions.
  const fragment=(value:string)=>value.startsWith('#')&&Array.from(page.querySelectorAll('[id]')).some(e=>e.id===value.slice(1))
  const embedStyleValue=async(value:string):Promise<string>=>{
    if(!resourceProps.test(value))return value
    const matches=Array.from(value.matchAll(cssUrl))
    for(const match of matches){const url=match[1]??match[2]??match[3];if(fragment(url))continue;value=value.replace(match[0],`url("${await localData(url)}")`)}
    return value
  }
  const copyStyle=async(source:CSSStyleDeclaration,target:CSSStyleDeclaration)=>{
    // CSS layout is fixed from the displayed element. Avoid copying inherited custom properties; computed values suffice.
    for(const name of Array.from(source)){
      if(name.startsWith('--'))continue
      let value=source.getPropertyValue(name)
      if(resourceProps.test(value))value=await embedStyleValue(value)
      target.setProperty(name,value,source.getPropertyPriority(name))
    }
  }
  const clone=async(node:Node):Promise<Node|null>=>{
    check(signal)
    if(!includeQuestionNode(node))return null
    if(node.nodeType===Node.TEXT_NODE)return document.createTextNode(node.textContent??'')
    const element=node as Element
    let copy:HTMLElement|SVGElement|MathMLElement
    if(element instanceof HTMLImageElement){
      const img=document.createElement('img')
      const url=element.currentSrc||element.getAttribute('src')||''
      if(!url)throw new Error('题面图片地址不可用')
      // For already-loaded images use their actual pixels, not a stale URL/cache or a cross-account cached image.
      img.src=element.complete&&element.naturalWidth>0?remember(imagePixels(element)):await localData(url)
      img.alt=element.alt
      copy=img
    }else if(element instanceof HTMLCanvasElement){
      const img=document.createElement('img')
      const data=element.toDataURL('image/png');if(!isDataImage(data))throw new Error('笔迹尚未完成加载');img.src=remember(data)
      copy=img
    }else {
      copy=element.cloneNode(false) as HTMLElement|SVGElement|MathMLElement
      for(const attr of Array.from(copy.attributes)){
        const name=attr.name.toLowerCase()
        if(name.startsWith('on')||name==='srcset'||name==='src'||name==='tabindex'||name==='contenteditable')copy.removeAttribute(attr.name)
        else if(name==='href'||name==='xlink:href'){
          if(element.localName==='image'){copy.setAttribute(attr.name,await localData(attr.value))}
          else if(element.localName==='use'){if(!fragment(attr.value))throw new Error('题面图形引用超出截图范围')}
          else copy.removeAttribute(attr.name)
        }
      }
    }
    const styled=copy as HTMLElement
    if(styled.style)await copyStyle(getComputedStyle(element),styled.style)
    // Recreate displayed pseudo-elements (including KaTeX decorations) from computed styles.
    for(const pseudo of ['::before','::after']){
      const style=getComputedStyle(element,pseudo),content=style.content
      if(!content||content==='none'||content==='normal')continue
      const tag='capture-'+(++pseudoCount);copy.setAttribute('data-capture-pseudo-'+(pseudo==='::before'?'before':'after'),tag)
      const rule=document.createElement('span').style;await copyStyle(style,rule)
      pseudoRules.push(`[data-capture-pseudo-${pseudo==='::before'?'before':'after'}="${tag}"]${pseudo}{${rule.cssText}}`)
    }
    if(!(element instanceof HTMLImageElement)&&!(element instanceof HTMLCanvasElement)){
      for(const child of Array.from(element.childNodes)){const c=await clone(child);if(c)copy.appendChild(c)}
    }
    return copy
  }
  const content=await clone(page) as HTMLElement|null
  check(signal)
  if(!content)throw new Error('没有可以导出的题面')
  Object.assign(content.style,{position:'relative',inset:'auto',margin:'0',transform:'none',transformOrigin:'0 0',width:width+'px',height:height+'px',minHeight:height+'px',maxHeight:'none',overflow:'hidden'})
  // Font embedding is limited to the bundled, readable same-origin stylesheets; no remote CSS imports.
  for(const sheet of Array.from(document.styleSheets)){
    if(sheet.href&&new URL(sheet.href,document.baseURI).origin!==location.origin)throw new Error('题面字体样式不支持安全导出')
    let rules:CSSRuleList
    try{rules=sheet.cssRules}catch{throw new Error('题面字体样式不可读取')}
    if(Array.from(rules).some(r=>r.type===CSSRule.IMPORT_RULE))throw new Error('题面外部字体样式不支持导出')
    for(const rule of Array.from(rules)){if(rule.type===CSSRule.FONT_FACE_RULE){for(const match of rule.cssText.matchAll(cssUrl)){const raw=match[1]??match[2]??match[3];if(raw.startsWith('data:'))continue;const url=new URL(raw,sheet.href||document.baseURI);if(url.origin!==location.origin)throw new Error('字体资源来自外部地址，无法安全导出')}}}
  }
  const {getFontEmbedCSS}=await import('html-to-image')
  const fontCSS=await getFontEmbedCSS(page,{preferredFontFormat:'woff2',includeQueryParams:true,fetchRequestInit:{credentials:'same-origin',redirect:'error',signal}})
  check(signal)
  const style=document.createElement('style');style.textContent=fontCSS+'\n'+pseudoRules.join('\n');content.appendChild(style)
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg');svg.setAttribute('width',String(crop.pixelWidth));svg.setAttribute('height',String(crop.pixelHeight));svg.setAttribute('viewBox',`${crop.left} ${crop.top} ${crop.width} ${crop.height}`)
  const foreign=document.createElementNS(ns,'foreignObject');foreign.setAttribute('x','0');foreign.setAttribute('y','0');foreign.setAttribute('width',String(width));foreign.setAttribute('height',String(height));foreign.appendChild(content);svg.appendChild(foreign)
  const xml=new XMLSerializer().serializeToString(svg)
  if(xml.length>maxSvgChars)throw new Error('题面内容过大，请切换至逐步讲稿后截图')
  const image=new Image()
  await new Promise<void>((resolve,reject)=>{
    const abort=()=>{cleanup();reject(new DOMException('截图已取消','AbortError'))}
    const cleanup=()=>{signal?.removeEventListener('abort',abort);image.onload=null;image.onerror=null}
    image.onload=()=>{cleanup();resolve()};image.onerror=()=>{cleanup();reject(new Error('浏览器无法渲染题面截图'))}
    signal?.addEventListener('abort',abort,{once:true})
    image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml)
    if(signal?.aborted)abort()
  })
  check(signal)
  const canvas=document.createElement('canvas');canvas.width=crop.pixelWidth;canvas.height=crop.pixelHeight
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('浏览器无法生成 PNG')
  ctx.fillStyle=getComputedStyle(page).backgroundColor;ctx.fillRect(0,0,canvas.width,canvas.height)
  ctx.drawImage(image,0,0,canvas.width,canvas.height)
  return canvas
}
export async function downloadQuestionPng(page:HTMLElement,filename:string,region:BoardRegion|undefined,signal:AbortSignal){
  const canvas=await snapshotQuestionCanvas(page,region,signal);check(signal)
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('题面 PNG 生成失败')),'image/png'))
  check(signal)
  const url=URL.createObjectURL(blob),link=document.createElement('a')
  link.href=url;link.download=filename.replace(/[\\/:*?"<>|]/g,'_')+'.png';link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000)
}
