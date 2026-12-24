/**
 * 非编辑学习端使用的 API 集合。
 *
 * 现阶段与编辑器共享 `/v1` 适配器和请求实现；这里显式列出学习能力，避免页面
 * 为了作答、记录和复习去调用发布、导入、删除等编辑方法。
 */
import { api, serverMode } from './api'
import { serverRecord } from './server-api'
import { loadServerSession } from './server-api'

export const clientApi = {
  sets: api.sets,
  /**
   * 套卷列表次序：账号级的列表偏好，不是内容写入，所以跟着学习端接口一起放这里，
   * 编辑器侧栏拖一次就写一次。
   */
  setsOrder: api.setsOrder,
  paper: api.paper,
  records: api.records,
  record: api.record,
  recordByGid: async (gid: string) => {
    const session = loadServerSession()
    if (!session) throw new Error('当前没有登录会话')
    return serverRecord(session, gid)
  },
  favorites: api.favorites,
  reviewEvents: api.reviewEvents,
  reviewPreferences: api.reviewPreferences,
  reviewPreferencesSave: api.reviewPreferencesSave,
  syncPush: api.syncPush,
  recordSave: api.recordSave,
  note: api.note,
  lessonScript: api.lessonScript,
  lessonScriptByGid: api.lessonScriptByGid,
  imgUrl: api.imgUrl,
}

export { serverMode }
