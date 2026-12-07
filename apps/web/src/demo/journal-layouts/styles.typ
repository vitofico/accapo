// Independent journal layouts, with Accapo editorial branding.
#let serif = "Libertinus Serif"
#let sans = "Inter"
#let ink = rgb("1c140d")
#let orange = rgb("f0510e")
#let quiet = rgb("5d6871")
#let divider = rgb("b0b6ba")

#let modes = (
  "ieee-access": (
    width: 576pt, height: 782.929pt, margin: (left: 36pt, right: 36pt, top: 29pt, bottom: 33pt),
    accent: rgb("006797"), size: 9.4pt, leading: 2.65pt, gutter: 18pt,
    columns: 2, refs: "ieee", heading: "I.",
  ),
  sensors: (
    width: 595.276pt, height: 841.89pt, margin: (left: 76pt, right: 76pt, top: 48pt, bottom: 51pt),
    accent: rgb("337e80"), size: 10pt, leading: 3.3pt, gutter: 0pt,
    columns: 1, refs: "ieee", heading: "1.",
  ),
  "applied-energy": (
    width: 595.276pt, height: 793.701pt, margin: (left: 43pt, right: 41pt, top: 31pt, bottom: 37pt),
    accent: rgb("1b6c82"), size: 9.2pt, leading: 2.7pt, gutter: 16pt,
    columns: 2, refs: "elsevier-vancouver", heading: "1.",
  ),
  "scientific-reports": (
    width: 595.276pt, height: 782.362pt, margin: (left: 41pt, right: 41pt, top: 23pt, bottom: 37pt),
    accent: rgb("687981"), size: 9.4pt, leading: 2.75pt, gutter: 0pt,
    columns: 1, refs: "nature", heading: none,
  ),
)

#let rule(fill: divider, weight: .5pt) = line(length: 100%, stroke: weight + fill)
#let eyebrow(body, fill: quiet) = text(font: sans, size: 7.3pt, weight: "bold", tracking: .45pt, fill, body)
#let brand(size: 18pt) = box(inset: 0pt)[
  #box(width: size * 1.12, height: size * 1.12, fill: orange, radius: size * .21, baseline: 17%,
    align(center + horizon, text(font: serif, fill: white, weight: "bold", size: size * .77, [G])))
  #h(size * .23)#text(font: serif, size: size, weight: "bold", fill: ink, [Accapo])
]

#let masthead(style, settings) = {
  if style == "ieee-access" {
    brand(size: 19pt)
    h(1fr)
    eyebrow([ENGINEERING PREPRINT • TYPESETTING DEMO])
    v(3pt)
    rule(fill: settings.accent, weight: .6pt)
  } else if style == "sensors" {
    brand(size: 21pt)
    h(1fr)
    eyebrow([ENGINEERING PREPRINT])
    v(8pt)
    text(style: "italic", [Research Article])
  } else if style == "applied-energy" {
    align(center, eyebrow([GALLEY ENGINEERING PREPRINT]))
    v(2pt)
    block(width: 100%, inset: (x: 12pt, y: 9pt), fill: rgb("eef0f1"),
      grid(columns: (1fr, 1fr), align: (left + horizon, right + horizon),
        brand(size: 19pt), eyebrow([ENERGY SYSTEMS])))
    rule(fill: ink, weight: .9pt)
  } else {
    block(width: 100%, inset: (x: 10pt, y: 3pt), fill: settings.accent,
      align(right, eyebrow([ENGINEERING PREPRINT], fill: white)))
    v(14pt)
    brand(size: 27pt)
    v(6pt)
    rule()
  }
}

