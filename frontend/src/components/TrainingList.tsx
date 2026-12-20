import { openLearningCalc, openLearningRecite } from '../learning-shell'

export const trainingTitles = {
  politics: '政治理论与背诵集', common: '常识判断', words: '言语词库', calc: '计算练习',
}

const entries = [
  ['politics', '工作集、政治大纲、思维导图和问答卡片'],
  ['common', '按分类背诵常识卡片'],
  ['words', '查词释义，积累近义词和成语'],
  ['calc', '选择题型和题量，练习口算'],
] as const

export default function TrainingList() {
  const groups = [
    { title: '背诵学习', rows: entries.filter(([key]) => key !== 'calc') },
    { title: '基础计算', rows: entries.filter(([key]) => key === 'calc') },
  ]
  return (
    <section class="learning-recite">
      <header class="lrc-head"><h1>专项训练</h1></header>
      <nav class="training-list" aria-label="专项训练">
        {groups.map(({ title, rows }) => (
          <section key={title}>
            <h2>{title}</h2>
            {rows.map(([key, description]) => (
              <button key={key} onClick={() => key === 'calc' ? openLearningCalc() : openLearningRecite(key)}>
                <span><strong>{trainingTitles[key]}</strong><small>{description}</small></span>
                <span aria-hidden="true">进入</span>
              </button>
            ))}
          </section>
        ))}
      </nav>
    </section>
  )
}
