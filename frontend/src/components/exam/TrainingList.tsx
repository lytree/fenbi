import { openLearningCalc, openLearningReciteDirectory } from '../../features/learning/learning-shell'

// Retained only for old bookmarked recitation subject routes.
export const trainingTitles = {
 politics:'政治理论与背诵集',common:'常识判断',words:'言语词库',calc:'计算练习',
}
export default function TrainingList(){
 return <section class="learning-recite training-home-v2">
  <header class="ll-page-head"><div><h1>专项训练</h1><p>选择专项进行学习，记录与进度按工作集独立保存。</p></div></header>
  <nav class="training-v2-grid ll-paper-grid" aria-label="专项训练">
    <article class="training-v2-card ll-paper-card"><span class="training-v2-kind">内容学习</span><h2>背诵学习</h2><p>进入服务器工作集目录，按各工作集的分类和内容类型学习。</p><div class="training-v2-action ll-paper-actions"><button class="primary" onClick={()=>openLearningReciteDirectory()}>进入背诵学习</button></div></article>
    <article class="training-v2-card ll-paper-card"><span class="training-v2-kind">基础计算</span><h2>计算练习</h2><p>选择题型和题量，练习口算与基础计算能力。</p><div class="training-v2-action ll-paper-actions"><button class="primary" onClick={()=>openLearningCalc()}>开始计算练习</button></div></article>
  </nav>
 </section>
}