#let front(style, settings, title, authors, affiliation, abstract, keywords, highlights) = {
  set par(justify: false)
  masthead(style, settings)
  v(10pt)
  let byline = [
    #text(font: if style == "ieee-access" or style == "scientific-reports" { sans } else { serif },
      weight: "bold", size: 9.2pt, authors)
    #v(2pt)
    #text(size: 8.1pt, fill: quiet, affiliation)
  ]
  if style == "scientific-reports" {
    grid(columns: (101pt, 1fr), column-gutter: 12pt, align: top,
      [#eyebrow([RESEARCH ARTICLE], fill: rgb("a6431a"))
       #v(4pt)#text(size: 8pt, fill: quiet, [Simulation study])],
      [
        #text(font: sans, size: 22pt, weight: "bold", hyphenate: false, title)
        #v(6pt)
        #byline
        #v(7pt)
        #set par(justify: false, leading: 2.5pt)
        #text(font: sans, size: 8.8pt, weight: "bold", abstract)
        #v(5pt)
        #text(size: 8pt, [*Keywords:* #keywords.join([, ])])
      ],
    )
  } else {
    text(
      font: if style == "ieee-access" { sans } else { serif },
      size: if style == "ieee-access" { 22pt } else if style == "sensors" { 20pt } else { 16.5pt },
      fill: if style == "ieee-access" { settings.accent } else { ink },
      hyphenate: false,
      weight: if style == "applied-energy" { "regular" } else { "bold" },
      title,
    )
    v(5pt)
    byline
    v(10pt)
    if style == "applied-energy" {
      rule()
      grid(columns: (1fr,), align: left, [
        #eyebrow([HIGHLIGHTS])
        #v(3pt)
        #set list(spacing: 2pt)
        #for entry in highlights { list.item(entry) }
      ])
      v(4pt)
      rule()
      grid(columns: (138pt, 1fr), column-gutter: 18pt, align: top,
        [#eyebrow([ARTICLE INFO]) #v(4pt) *Keywords* #v(2pt) #keywords.join(linebreak())],
        [#eyebrow([ABSTRACT]) #v(4pt) #abstract],
      )
      v(5pt)
      rule()
    } else if style == "ieee-access" {
      block(inset: (left: 8pt), stroke: (left: 1.5pt + rgb("b4c9d3")))[
        #eyebrow([ABSTRACT], fill: settings.accent) #h(.45em)#abstract
        #v(6pt)
        #eyebrow([INDEX TERMS], fill: settings.accent) #h(.45em)#keywords.join([, ])
      ]
    } else {
      [*Abstract:* #abstract]
      v(5pt)
      [*Keywords:* #keywords.join([, ])]
      v(6pt)
      rule()
    }
  }
  v(9pt)
}

#let manuscript(style: "ieee-access", title: [], authors: [], affiliation: [], abstract: [], keywords: (), highlights: (), body) = {
  let settings = modes.at(style)
  let ieee = style == "ieee-access"
  let scientific = style == "scientific-reports"
  set document(title: title, author: ("Accapo demonstration",))
  set page(
    width: settings.width, height: settings.height, margin: settings.margin,
    header: context if counter(page).get().first() > 1 [
      #text(font: sans, size: 6.7pt, fill: quiet, [Accapo Engineering Preprint])
      #h(1fr)
      #text(size: 7pt, style: "italic", fill: quiet, [Heat pump demand flexibility])
      #v(2pt)#rule()
    ],
    header-ascent: 21%,
    footer: context [
      #rule(fill: settings.accent, weight: .45pt)
      #v(1pt)
      #text(font: sans, size: 6.7pt, fill: quiet, [Accapo · Original engineering demonstration])
      #h(1fr)
      #text(font: sans, size: 7pt, fill: ink, counter(page).display())
    ],
  )
  set text(font: serif, size: settings.size, fill: ink, lang: "en")
  set par(justify: true, leading: settings.leading, spacing: settings.leading + 3pt)
  set heading(numbering: settings.heading)
  show heading.where(level: 2): set heading(numbering: if ieee { (_, sub) => numbering("A.", sub) } else { settings.heading })
  show heading.where(level: 1): it => {
    set text(font: if ieee or scientific { sans } else { serif }, weight: "bold",
      size: if ieee { 8.75pt } else { 10.8pt }, fill: if ieee { settings.accent } else { ink })
    block(above: 8pt, below: 3.5pt, sticky: true, [
      #if it.numbering != none { counter(heading).display(it.numbering); h(.55em) }
      #if ieee { upper(it.body) } else { it.body }
    ])
  }
  show heading.where(level: 2): it => {
    set text(font: if scientific { sans } else { serif }, size: .94em, style: "italic", weight: "bold")
    block(above: 6pt, below: 3pt, sticky: true, [
      #if it.numbering != none { counter(heading).display(it.numbering); h(.45em) }
      #it.body
    ])
  }
  show figure.caption: set text(size: 8.05pt)
  show figure.caption: set par(justify: false)
  set figure(gap: 3pt, placement: none)
  show figure.where(kind: table): set figure(supplement: [Table])
  show figure.where(kind: table): set figure.caption(position: top)
  show figure.where(kind: image): set figure(supplement: if ieee { [Fig.] } else { [Figure] })
  set table(
    align: (left, center, center, center, center),
    stroke: none, inset: (x: 4pt, y: 4pt),
  )
  show table.cell: set text(size: 8pt)
  set math.equation(numbering: "(1)")
  front(style, settings, title, authors, affiliation, abstract, keywords, highlights)
  let article = [
    #body
    #bibliography("references.bib", style: settings.refs, title: [References])
  ]
  if settings.columns == 2 {
    columns(2, gutter: settings.gutter, article)
  } else if scientific {
    pad(left: 113pt, article)
  } else {
    article
  }
}
