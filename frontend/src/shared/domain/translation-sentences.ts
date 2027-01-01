/** Explicit author-owned source sentences; no parsing of the reference answer. */
export type TranslationSentence={id:string;text:string}
export function translationSentences(spec:Record<string,unknown>,type:string,stem:string,material:string):TranslationSentence[]|null{
 if(type!=='subjective'||spec.kind!=='longText'||spec.taskKind!=='translation'||spec.version!==1||spec.gridPaper===true)return null
 const raw=spec.translationSentences;if(!Array.isArray(raw)||raw.length<2||raw.length>30)return null
 const ids=new Set<string>(),out:TranslationSentence[]=[]
 for(const entry of raw){if(!entry||typeof entry!=='object'||Array.isArray(entry))return null;const {id,text}=entry as Record<string,unknown>;
  if(typeof id!=='string'||!(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/).test(id)||ids.has(id)||typeof text!=='string'||text!==text.trim()||!text||text.length>2000||/[\r\n]/.test(text)||(!stem.includes(text)&&!material.includes(text)))return null
  ids.add(id);out.push({id,text})}
 return out
}
/** Versioned plain text; frozen source fingerprint and length-framed values avoid ambiguity. */
function sourceKey(items:TranslationSentence[]):string{let n=14695981039346656037n;const source=items.map(x=>x.id.length+':'+x.id+x.text.length+':'+x.text).join('');for(let i=0;i<source.length;i++)n=BigInt.asUintN(64,(n^BigInt(source.charCodeAt(i)))*1099511628211n);return n.toString(16).padStart(16,'0')}
const head=(items:TranslationSentence[])=>'【逐句翻译:v1:'+sourceKey(items)+'】\n'
const tail='【翻译结束】'
export function sentenceAnswer(items:TranslationSentence[],parts:Record<string,string>):string{
 const blocks=items.flatMap(({id})=>{const v=parts[id]??'';return v.trim()?['【句:'+id+'|'+v.length+'】\n'+v+'\n']:[]});return blocks.length?head(items)+blocks.join('')+tail:''
}
export function sentenceDraft(items:TranslationSentence[],text:string):Record<string,string>|null{
 if(!text.trim())return {};if(!text.startsWith(head(items))||!text.endsWith(tail))return null;
 const out:Record<string,string>={};let pos=head(items).length;const end=text.length-tail.length
 while(pos<end){const match=/^【句:([A-Za-z][A-Za-z0-9_-]{0,31})\|([1-9][0-9]{0,8})】\n/.exec(text.slice(pos));if(!match)return null;const id=match[1],len=Number(match[2]);if(!items.some(x=>x.id===id)||Object.prototype.hasOwnProperty.call(out,id))return null;pos+=match[0].length;if(pos+len>=end||text[pos+len]!=='\n')return null;out[id]=text.slice(pos,pos+len);pos+=len+1}
 return pos===end&&sentenceAnswer(items,out)===text?out:null
}
export function sentenceContent(items:TranslationSentence[],parts:Record<string,string>):string{return items.map(({id})=>parts[id]??'').join('\n')}
/** Only decode against a supplied authoritative frozen question; otherwise show raw unchanged. */
export function frozenTranslationRows(q:unknown,text:string):Array<{number:number;source:string;translation:string|null}>|null{
 if(!q||typeof q!=='object')return null;const v=q as Record<string,unknown>;let raw=v.responseSpec??v.responseJson;try{if(typeof raw==='string')raw=JSON.parse(raw)}catch{return null}
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||typeof v.stem!=='string'||typeof v.material!=='string')return null
 const items=translationSentences(raw as Record<string,unknown>,String(v.type??''),v.stem,v.material);if(!items)return null;const parts=sentenceDraft(items,text);if(!parts||!text.trim())return null
 return items.map(({id,text},i)=>({number:i+1,source:text,translation:parts[id]??null}))
}
export function readableTranslation(q:unknown,text:string):string|null{
 const rows=frozenTranslationRows(q,text)
 return rows?rows.map(row=>'第 '+row.number+' 句：'+(row.translation??'未作答')).join('\n'):null
}
