/** Small original vector icons for the three-group teaching bar. No third-party assets. */
export type StageIconName = 'menu'|'exit'|'browse'|'pen'|'highlight'|'erase'|'undo'|'board'|'more'|'prev'|'next'|'pages'|'catalog'|'blackout'|'redo'|'trash'|'line'|'arrow'|'rectangle'|'ellipse'|'triangle'|'diamond'|'select'|'text'|'gear'|'close'|'copy'|'eye'|'eye-off'|'up'|'down'|'plus'|'save'|'download'|'spotlight'|'laser'|'magnifier'|'curtain'|'clock'|'fit'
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
    redo:'M15 5l5 5-5 5m5-5H10a5 5 0 0 0 0 10',
    trash:'M4 6h16M9 3h6M7 6l1 15h8l1-15M10 10v7m4-7v7',
    line:'M5 19 19 5',arrow:'M5 19 19 5m-7 0h7v7',
    rectangle:'M4 5h16v14H4z',ellipse:'M3 12a9 7 0 1 0 18 0 9 7 0 1 0-18 0',
    triangle:'M12 4 21 20H3z',diamond:'M12 3 21 12 12 21 3 12z',
    select:'M4 4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4M4 8V4',
    text:'M4 5h16M12 5v14m-4 0h8',
    gear:'M12 3v3m0 12v3M3 12h3m12 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10',
    close:'M6 6l12 12M18 6 6 18',copy:'M8 8h12v12H8zM4 16V4h12',
    eye:'M2 12q10-15 20 0-10 15-20 0zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6',
    'eye-off':'M3 4l18 16M5 8q-2 2-3 4 10 15 20 0-2-3-5-5',
    up:'M5 15l7-7 7 7',down:'M5 9l7 7 7-7',plus:'M12 4v16M4 12h16',
    save:'M4 4h13l3 3v13H4zM8 4v6h8V4m-8 16v-6h8v6',
    download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    spotlight:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18m0 4a5 5 0 1 0 0 10 5 5 0 1 0 0-10',
    laser:'M4 20 19 5m-2-2 4 4M6 12l2 2',magnifier:'M4 10a6 6 0 1 0 12 0 6 6 0 1 0-12 0m10 4 6 6',
    curtain:'M3 4h18v16H3zM3 11h18M6 14h12',clock:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l4 3',
    fit:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  }
  return <svg class="awb-stage-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={p.name==='more'?3:1.8}
    stroke-linecap="round" stroke-linejoin="round"><path d={paths[p.name]}/></svg>
}

/** Render text for names/assistive tech, with its visual slot reduced to the vector icon. */
export function StageAction(p: {name:StageIconName; label:string}) {
  return <><LectureStageIcon name={p.name}/><span class="awb-icon-label">{p.label}</span></>
}
