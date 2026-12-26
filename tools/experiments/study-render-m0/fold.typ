#let rows = json("fold-rows.json")
#set document(title: "M0 合成 A4 对折排版原型", author: "QBank")
#set page(paper: "a4", margin: 18mm,
  background: place(center + horizon, line(angle: 90deg, length: 261mm, stroke: (paint: luma(190), thickness: 0.5pt, dash: "dashed"))),
  header: align(center, text(size: 9pt)[M0 对折样本 · 100% 实际尺寸 · 折线 105 mm]),
  footer: context align(center, text(size: 9pt)[#counter(page).get().first() / #counter(page).final().first()])
)
#set text(font:"Noto Sans SC", size: 10.5pt, lang: "zh")
#set par(leading: 0.62em)
#for row in rows {
  block(width: 100%, breakable: false, below: 4mm)[
    #grid(columns: (1fr, 1fr), column-gutter: 16mm,
      align: top,
      block(width: 100%)[
        #text(weight: "bold")[#row.leftId]
        #par(row.left)
      ],
      block(width: 100%)[
        #text(weight: "bold")[#row.rightId]
        #par(row.right)
      ])
    #v(2mm)
    #line(length: 100%, stroke: 0.4pt + luma(180))
  ]
}
