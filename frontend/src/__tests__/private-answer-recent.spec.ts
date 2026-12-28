import {afterEach,describe,expect,it} from 'vitest'
import {webState} from '../shared/api/web-state'
import {draftPointerKey} from '../features/exam/exam-draft'
import {completedPrivateRecent} from '../features/learning/private-answer-recent'
const key='qbank-last-learning-session',pointer=draftPointerKey('paper','sheet')
const last={sessionId:'web:session',sourceKey:'private-paper',paperGid:'paper',sheetKey:'sheet',gids:['q'],name:'synthetic'}
const record={gid:'web-web-session',clientSessionId:last.sessionId,paperGid:'paper',status:'done',rev:3}
function seed(){webState.setItem(key,JSON.stringify(last));webState.setItem(pointer,last.sessionId);webState.setItem('qbank-last-exam-gids',JSON.stringify(last.gids));webState.setItem('qbank-last-exam-name',last.name)}
afterEach(()=>localStorage.clear())
describe('completed private session recent pointer',()=>{
  it('clears only exact confirmed private session and corresponding pointer/legacy fallback',()=>{seed();expect(completedPrivateRecent([record])).toBe(last.sessionId);expect(webState.getItem(key)).toBeNull();expect(webState.getItem(pointer)).toBeNull();expect(webState.getItem('qbank-last-exam-gids')).toBeNull()})
  it('preserves unmatched, ongoing or unconfirmed session',()=>{for(const row of [{...record,clientSessionId:'other'},{...record,status:'ongoing'},{...record,rev:0},{...record,paperGid:'other'}]){seed();expect(completedPrivateRecent([row])).toBeNull();expect(webState.getItem(pointer)).toBe(last.sessionId)}})
  it('preserves another current pointer and legacy fallback',()=>{seed();webState.setItem(pointer,'web:new');webState.setItem('qbank-last-exam-name','new');expect(completedPrivateRecent([record])).toBe(last.sessionId);expect(webState.getItem(pointer)).toBe('web:new');expect(webState.getItem('qbank-last-exam-name')).toBe('new')})
  it('preserves ordinary recent restart behavior',()=>{seed();webState.setItem(key,JSON.stringify({...last,sourceKey:'paper'}));expect(completedPrivateRecent([record])).toBeNull();expect(webState.getItem(pointer)).toBe(last.sessionId)})
})