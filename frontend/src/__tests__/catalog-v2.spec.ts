import { afterEach, describe, expect, it, vi } from 'vitest'
import { clientEnd } from '../shared/core/platform'
import { serverCatalogSnapshot } from '../shared/api/server-api'
const session = {baseUrl:'https://example.test',identifier:'test',token:'test',expiresAt:0}
afterEach(()=>{vi.restoreAllMocks();clientEnd.value=false})
describe('V2目录兼容',()=>{
  it('学习端与编辑端使用各自的目录角色',async()=>{
    const mock=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({schemaVersion:2,sets:[],papers:[]}))
    clientEnd.value=false
    expect(await serverCatalogSnapshot(session)).toMatchObject({sets:[],papers:[]})
    expect(mock.mock.calls[0][0]).toBe('https://example.test/v2/editor/catalog')
    mock.mockResolvedValueOnce(Response.json({schemaVersion:2,sets:[],papers:[]}))
    clientEnd.value=true
    await serverCatalogSnapshot(session)
    expect(mock.mock.calls[1][0]).toBe('https://example.test/v2/client/catalog')
  })
  it('仅在旧服务无 V2 接口时降级；登录过期不伪装为空列表',async()=>{
    vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response('',{status:404}))
      .mockResolvedValueOnce(Response.json({error:{message:'登录过期'}},{status:401}))
    expect(await serverCatalogSnapshot(session)).toBeNull()
    await expect(serverCatalogSnapshot(session)).rejects.toThrow('登录已失效')
  })
})
