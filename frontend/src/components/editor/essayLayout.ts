export type EssayLayoutMode = 'split' | 'material' | 'answer'
export interface EssayLayoutPosition { mode?: EssayLayoutMode; ratio?: number; materialScroll?: number; answerScroll?: number; selectionStart?: number; selectionEnd?: number; textScroll?: number; materialKey?:string; materialScrolls?:Record<string,number> }
export interface EssayPublicMaterial { gid:string; revision:number; title:string; paragraphs:{id:string;text:string}[] }
export function essayMaterialKey(m:EssayPublicMaterial){return `material:${m.gid}:${m.revision}`}
export function essayMaterialText(m:EssayPublicMaterial){return m.title+"\n"+m.paragraphs.map(p=>p.text).join("\n")}
// Old/bad server responses must retain the exact historical flat text, not infer material identity.
export function verifiedEssayMaterials(raw:unknown,flat:string):EssayPublicMaterial[]{
 if(!Array.isArray(raw)||raw.length<1||raw.length>100)return []
 const seen=new Set<string>();for(const m of raw){if(!m||typeof m.gid!=="string"||!m.gid||seen.has(m.gid)||!Number.isSafeInteger(m.revision)||m.revision<1||typeof m.title!=="string"||!m.title.trim()||!Array.isArray(m.paragraphs)||!m.paragraphs.length)return [];seen.add(m.gid);const ids=new Set<string>();for(const p of m.paragraphs){if(!p||typeof p.id!=="string"||!p.id||ids.has(p.id)||typeof p.text!=="string")return [];ids.add(p.id)}}
 return raw.map(essayMaterialText).join("\n\n")===flat?raw:[]
}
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