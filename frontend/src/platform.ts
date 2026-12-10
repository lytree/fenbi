/**
 * 端能力开关。
 *
 * 讲解（单题 / 整套 PPT 分步播放）目前只在 Server 端编辑器（`/web/`）提供：
 * 讲稿在编辑器里维护，播放也只在编辑器里预览。学习端（`/client/`，桌面端壳与
 * 远程学习页共用）在入口处标记一次，答案页、记录页和练习报告据此不再显示
 * 「讲解」「整套 PPT 讲解」入口；播放器代码与讲稿接口保持不变，需要时可原样打开。
 */
import { ref } from 'vue'

/** 当前页面是否是学习端（/client/）。默认 false = 编辑器。 */
export const clientEnd = ref(false)

export function markClientEnd(): void {
  clientEnd.value = true
}
