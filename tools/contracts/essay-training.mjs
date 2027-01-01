// P0 shared policy; no production entry is enabled by importing this module.
export const ESSAY_SCHEMA_VERSION = 1;
const whitespace = cp => (cp >= 9 && cp <= 13) || cp === 32 || cp === 0x85 || cp === 0xa0 ||
  cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 ||
  cp === 0x202f || cp === 0x205f || cp === 0x3000;
export const countWords = value => Array.from(value).filter(c => !whitespace(c.codePointAt(0))).length;
export const canReceive = (mode, submitted, now, deadline) =>
  !submitted && (mode === 'practice' || (mode === 'simulation' && deadline > 0 && now < deadline));
export const canUseStudyTools = (mode, submitted) => mode === 'practice' || (mode === 'simulation' && submitted);
export const canGrade = (submitted, text, frozenPageCount) => submitted && (countWords(text ?? '') > 0 || frozenPageCount > 0);
export const defaultGradeMaterials = (paper, question) => ['analysis','essay'].includes(question.kind)
  ? paper.materials.map(m => m.gid) : [...question.materialGids];
// Cross-field checks beyond JSON Schema, including link closure and optional reference point bounds.
export function validateConfiguration(paper) {
  const issues=[];
  const unique = values => new Set(values).size === values.length;
  const materials=paper.materials ?? [], questions=paper.questions ?? [];
  if(!unique(materials.map(m=>m.gid))) issues.push({questionGid:null,field:'materials'});
  if(materials.some(m=>countWords(m.title)===0)) issues.push({questionGid:null,field:'materials'});
  if(materials.some(m=>m.paragraphs && (m.paragraphs.length!==m.paragraphIds.length || m.paragraphs.some((p,i)=>p.id!==m.paragraphIds[i]||countWords(p.text)===0)))) issues.push({questionGid:null,field:'materials'});
  if(!unique(questions.map(q=>q.gid))) issues.push({questionGid:null,field:'questions'});
  const known=new Set(materials.map(m=>m.gid));
  for(const q of questions) {
    const add=field=>issues.push({questionGid:q.gid,field});
    if(q.materialGids.some(id=>!known.has(id))) add('materialGids');
    if(q.minWords>q.maxWords) add('wordLimit');
    if(q.formatHint!==undefined&&(typeof q.formatHint!=='string'||q.formatHint.length>500||countWords(q.formatHint)===0)) add('formatHint');
    if(q.rubric?.length&&(q.rubric.some(p=>countWords(p.text)===0)||!unique(q.rubric.map(p=>p.id))||q.rubric.reduce((s,p)=>s+p.maxCentipoints,0)>q.fullCentipoints)) add('rubric');
    if(q.answerFormat!=null&&(q.answerFormat!=='notice-v1'||q.kind!=='application')) add('answerFormat');
    if(q.referenceAnswers?.some(s=>countWords(s)===0)) add('referenceAnswers');
  }
  return issues;
}
