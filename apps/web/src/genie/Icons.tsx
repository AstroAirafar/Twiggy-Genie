const paths = {
  mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6',
  sound:'M3 9h4l5-4v14l-5-4H3ZM16 9a4 4 0 0 1 0 6M19 5a10 10 0 0 1 0 14',
  stop:'M6 6h12v12H6Z',
  people:'M4 20v-1a6 6 0 0 1 12 0v1M6.5 7a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M17 4a3 3 0 0 1 0 6m0 3a6 6 0 0 1 4 6',
  send: 'M12 20V4M5 11l7-7 7 7',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  close: 'M5 5l14 14M19 5 5 19',
  plus: 'M12 5v14M5 12h14',
  history: 'M3 4v6h6M3.5 10a9 9 0 1 1 .8 7M12 7v5l3 2',
  bag: 'M5 8h14l2 13H3L5 8ZM8 9V6a4 4 0 0 1 8 0v3',
  refresh: 'M4 4v6h6M4 10a8 8 0 1 1 1 7',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  spice: 'M17 5q-4-1-6 5T3 18q8 4 15-4 4-5-1-9ZM17 5q0-3 4-3M12 8l6 4',
  leaf: 'M20 3C15 7 3 3 4 15c0 6 12 8 15-2q1-4 1-10ZM3 21l11-10',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2',
  ice: 'M7 12l5 10 5-10M6 12a3 3 0 0 1-1-5 7 7 0 0 1 14 0 3 3 0 0 1-1 5H6ZM9 16l5-4',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  swap: 'M4 8h16l-4-4M20 16H4l4 4',
  spark: 'M10 4Q10 13 2 13q8 0 8 9 0-9 8-9-8 0-8-9ZM19 2v6M16 5h6',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function BagArt() {
  return <svg width="145" height="118" viewBox="0 0 156 130" aria-hidden="true">
    <ellipse cx="79" cy="117" rx="55" ry="6" fill="#dee7da"/>
    <g stroke="#174b3b" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round">
      <path fill="#f9ad59" d="M40 46L50 34h56l10 12v65l-70 6-10-11z"/>
      <path fill="#71ae76" d="M58 55Q25 41 43 24q8-3 13 12-5-36 13-29 12 4 1 34 21-23 23-2L81 53z"/>
      <path fill="#ffcd77" d="M79 63Q98 11 113 14q16 3-12 49z"/>
      <path fill="none" d="m98 26 9 6m-16 5 9 6"/>
      <path fill="#ffe4a4" d="M38 44q43 9 80 0l4 68q-44 10-80 3z"/>
      <path fill="none" d="M62 59c0 27 36 27 36 0"/>
      <path stroke="#d65327" d="M130 26v15m-7-7h14M22 55v12m-6-6h12M29 14l5 7M14 29l9 3"/>
    </g>
  </svg>;
}
