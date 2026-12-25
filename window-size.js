'use strict';

// Bigger screens get a bigger window: three quarters of the screen, never
// smaller than the usual size unless the screen itself is.
const pick = (room, usual) => Math.min(room, Math.max(usual, Math.round(room * 0.75)));
const minimum = (area) => [Math.min(880, area.width), Math.min(620, area.height)];

// Centred on the given screen's usable area.
function opening(area) {
  const width = pick(area.width, 1240);
  const height = pick(area.height, 820);
  return { width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) };
}

// A window too big for the screen it is now on is pulled inside it. One that
// fits is left alone, wherever and however large the user made it.
function inside(bounds, area) {
  if (bounds.width <= area.width && bounds.height <= area.height) return null;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  const clamp = (at, start, room, size) => Math.min(Math.max(at, start), start + room - size);
  return { width, height, x: clamp(bounds.x, area.x, area.width, width), y: clamp(bounds.y, area.y, area.height, height) };
}

// How large to draw the app: bigger on big screens, a little smaller on small
// ones, and never so large that a narrow window stops fitting.
function zoom(area, width = area.width) {
  const wanted = Math.max(0.85, Math.min(1.5, area.width / 1920, area.height / 1040));
  const fits = Math.max(Math.min(wanted, 1), width / 1100);
  return Math.round(Math.min(wanted, fits) * 20) / 20;
}

module.exports = { opening, inside, minimum, zoom };
