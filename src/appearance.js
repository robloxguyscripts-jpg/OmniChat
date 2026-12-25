// Accent, type size, motion, cursor spotlight and the sliding indicator pill.
export const ACCENTS = {
  silver: ['Monochrome Silver', '#C9CFDA', '201, 207, 218'],
  cobalt: ['Electric Cobalt', '#5B86FF', '91, 134, 255'],
  emerald: ['Emerald Mint', '#3DDC97', '61, 220, 151'],
  amber: ['Amber Gold', '#F2B544', '242, 181, 68'],
  crimson: ['Crimson', '#FF5A6E', '255, 90, 110'],
  violet: ['Violet', '#A87BFF', '168, 123, 255'],
  pink: ['Rose Pink', '#FF74C0', '255, 116, 192'],
  orange: ['Sunset Orange', '#FF8A4C', '255, 138, 76'],
  cyan: ['Ice Cyan', '#3FD0F0', '63, 208, 240'],
  lime: ['Lime', '#A6E35A', '166, 227, 90']
};

// Darkest to lightest: canvas, side panels, raised surfaces. All dark, since the
// text stays light.
export const BACKGROUNDS = {
  midnight: ['Midnight', '#090A0D', '#101217', '#161920'],
  black: ['Pure black', '#000000', '#08090B', '#111215'],
  graphite: ['Graphite', '#141414', '#1B1B1B', '#242424'],
  navy: ['Navy', '#0A0F1C', '#111829', '#1A2338'],
  forest: ['Forest', '#08100D', '#0E1915', '#16241F'],
  plum: ['Plum', '#100A14', '#19101F', '#24182C']
};

// An accent is a preset's name or an exact "#rrggbb" of the user's own.
export const HEX = /^#[0-9a-f]{6}$/i;
export const accentColour = (accent) => (HEX.test(accent) ? accent.toUpperCase() : (ACCENTS[accent] || ACCENTS.cobalt)[1]);
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ');

export function applyAppearance(prefs) {
  const root = document.documentElement;
  const hex = accentColour(prefs.accent);
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-rgb', channels(hex));
  const [, canvas, side, raised] = BACKGROUNDS[prefs.background] || BACKGROUNDS.midnight;
  root.style.setProperty('--canvas', canvas);
  root.style.setProperty('--side', side);
  root.style.setProperty('--raised', raised);
  root.style.setProperty('--chat-size', `${prefs.fontSize}px`);
  // Higher speed means shorter durations.
  root.style.setProperty('--t', String(1 / prefs.speed));
  root.classList.toggle('reduce-motion', prefs.reduceMotion);
}

export function slidePill(container) {
  const active = container.querySelector('button.active');
  const thumb = container.querySelector('.thumb');
  if (!active || !thumb) return;
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
}

export function selectSegment(container, button) {
  container.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b === button);
    b.setAttribute('aria-selected', String(b === button));
  });
  slidePill(container);
}

export function initSpotlight() {
  let frame = 0;
  document.addEventListener('pointermove', (event) => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const target = event.target.closest?.('.spot, .btn, .suggestions button, .code-block');
      if (!target) return;
      const box = target.getBoundingClientRect();
      target.style.setProperty('--mouse-x', `${event.clientX - box.left}px`);
      target.style.setProperty('--mouse-y', `${event.clientY - box.top}px`);
    });
  });
}
