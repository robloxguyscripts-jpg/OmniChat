// The update check, the banner that offers it, and the Update button.
import { $ } from './dom.js';

let app; // { toast, closeOverlays }

export async function checkForUpdate(manual) {
  try {
    const found = await window.omni?.checkUpdate();
    if (found?.error) throw new Error(found.error);
    if (!found?.version) {
      $('#updateBanner').classList.remove('show');
      $('#updateBtn').classList.remove('active');
      if (manual) app.toast('You have the latest version.');
      return;
    }
    const banner = $('#updateBanner');
    banner.querySelector('span').textContent = `OmniChat ${found.version} is available`;
    $('#updateBtn').classList.add('active');
    banner.classList.add('show');
    if (manual) app.closeOverlays();
  } catch (error) {
    console.warn('Update check failed', error);
    if (manual) app.toast('Could not reach GitHub to check for updates.');
  }
}

// Downloads the new build and restarts into it.
async function installUpdate() {
  const button = $('#updateBtn');
  if (button.disabled || !window.omni) return;
  const label = button.querySelector('span');
  button.disabled = true;
  label.textContent = 'Checking';
  const result = await window.omni.installUpdate();
  if (result?.status === 'restarting') {
    label.textContent = 'Restarting';
    return;
  }
  button.disabled = false;
  label.textContent = 'Update';
  if (result?.status === 'latest') app.toast('You have the latest version.');
  else if (result?.status === 'manual') window.open('https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest');
  else if (result?.status === 'error') app.toast(`Update failed: ${result.message}`);
}

export function initUpdates(hooks) {
  app = hooks;
  $('#updateBtn').addEventListener('click', installUpdate);
  $('[data-update]').addEventListener('click', installUpdate);
  window.omni?.onUpdateProgress((percent) => { $('#updateBtn span').textContent = `${percent}%`; });
  $('#updateLater').addEventListener('click', () => $('#updateBanner').classList.remove('show'));
}
