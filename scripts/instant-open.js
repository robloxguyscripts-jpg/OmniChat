'use strict';

// The portable exe unpacks itself on every launch, even when OmniChat is already
// running in the tray. This adds a first step to electron-builder's launcher: if
// the same version is running, start that copy (it only brings its window
// forward and exits) and unpack nothing. Runs before each build.
const fs = require('node:fs');
const path = require('node:path');

const ANCHOR = '!insertmacro check64BitAndSetRegView';
// The version is in the file name, so an update is never sent back to the old copy.
const STEP = `
  ; OmniChat: open the running copy instantly
  \${StdUtils.GetAllParameters} $R0 0
  StrCmp $R0 "" 0 unpack
  IfFileExists "$APPDATA\\omnichat\\running-\${VERSION}.txt" 0 unpack
  FileOpen $1 "$APPDATA\\omnichat\\running-\${VERSION}.txt" r
  FileReadUTF16LE $1 $2
  FileClose $1
  IfFileExists "$2" 0 unpack
  ClearErrors
  FileOpen $1 "$2" a
  IfErrors running ; a running program cannot be opened for writing
  FileClose $1
  Goto unpack
  running:
    Exec '"$2"'
    Quit
  unpack:`;

exports.default = async function instantOpen() {
  await require('./fetch-python')();
  const file = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'portable.nsi');
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('OmniChat:')) return;
  if (!text.includes(ANCHOR)) throw new Error('electron-builder changed its portable launcher; update scripts/instant-open.js');
  fs.writeFileSync(file, text.replace(ANCHOR, () => ANCHOR + STEP));
};
