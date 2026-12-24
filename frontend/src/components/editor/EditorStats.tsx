import { defineComponent } from 'vue'
import { serverMode } from '../../shared/api/api'
import { currentQuestions, focusQuestion, toast } from '../../store'
import { showHome } from '../../shared/ui/home-view'
import PaperStatsPane from './PaperStatsPane'
import { LocalStats } from '../records/LocalStats'

export default defineComponent({
  name: 'EditorStats',
  setup() {
    function locate(gid: string) {
      const index = currentQuestions().findIndex(q => q.serverGid === gid)
      if (index < 0) {
        toast('这道题不在当前打开的卷中，请先打开对应试卷', 'err')
        return
      }
      showHome.value = false
      focusQuestion(index)
    }
    return () => {
      return <section class="editor-stats">
        <h2>试卷情况统计</h2>
        <div class="editor-stats-body">
          {serverMode() ? <PaperStatsPane onLocate={locate} /> : <LocalStats />}
        </div>
      </section>
    }
  },
})
