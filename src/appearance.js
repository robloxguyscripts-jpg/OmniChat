// Accent, type size, motion, cursor spotlight and the sliding indicator pill.
export const ACCENTS = {
  silver: ['Monochrome Silver', '#C9CFDA', '201, 207, 218'],
  cobalt: ['Electric Cobalt', '#5B86FF', '91, 134, 255'],
  emerald: ['Emerald Mint', '#3DDC97', '61, 220, 151'],
  amber: ['Amber Gold', '#F2B544', '242, 181, 68'],
  crimson: ['Crimson', '#FF5A6E', '255, 90, 110']
};

export function applyAppearance(prefs) {
  const root = document.documentElement;
  const [, hex, rgb] = ACCENTS[prefs.accent] || ACCENTS.cobalt;
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-rgb', rgb);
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
