/** Small original vector icons for the three-group teaching bar. No third-party assets. */
export type StageIconName = 'menu'|'exit'|'browse'|'pen'|'highlight'|'erase'|'undo'|'board'|'more'|'prev'|'next'|'pages'|'catalog'|'blackout'
export default function LectureStageIcon(p: {name:StageIconName}) {
  const paths: Record<StageIconName,string> = {
    blackout:'M3 4h18v14H3zM4 20 20 4',
    menu:'M4 6h16M4 12h16M4 18h16',
    exit:'M10 4H5v16h5M10 12h10m-4-4 4 4-4 4',
    browse:'m5 3 14 9-7 1-3 7L5 3Z',
    pen:'m4 20 4-1 12-12-3-3L5 16l-1 4ZM15 6l3 3',
    highlight:'m4 17 4-1 11-11-3-3L5 13l-1 4ZM3 21h15',
    erase:'m4 14 9-10a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-8 8H8l-4-4a2 2 0 0 1 0-2ZM10 8l8 8',
    undo:'M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10',
    board:'M3 4h18v14H3zm5 9 7-6M9 22h6',
    more:'M5 12h.01M12 12h.01M19 12h.01',
    prev:'m15 5-7 7 7 7',next:'m9 5 7 7-7 7',
    pages:'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
    catalog:'M4 5h4m4 0h8M4 12h4m4 0h8M4 19h4m4 0h8',
  }
  return <svg class="awb-stage-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={p.name==='more'?3:1.8}
    stroke-linecap="round" stroke-linejoin="round"><path d={paths[p.name]}/></svg>
}
