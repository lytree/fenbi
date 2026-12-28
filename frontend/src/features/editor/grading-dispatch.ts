import {confirmGradingAction} from './grading-confirmation'
import { isGradeReportMode, REPORT_MODE_LABEL, type GradeReportMode } from './grading-evidence'
import { loadServerSession,serverPreviewAiJob,serverCreateAiJob,type AiJob,type ServerSession,type GradeBatchItem,type GradeDispatchPreview } from '../../shared/api/server-api'

export type GradeModeChoice = '' | GradeReportMode

export function validReportScore(score: unknown, full: number): score is number {
  return typeof score === 'number' && Number.isFinite(score) && Number.isFinite(full) && full > 0 && score >= 0 && score <= full
}

/** Preview is server-calculated; never infer an external model or silently fall back to the old request. */
export function gradeDispatchConfirmation(
  preview: GradeDispatchPreview,
  items: GradeBatchItem[],
  includeMaterial: boolean,
  requestedMode: GradeModeChoice,
  batch: boolean,
): string {
  if (!preview || typeof preview.previewToken !== 'string' || !preview.previewToken.trim() ||
      typeof preview.targetService !== 'string' || !preview.targetService.trim() ||
      typeof preview.model !== 'string' || !preview.model.trim() ||
      !Number.isFinite(preview.expiresAt) || preview.expiresAt <= Date.now()) {
    throw new Error('当前服务无法提供有效外发预览；请更新服务或直接人工评分。')
  }
  const mode = (m: unknown) => {
    if (!isGradeReportMode(m) || (requestedMode && m !== requestedMode)) throw new Error('报告档位已变更，请重新预览。')
    return REPORT_MODE_LABEL[m]
  }
  const detail = (i: {materialCount?:number;evidenceSource?:string;imagePageOrders?:number[]}) => [
    i.materialCount===undefined?'':`\u5173\u8054\u6750\u6599\uff1a ${i.materialCount}`,
    i.evidenceSource===undefined?'':i.evidenceSource==='snapshot'?'\u51bb\u7ed3\u9898\u9762':'\u5f53\u524d\u9898\u9762',
    i.imagePageOrders?.length?`\u539f\u7a3f\u9875\u7801\uff1a ${i.imagePageOrders.join(', ')}`:'',
  ].filter(Boolean).map(v=>' · '+v).join('')
  let labels: string[]
  if (batch) {
    if (!Array.isArray(preview.items) || !preview.items.length ||
      preview.items.length !== items.length) throw new Error('预览题目范围变化，请刷新后重试。')
    const key = (i: GradeBatchItem) => JSON.stringify([i.recordGid,i.questionGid,i.baseRev])
    const expected = new Set(items.map(key))
    labels = preview.items.map((i) => {
      if (!expected.delete(key(i))) throw new Error('预览作答版本变化，请刷新后重试。')
      return i.recordGid.slice(0,16)+' / '+i.questionGid.slice(0,16)+' · '+mode(i.reportMode)+
        ((i.includeMaterial??includeMaterial) ? ' · 含材料' : ' · 不含材料')+
        ((i.imageCount??i.pageCount) === undefined ? '' : ' · 图片 '+(i.imageCount??i.pageCount)+' 页')+detail(i)
    })
    if (expected.size) throw new Error('预览题目范围变化，请刷新后重试。')
  } else {
    if(items.length!==1||preview.recordGid!==items[0]!.recordGid||preview.questionGid!==items[0]!.questionGid||preview.baseRev!==items[0]!.baseRev)throw new Error('预览作答版本变化，请刷新后重试。')
    labels = [items[0]!.questionGid+' · '+mode(preview.reportMode)+
      ((preview.includeMaterial??includeMaterial) ? ' · 含材料' : ' · 不含材料')+
      ((preview.imageCount??preview.pageCount) === undefined ? '' : ' · 图片 '+(preview.imageCount??preview.pageCount)+' 页')+detail(preview)]
  }
  return [
    '请确认本次 AI 批改外发范围：',
    '目标服务：'+preview.targetService, '模型：'+preview.model,
    '内容：题干、原始作答、已有参考资料'+(includeMaterial?'及关联材料':'')+'，含所列图片（如有）。',
    ...labels,
    '报告仅为建议；不会修改正式得分。不同版本或重试需要重新授权。',
  ].join('\n')
}

/** Retry only known unsuccessful immutable versions via a fresh authorization. */
export async function retryGradeJob(auth:ServerSession,job:AiJob,confirm:(message:string)=>boolean|Promise<boolean>=confirmGradingAction):Promise<number>{
  const rows=job.items.filter(x=>['failed','interrupted'].includes(x.state))
  const eligible=rows.filter(x=>Number.isInteger(x.baseRev)&&x.baseRev!>0&&isGradeReportMode(x.reportMode)&&(typeof x.includeMaterial==='boolean'||x.includeMaterial===0||x.includeMaterial===1))
  if(!eligible.length)throw new Error('旧任务或已改变的作答版本，请逐题重新预览批改。')
  const groups=new Map<string,typeof eligible>()
  for(const row of eligible){const key=JSON.stringify([row.reportMode,row.includeMaterial]);groups.set(key,[...(groups.get(key)??[]),row])}
  for(const group of groups.values()){
    const items=group.map(x=>({recordGid:x.recordGid,questionGid:x.questionGid,baseRev:x.baseRev!}))
    const options={reportMode:group[0]!.reportMode!,includeMaterial:!!group[0]!.includeMaterial}
    const preview=await serverPreviewAiJob(auth,items,options)
    const prompt=gradeDispatchConfirmation(preview,items,options.includeMaterial,options.reportMode,true)
    if(loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl)throw new Error('账号已变化，请重新预览。')
    if(!await confirm(prompt))continue
    if(loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl)throw new Error('账号已变化，请重新预览')
    await serverCreateAiJob(auth,items,{...options,previewToken:preview.previewToken})
  }
  return rows.length-eligible.length
}
