import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TaskCenter from '../components/system/TaskCenter'
import { beginEditorJob, updateEditorJob } from '../features/editor/editor-jobs'
import * as server from '../shared/api/server-api'

const session:server.ServerSession={baseUrl:'https://task-qa.example.test',identifier:'qa',accountId:'synthetic',token:'synthetic',expiresAt:0}
afterEach(()=>vi.restoreAllMocks())

describe('编辑端任务中心统一目录',()=>{
  it('同一目录标题与操作区，任务查询/来源/状态、详情和原工作区保持可用',async()=>{
    vi.spyOn(server,'loadServerSession').mockReturnValue(session)
    vi.spyOn(server,'serverAiJobs').mockResolvedValue([])
    const id=beginEditorJob('check','QA 校对作业','合成卷')
    updateEditorJob(id,'success','校对完成')
    const root=mount(TaskCenter,{props:{active:true},attachTo:document.body})
    try{
      await flushPromises()
      const catalog=root.get('.wb-catalog-card')
      expect(root.find('.wb-v3-task-head').exists()).toBe(false)
      expect(catalog.get('.wb-catalog-titlebar h1').text()).toBe('任务中心')
      expect(catalog.get('.wb-catalog-titlebar small').text()).toContain('共 1 项')
      expect(catalog.findAll('.wb-list-actions button').map(b=>b.text())).toEqual(['导入试卷','批改工作台','作答记录'])
      expect(catalog.get('thead th').text()).toBe('任务')
      expect(catalog.get('.wb-list-footer').text()).toContain('不自动重放')
      await root.get('[aria-label="搜索任务名称 / 范围 / 结果"]').setValue('QA 校对')
      expect(catalog.findAll('tbody tr')).toHaveLength(1)
      await root.get('[aria-label="任务来源"]').setValue('服务端')
      expect(catalog.findAll('tbody tr')).toHaveLength(0)
      await root.get('[aria-label="任务来源"]').setValue('本机会话')
      expect(catalog.findAll('tbody tr')).toHaveLength(1)
      await root.findAll('.wb-view-tabs button').find(b=>b.text()==='成功 1')!.trigger('click')
      expect(catalog.findAll('tbody tr')).toHaveLength(1)
      await catalog.get('tbody button').trigger('click')
      const detail=root.get('[aria-label="任务详情"]')
      expect(detail.get('.wb-panel-head b').text()).toBe('任务详情')
      expect(detail.text()).toContain('校对完成')
      await detail.get('[aria-label="关闭任务详情"]').trigger('click')
      expect(root.find('[aria-label="任务详情"]').exists()).toBe(false)
      await catalog.get('tbody button').trigger('click')
      await root.findAll('button').find(b=>b.text()==='打开原工作区')!.trigger('click')
      expect(root.emitted('returnEditor')).toHaveLength(1)
    }finally{root.unmount()}
  })
})
