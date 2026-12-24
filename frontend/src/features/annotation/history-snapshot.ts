import type { AnnotationRecordDetail } from './annotation-api'
type Answer = AnnotationRecordDetail['answers'][number]
const typeNames: Record<string,string> = {
  single:'SINGLE', multi:'MULTI', uncertain:'UNCERTAIN', judge:'TRUE_FALSE', truefalse:'TRUE_FALSE',
  fill:'FILL', subjective:'SUBJECTIVE', match:'MATCH', order:'ORDER',
}
function candidates(value:unknown): string[] {
  if (value == null) return ['', 'null']
  const encoded=JSON.stringify(value)
  return typeof value==='string' ? [...new Set([value,encoded])] : [encoded]
}
/** Old hosts: accept only an exact covering fingerprint. New strict hosts: also accept the explicitly
 * frozen raw snapshot, which allows old k/t arrays whose original fingerprint omitted their text. */
export async function verifiedHistorySnapshot(a:Answer,expected:string|undefined): Promise<string|null> {
  const fp=a.snapshotFingerprint
  if(a.snapshotAvailable===false||a.snapshotVersion!==1||!fp||!/^[a-f0-9]{64}$/.test(fp)||fp!==expected) return null
  const rawDigest=a.snapshotAvailable===true&&/^[a-f0-9]{64}$/.test(a.snapshotContentDigest||"")?a.snapshotContentDigest!:null
  if(!globalThis.crypto?.subtle||!Array.isArray(a.options)||[a.type,a.stem,a.material,a.answer,a.analysis,a.keywords].some(v=>typeof v!=='string'))return rawDigest
  let text='type='+(typeNames[a.type.toLowerCase()]||a.type.toUpperCase())+'\nstem='+a.stem+'\nmaterial='+a.material+'\n'
  for(let i=0;i<a.options.length;i++){
    const option=a.options[i]
    if(typeof option!=='object'||!option||typeof option.text!=='string') return rawDigest
    const key=typeof option.key==='string'&&option.key?option.key:String.fromCharCode(65+i)
    text+='option='+key+':'+option.text+'\n'
  }
  text+='answer='+a.answer+'\nanalysis='+a.analysis+'\nkeywords='+a.keywords+'\n'
  try{
    for(const response of candidates(a.responseJson)) for(const grading of candidates(a.gradingJson)){
      const bytes=new TextEncoder().encode(text+'response='+response+'\ngrading='+grading+'\n')
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
      if(hash===fp)return fp
    }
    return rawDigest
  }catch{return rawDigest}
}