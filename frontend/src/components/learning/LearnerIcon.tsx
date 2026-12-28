/**
 * Learning-only line icons. Each action remains the original native button;
 * its concise aria-label/title and hidden label keep keyboard and screen-reader
 * semantics unchanged while the familiar symbol occupies the original slot.
 */
const paths = {
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  play: 'M8 4l13 8-13 8z',
  clock: 'M12 3a9 9 0 100 18 9 9 0 000-18M12 6v6l4 3',
  folder: 'M3 5h7l3 3h8v12H3z',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list: 'M7 5h14M7 12h14M7 19h14M3 5h.2M3 12h.2M3 19h.2',
  gear: 'M12 3v3M12 18v3M3 12h3M18 12h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2M12 7a5 5 0 100 10 5 5 0 000-10z',
  split: 'M3 4h18v16H3zM11 4v16',
  stack: 'M3 4h18v16H3zM3 11h18',
  expand: 'M4 9V4h5m6 0h5v5M20 15v5h-5m-6 0H4v-5',
  pin: 'M9 3h7v6l4 5H5l4-5zM12 14v8',
  star: 'M12 3l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  pen: 'M4 20l2-6L17 3l4 4L10 18zM15 5l4 4',
  redo: 'M16 6l5 5-5 5M21 11H9q-6 0-6 7',
  check: 'M4 12l5 5L20 6',
  close: 'M6 6l12 12M18 6L6 18',
  sync: 'M20 8l-4-4M20 8h-6M4 8q4-8 12-4M4 16l4 4M4 16h6m10 0q-4 8-12 4',
  note: 'M5 3h14v18H5zM8 8h8M8 12h8M8 16h5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  eye: 'M2 12q10-16 20 0-10 16-20 0zM12 9a3 3 0 100 6 3 3 0 000-6',
  filter: 'M3 4h18l-7 9v6l-4 2v-8z',
  more: 'M4 12h1M11 12h1M18 12h1',
  book: 'M12 5l-8-2v16l8 2 8-2V3l-8 2v16',
  down: 'M5 9l7 7 7-7',
  up: 'M5 15l7-7 7 7',
  trash: 'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7M14 10v7',
} as const
export type LearnerIconName = keyof typeof paths
export const LearnerGlyph = ({ name }: { name: LearnerIconName }) => (
  <svg class="learner-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[name]}/>
  </svg>
)
export const LearnerIconLabel = ({ name, label }: { name: LearnerIconName; label: string }) => (
  <><LearnerGlyph name={name}/><span class="learner-icon-label">{label}</span></>
)
