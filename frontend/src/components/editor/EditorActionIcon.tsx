import { Fragment, h, type VNode } from 'vue'
/** Presentation-only editor symbols, using currentColor and native button semantics.
 * No second UI toolkit, icon font or runtime dependency. */
const paths = {
  eraser:'M3 14L14 3l7 7-11 11H8zM8 9l7 7M9 21h12',
  trash:'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  undo:'M9 5l-6 6 6 6M3 11h12q6 0 6 8',
  redo:'M15 5l6 6-6 6m6-6H9q-6 0-6 8',
  back:'M15 5l-7 7 7 7', next:'M9 5l7 7-7 7',
  expand:'M4 9V4h5m6 0h5v5M20 15v5h-5m-6 0H4v-5',
  collapse:'M9 5v14M15 8l-4 4 4 4',
  down:'M5 9l7 7 7-7', right:'M9 5l7 7-7 7',
  more:'M4 12h1M11.5 12h1M19 12h1',
  close:'M6 6l12 12M18 6L6 18', check:'M4 12l5 5L20 6',
  eye:'M2 12q10-15 20 0-10 15-20 0zM12 9a3 3 0 100 6 3 3 0 000-6',
  pen:'M4 20l2-6L17 3l4 4L10 18zM15 5l4 4',
  gear:'M12 3v3m0 12v3M3 12h3m12 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2M12 7a5 5 0 100 10 5 5 0 000-10',
  sun:'M12 3v3m0 12v3M3 12h3m12 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2M12 7a5 5 0 100 10 5 5 0 000-10',
  moon:'M20.5 16A9 9 0 018 3.5a9.2 9.2 0 1012.5 12.5z',
  folder:'M3 5h7l3 3h8v12H3z', list:'M7 5h14M7 12h14M7 19h14M3 5h.2M3 12h.2M3 19h.2',
  link:'M10 7l4-4a4 4 0 015 5l-4 4m-5 0l-4 4a4 4 0 005 5l4-4M8 16l8-8',
  book:'M12 5L4 3v16l8 2 8-2V3l-8 2v16',
  board:'M3 4h18v14H3zM12 18v4m-4 0h8',
  external:'M13 4h7v7M20 4l-9 9M10 4H4v16h16v-6',
  filter:'M3 4h18l-7 9v6l-4 2v-8z',
  sync:'M20 8l-4-4M20 8h-6M4 8q4-8 12-4M4 16l4 4M4 16h6m10 0q-4 8-12 4',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  upload:'M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5',
  plus:'M12 4v16M4 12h16',
} as const

export type EditorIconName = keyof typeof paths
export function editorIcon(name: EditorIconName): VNode {
  return h('svg',{class:'ed-action-icon','aria-hidden':'true',viewBox:'0 0 24 24',fill:'none',
    stroke:'currentColor','stroke-width':name==='more'?2.6:1.7,'stroke-linecap':'round','stroke-linejoin':'round'},
    [h('path',{d:paths[name]})])
}
export function editorIconLabel(name: EditorIconName, label: string): VNode {
  return h(Fragment,null,[editorIcon(name),h('span',{class:'ed-visually-hidden'},label)])
}
