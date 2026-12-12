#let answer-mode-label(mode) = {
  if mode == "teacher" { "教师版" }
  else if mode == "practice" { "练习解析版" }
  else { "学生版" }
}

#let formula-image(node) = {
  let path = node.at("imagePath", default: none)
  if path != none {
    let em = node.at("heightEm", default: 0.7)
    let depth = node.at("depthEm", default: 0.2)
    let width = node.at("widthEm", default: 1.0)
    box(
      baseline: -depth * 10.5pt,
      image(path, height: em * 10.5pt, width: width * 10.5pt),
    )
  } else {
    box[#node.tex]
  }
}

#let render-inline(nodes) = {
  for node in nodes {
    let kind = node.at("type", default: "text")
    if kind == "text" { node.text }
    else if kind == "break" { linebreak() }
    else if kind == "strong" { strong(render-inline(node.children)) }
    else if kind == "emphasis" { emph(render-inline(node.children)) }
    else if kind == "strike" { strike(render-inline(node.children)) }
    else if kind == "code" { raw(node.text) }
    else if kind == "formula" {
      if node.at("display", default: false) {
        align(center)[#formula-image(node)]
      } else { formula-image(node) }
    }
    else if kind == "link" { render-inline(node.children) }
    else if kind == "image" {
      layout(size => {
        let original = measure(image(node.path))
        let scale = calc.min(1.0, size.width / original.width, 9cm / original.height)
        image(node.path, width: scale * original.width)
      })
    } else if kind == "missing-image" {
      box(fill: rgb("#f2f3f5"), inset: 6pt, radius: 3pt)[图片未导入：#node.text]
    }
  }
}

#let render-blocks(blocks) = {
  for node in blocks {
    let kind = node.at("type", default: "paragraph")
    if kind == "paragraph" {
      par(justify: true, spacing: 5pt)[#render-inline(node.children)]
    } else if kind == "heading" {
      let level = node.at("level", default: 2)
      heading(level: level)[#render-inline(node.children)]
    } else if kind == "list" {
      if node.ordered {
        enum(start: node.at("start", default: 1), ..node.items.map(item => enum.item(render-blocks(item))))
      } else {
        list(..node.items.map(item => list.item(render-blocks(item))))
      }
    } else if kind == "quote" {
      block(
        width: 100%,
        inset: (left: 10pt, right: 8pt, top: 5pt, bottom: 5pt),
        stroke: (left: 2pt + rgb("#8a94a6")),
        fill: rgb("#f7f8fa"),
      )[#render-blocks(node.children)]
    } else if kind == "table" {
      let rows = node.rows
      if rows.len() > 0 {
        table(
          columns: rows.first().len(),
          stroke: 0.5pt + rgb("#b9c0cc"),
          inset: 5pt,
          fill: (_, y) => if y == 0 { rgb("#eef1f5") } else { none },
          align: (x, _) => {
            let values = node.at("align", default: ())
            let value = if x < values.len() { values.at(x) } else { "left" }
            if value == "center" { center } else if value == "right" { right } else { left }
          },
          ..rows.map(row => row.map(cell => table.cell(render-blocks(cell)))).flatten(),
        )
      }
    } else if kind == "code" {
      block(width: 100%, fill: rgb("#f5f6f8"), inset: 7pt, radius: 3pt)[#raw(node.text)]
    } else if kind == "image" or kind == "missing-image" {
      align(center, render-inline((node,)))
    } else if kind == "divider" {
      line(length: 100%, stroke: 0.5pt + rgb("#c8ced8"))
    } else if kind == "text" {
      par[#node.text]
    }
  }
}

#let answer-lines(count, kind) = {
  let n = calc.max(1, calc.min(40, count))
  if kind == "grid" {
    grid(columns: (1fr,) * 4, gutter: 6pt, ..range(n * 4).map(_ => box(height: 18pt, stroke: 0.4pt + rgb("#c8ced8"))))
  } else {
    for _ in range(n) {
      box(width: 100%, height: 20pt, stroke: (bottom: 0.4pt + rgb("#b9c0cc")))
      v(4pt)
    }
  }
}

#let response-area(question) = {
  let response = question.at("response", default: none)
  let kind = question.type
  if kind in ("single", "multi", "uncertain", "truefalse", "judge") {
    if question.options.len() > 0 {
      let columns = if question.options.len() <= 4 { calc.min(question.options.len(), 4) } else { 2 }
      grid(
        columns: (1fr,) * columns,
        row-gutter: 5pt,
        column-gutter: 12pt,
        ..question.options.enumerate().map(((i, option)) => {
          let letter = if kind in ("judge", "truefalse") { if i == 0 { "√" } else { "×" } } else { str.from-unicode(65 + i) }
          [#letter. #for paragraph in option { render-inline(paragraph.children) }]
        }),
      )
    }
  } else if kind == "match" {
    let lefts = if response != none { response.at("lefts", default: ()) } else { () }
    let rights = if response != none { response.at("rights", default: ()) } else { () }
    table(columns: (1fr, 24pt, 1fr), stroke: none, inset: 4pt,
      ..range(calc.max(lefts.len(), rights.len())).map(i => {
        let left = if i < lefts.len() { lefts.at(i).text } else { "" }
        let right = if i < rights.len() { rights.at(i).text } else { "" }
        ([#left], [—], [#right])
      }).flatten())
  } else if kind == "order" {
    let fragments = if response != none { response.at("fragments", default: ()) } else { () }
    grid(columns: (1fr,), row-gutter: 5pt, ..fragments.enumerate().map(((i, item)) => [
      #box(width: 22pt)[#str(i + 1). ] #item.text
    ]))
  } else if kind == "fill" or kind == "number" {
    let count = if response != none { response.at("expectedCount", default: 1) } else { 1 }
    answer-lines(count, "line")
  } else if kind == "subjective" or kind == "essay" or kind == "writing" {
    let lines = if response != none { response.at("lines", default: 8) } else { 8 }
    answer-lines(lines, "line")
  }
}

#let paper-document(data) = {
  set document(title: data.title, author: "QBank")
  set page(
    paper: "a4",
    margin: (top: 18mm, bottom: 18mm, left: 18mm, right: 18mm),
    header: context {
      if counter(page).get().first() > 1 {
        set text(size: 8.5pt, fill: rgb("#687386"))
        [#data.title · #answer-mode-label(data.answerMode)]
        line(length: 100%, stroke: 0.4pt + rgb("#d5dae2"))
      }
    },
    footer: context {
      set text(size: 8.5pt, fill: rgb("#687386"))
      align(center)[第 #counter(page).get().first() 页 / 共 #counter(page).final().first() 页]
    },
  )
  set text(font: "Noto Sans SC", size: 10.5pt, lang: "zh")
  set par(leading: 0.62em)
  show heading: it => block(above: 12pt, below: 7pt)[
    #set text(size: if it.level == 1 { 15pt } else { 12pt }, weight: "bold")
    #it.body
  ]

  align(center)[
    #text(size: 20pt, weight: "bold")[#data.title]
    #v(5pt)
    #text(size: 10pt, fill: rgb("#596579"))[
      时长 #data.durationMinutes 分钟　满分 #data.totalScore 分　#answer-mode-label(data.answerMode)
    ]
  ]
  if data.description != "" {
    block(width: 100%, fill: rgb("#f6f7f9"), inset: 8pt, radius: 3pt)[#data.description]
  }
  v(6pt)

  for question in data.questions {
    block(above: 12pt, below: 4pt, breakable: false, sticky: true)[
      #text(weight: "bold")[#question.number.]
      #h(6pt)
      #if question.score > 0 { text(size: 9pt, fill: rgb("#687386"))[（#question.score 分）] }
    ]
    pad(left: 26pt, right: 2pt)[
      #render-blocks(question.blocks)
      #response-area(question)
      #if data.answerMode != "student" {
        let sections = (
          ("参考答案", question.answerBlocks),
          ("解析", question.analysisBlocks),
          ("评分要点", question.gradingBlocks),
        ).filter(section => section.last().len() > 0)
        if sections.len() > 0 {
          block(width: 100%, fill: rgb("#eef6ef"), inset: 7pt, radius: 3pt, above: 6pt)[
            #for (label, nodes) in sections {
              block(sticky: true, below: 3pt)[#text(weight: "bold", size: 9.5pt)[#label]]
              render-blocks(nodes)
            }
          ]
        }
      }
      #v(8pt)
    ]
  }
}

