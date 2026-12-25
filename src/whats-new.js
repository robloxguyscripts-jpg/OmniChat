// Once, on the first start of a new version: that release's notes from GitHub.
import { renderMarkdown } from './markdown.js';

const RELEASE = 'https://api.github.com/repos/robloxguyscripts-jpg/OmniChat/releases/tags/v';
// Read before anything is saved: a new install has no changes to be told about.
const returning = Object.keys(localStorage).some((key) => key.startsWith('omnichat.'));

export async function showWhatsNew(prefs, persist, used = returning) {
  const version = await window.omni?.version();
  if (!version || prefs.seenVersion === version) return;
  const seen = () => {
    prefs.seenVersion = version;
    persist();
  };
  if (!used) return seen();
  let notes;
  try {
    const response = await fetch(`${RELEASE}${version}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return; // not published, or offline: asked again next start
    notes = String((await response.json()).body || '');
  } catch {
    return;
  }
  // Downloads and checksums belong on the release page.
  notes = notes.split(/\r?\n\s*(?:\*\*Getting it\*\*|SHA-256)/)[0].trim();
  if (!notes) return;
  document.querySelector('#newsVersion').textContent = version;
  document.querySelector('#newsBody').innerHTML = renderMarkdown(notes);
  document.querySelector('#newsOverlay').classList.add('open');
  seen();
}

const close = () => document.querySelector('#newsOverlay').classList.remove('open');
document.querySelector('#newsClose').addEventListener('click', close);
document.querySelector('#newsOkay').addEventListener('click', close);
