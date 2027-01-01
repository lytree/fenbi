export type EssayLayoutMode = 'split' | 'material' | 'answer'
export interface EssayLayoutPosition { mode?: EssayLayoutMode; ratio?: number; materialScroll?: number; answerScroll?: number; selectionStart?: number; selectionEnd?: number; textScroll?: number }
export const essayWideWidth = 600
export function defaultEssayLayout(kind:string,width:number):EssayLayoutMode {
  return width<essayWideWidth && kind==='essay' ? 'answer' : 'split'
}
export function clampEssayRatio(value:number):number { return Math.max(25,Math.min(70,Number.isFinite(value)?value:42)) }
export function clampEssayPosition(value:number|undefined,length:number):number { return Math.max(0,Math.min(length,value??0)) }
/** Keep the existing renderer's rich-text behavior, but do not dispatch external image requests from a frozen exam. */
export function essaySafeRich(html:string, serviceBase?:string):string {
  const t=document.createElement('template');t.innerHTML=html
  const allowed=(raw:string)=>{
    if(/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(raw))return true
    try{const url=new URL(raw,location.href);const service=new URL(serviceBase||location.origin);return url.protocol.match(/^https?:$/)&&!url.username&&!url.password&&
      ((url.origin===service.origin&&url.pathname.startsWith('/v1/files/'))||(url.origin===location.origin&&url.pathname==='/api/img'))}catch{return false}
  }
  for(const img of t.content.querySelectorAll('img')){
    const src=img.getAttribute('src')??'';if(!allowed(src)){const label=document.createElement('span');label.textContent='图片未在当前服务授权范围';img.replaceWith(label);continue}
    img.setAttribute('tabindex','0');img.setAttribute('role','button');img.setAttribute('aria-label','放大图片');img.setAttribute('referrerpolicy','no-referrer');img.removeAttribute('srcset')
  }
  return t.innerHTML
}