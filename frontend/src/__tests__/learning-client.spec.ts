import { beforeEach, describe, expect, it, vi } from 'vitest'
import { learningClient, registerLearningClient, learningClientHeaders, migrateLearningBackup } from '../features/learning/learning-client'
const s = { baseUrl:'http://server.test', identifier:'student', token:'token', expiresAt:0 }
const response=(data:unknown,status=200)=>({ok:status<400,status,text:async()=>JSON.stringify(data),json:async()=>data}) as Response
describe('named learning client',()=>{
  beforeEach(()=>{localStorage.clear();vi.restoreAllMocks()})
  it('renames without changing identity, isolates accounts and retains old name on conflict',async()=>{
    const original=learningClient(s)
    expect(learningClient(s).id).toBe(original.id)
    expect(learningClient({...s,identifier:'other'}).id).not.toBe(original.id)
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(response({id:original.id,name:'Browser',platform:'web'}))
    await registerLearningClient(s,'Browser')
    expect(learningClientHeaders(s)).toEqual({'x-qbank-device':original.id})
    expect(learningClient(s).name).toBe('Browser')
    fetchMock.mockResolvedValueOnce(response({error:{code:'CLIENT_NAME_TAKEN',message:'duplicate'}},409))
    await expect(registerLearningClient(s,'Duplicate')).rejects.toMatchObject({code:'CLIENT_NAME_TAKEN'})
    expect(learningClient(s).name).toBe('Browser')
  })
  it('requests a target-specific migration without mutating the local records',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValue(response({id:'study-migrate-example',targetClientId:'target'}))
    await expect(migrateLearningBackup(s,'study-source','target')).resolves.toMatchObject({targetClientId:'target'})
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://server.test/v1/record-backups/study-source/migrate')
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({targetClientId:'target'})
  })
})