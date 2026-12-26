// M6 独立折页模板。输入必须先经服务端权限检查和受限模型投影；不接收用户 Typst 代码。
#let fold-column = 79mm
#let fold-body-limit = 244mm
#let fold-gap = 2mm

#let fold-render-block(b) = {
  if b.type == "text" {
    block(width: fold-column, above: 0pt, below: 0pt)[
      #par(justify: true)[#b.text]
    ]
  } else if b.type == "image" {
    // 仅受控工作目录内的内部相对路径；测量原尺寸后保持缩放比例。
    if b.path.match(regex("^assets/[a-f0-9]{64}[.](svg|png|jpg|webp)$")) == none {
      panic("无效的内部图片资源标识：" + b.id)
    }
    let intrinsic = measure(image(b.path))
    let ratio = calc.min(1.0, fold-column / intrinsic.width, (fold-body-limit - fold-gap) / intrinsic.height)
    if ratio * intrinsic.width < 5mm or ratio * intrinsic.height < 5mm {
      panic("不可辨认的图片：" + b.id)
    }
    block(width: fold-column, above: 0pt, below: 0pt)[
      #align(center, image(b.path, width: intrinsic.width * ratio))
    ]
  } else {
    panic("不支持的默写块：" + b.type)
  }
}

#let fold-render-side(blocks) = block(width: fold-column, above: 0pt, below: 0pt)[
  #for (i, b) in blocks.enumerate() {
    if i > 0 { v(fold-gap) }
    fold-render-block(b)
  }
]
#let fold-height(blocks) = measure(fold-render-side(blocks)).height

// 先在原始段落边界分割，单段高于整页时按实际文字换行测量最长前缀。
// clusters() 保证 Unicode 字素不被拆坏；二分是实测字体宽高，不按字数估算。
#let fold-split-side(blocks) = {
  let chunks = ()
  let current = ()
  for original in blocks {
    let pending = original
    while pending != none {
      let next = current + (pending,)
      if fold-height(next) <= fold-body-limit {
        current = next
        pending = none
      } else if current.len() > 0 {
        chunks.push(current)
        current = ()
      } else if pending.type == "text" {
        let glyphs = pending.text.clusters()
        let low = 1
        let high = glyphs.len()
        let best = 0
        while low <= high {
          let middle = calc.floor((low + high) / 2)
          let prefix = (type: "text", text: glyphs.slice(0, middle).join())
          if fold-height((prefix,)) <= fold-body-limit {
            best = middle
            low = middle + 1
          } else {
            high = middle - 1
          }
        }
        if best == 0 { panic("单个字素超过有效页高") }
        // 字母数字标识优先留在同一行；若是极长的连续单词，仍以字素拆分以保证前进。
        let split = best
        while split > 1 and split < glyphs.len() and glyphs.at(split - 1).match(regex("[A-Za-z0-9_]")) != none and glyphs.at(split).match(regex("[A-Za-z0-9_]")) != none {
          split -= 1
        }
        if split > 1 { best = split }
        chunks.push(((type: "text", text: glyphs.slice(0, best).join()),))
        pending = if best < glyphs.len() { (type: "text", text: glyphs.slice(best).join()) } else { none }
      } else {
        panic("缩放后的图片超过有效页高：" + pending.id)
      }
    }
  }
  if current.len() > 0 { chunks.push(current) }
  chunks
}

#let fold-row(number, part, count, left, right) = block(width: 100%, breakable: false, above: 0pt, below: 4mm)[
  #grid(columns: (1fr, 1fr), column-gutter: 16mm, align: top,
    block(width: 100%, above: 0pt, below: 0pt)[
      #text(weight: "bold")[#number 词面 #if count > 1 { [（第 #part/#count 段）] }]
      #v(1mm)
      #fold-render-side(left)
    ],
    block(width: 100%, above: 0pt, below: 0pt)[
      #text(weight: "bold")[#number 释义 #if count > 1 { [（第 #part/#count 段）] }]
      #v(1mm)
      #fold-render-side(right)
    ])
  #v(2mm)
  #line(length: 100%, stroke: 0.4pt + luma(180))
]

#let study-fold-document(data) = {
  set document(title: data.title, author: "QBank")
  set page(paper: "a4", margin: 18mm,
    background: place(center + horizon, line(angle: 90deg, length: 261mm,
      stroke: (paint: luma(190), thickness: 0.5pt, dash: "dashed"))),
    header: align(center, text(size: 9pt)[#data.title · 100% 实际尺寸 · 折线 105 mm]),
    footer: context align(center, text(size: 9pt)[#counter(page).get().first() / #counter(page).final().first()]))
  set text(font: "Noto Sans SC", size: 10.5pt, lang: "zh")
  set par(leading: 0.62em)
  context {
    for (i, row) in data.rows.enumerate() {
      let left = fold-split-side(row.left)
      let right = fold-split-side(row.right)
      let count = calc.max(1, left.len(), right.len())
      let number = str(i + 1)
      for j in range(count) {
        let l = left.at(j, default: ())
        let r = right.at(j, default: ())
        fold-row(number, j + 1, count, l, r)
      }
    }
  }
}
