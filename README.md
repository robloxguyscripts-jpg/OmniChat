# OmniChat

A desktop AI chat client for Windows, macOS and Linux, built with Electron. Start chatting with no API key through [Puter.js](https://developer.puter.com/), or add your own keys.

**Website:** [robloxguyscripts-jpg.github.io/OmniChat](https://robloxguyscripts-jpg.github.io/OmniChat/)

**Use Puter.js free credit:** sign in with a Puter account and chat with Claude, Gemini, GPT and Gemma models on its free allowance, with no API key. Heavier models use the credit up faster; [how sign-in works](#signing-in-with-puter).

You can also use Puter.js paid credits for more usage.

## Demo

[![OmniChat feature showcase](docs/showcase.gif)](https://cdn.jsdelivr.net/gh/robloxguyscripts-jpg/OmniChat@a5b8e53/docs/omnichat-showcase.mp4)

*30-second animated showcase (the real app, with sample replies). No sound: click for the [full-quality video](https://cdn.jsdelivr.net/gh/robloxguyscripts-jpg/OmniChat@a5b8e53/docs/omnichat-showcase.mp4).*

![OmniChat with the model menu open](docs/screenshot.png)

## Download

| System | File |
| --- | --- |
| Windows 10/11 (portable) | [OmniChat.exe](https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest/download/OmniChat.exe) |
| macOS, Apple silicon | [OmniChat-mac-arm64.dmg](https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest/download/OmniChat-mac-arm64.dmg) |
| Linux x86_64, any distribution | [OmniChat-linux-x86_64.AppImage](https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest/download/OmniChat-linux-x86_64.AppImage) |
| Linux, Debian and Ubuntu | [OmniChat-linux-amd64.deb](https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest/download/OmniChat-linux-amd64.deb) |

None of these are signed by a paid developer certificate.

- **Windows:** if SmartScreen blocks it, choose **More info**, then **Run anyway**.
- **macOS:** drag OmniChat to Applications and open it once. When macOS blocks it, go to **System Settings, Privacy & Security** and choose **Open Anyway**. If it says the app is damaged, run `xattr -cr /Applications/OmniChat.app`. Intel Macs are not supported.
- **Linux:** make the AppImage executable with `chmod +x OmniChat-linux-x86_64.AppImage`, then run it. On Wayland the global hotkey may not work.

The builds are made and launch-tested by [GitHub Actions](.github/workflows/build.yml).

## New in 2.0

- **Chat and Code modes**, with a workspace panel and editor links
- **Run Python, C, C++ and Java** inside the app
- **Ollama:** free models on your own computer, with the whole library to browse and download
- **Undo** what the AI did to your files
- **Project folders** with their own instructions and files
- **Highlight text anywhere** and ask about it
- **Scheduled prompts**
- **Safer API keys:** the app's page never holds them

## Features

### Models
- **Free, no API key:** Claude Sonnet 5.6 and Haiku 5.5, Gemini 3.8 Flash and 4 Argon, GPT-5.5 and Gemma 4 through Puter.js (User-Pays)
- **Add more models:** search Puter's full catalog with prices; expensive models are marked *(drains free credit fast)*
- **Bring your own keys:** Google Gemini, Claude, OpenAI, OpenRouter, Groq, or any OpenAI-compatible endpoint, including local servers
- **Ollama:** if it is running, its models appear in the model menu by themselves. No key, no credit limit, and the chat stays on your computer
- **Local models pick the right help:** a plain answer, a web search, your computer or your MCP tools. They write code when you ask for it or are talking about code, and mark a version number or price found on fewer than two pages as unconfirmed
- **Nothing to install:** **Set up** in the model browser downloads Ollama from its publisher (about 1.7 GB on Windows and Linux, 200 MB on macOS), checks its SHA-256 and runs it inside OmniChat. An Ollama you already installed is used instead. AMD graphics cards need the full Ollama install; Linux needs `zstd` to unpack it, and OmniChat shows the install command if it is missing
- **Download Ollama models in the app:** search every model on ollama.com/library, pick a size and watch it download. Community models can be downloaded by typing their full name
- **Check key and load models:** test a key before saving and pick models from the provider's own list
- **No endless spinner:** a waiting counter shows while a model is silent, a busy provider is retried once, and a stalled reply ends in a clear error
- **Clean replies:** thinking that a model writes into its answer as `<thought>` or `<think>` blocks is hidden
- **Command palette** (`Ctrl+K`): switch models and run any action from the keyboard
- **Retry with** another model on any reply; a failed reply offers a cheaper one
- **Rate limits with your own key:** OmniChat waits the time the provider asks for and carries on, and asks for several file writes or searches in one request
- **Requests that fit:** when a key or model refuses a request as too large, older parts of the chat are shortened and it is sent again

### Tools (MCP)
- **Works with every model,** including the free Puter ones: web search and page reading, files in a workspace folder (`Documents/OmniChat Workspace` unless you pick another), commands, opening apps
- **Quick:** a search stops waiting for slow engines and pages, a shell is kept ready for the next command, and a local model that repeats itself is stopped
- **Searches by itself** when a question needs current information, reads the top articles and answers with their links
- **Summarizes articles:** send a link to get the key points
- **Add MCP servers** in the usual `mcpServers` format (stdio servers); they start with the app, so the first message does not wait for them
- **Permissions:** Ask first (default), Auto, Full access, Read only (reads any file on the computer, changes nothing) or Off. Each file change is shown as a diff before you allow it
- Each command request carries a risk badge. For deletes, OmniChat lists the files that would go, with counts and sizes, and grades it **medium** (rebuildable, like `node_modules` or logs), **high** or **critical** (outside the workspace, the whole workspace, git history or over 100 files). It is a guide, so still read what you allow
- Deleting is allowed in every mode except Read only. In **Full access** it happens without asking. Formatting or wiping a drive is always refused
- **Undo:** OmniChat copies a file before the AI changes or deletes it, and the chat shows an **Undo** button. It covers file writes and delete commands of up to 100 MB or 2,000 files, and the last 50 changes. It does not cover files changed some other way by a command or an MCP server; the Allow window says when a delete has no undo

### Arena
- **Compare** two models side by side on one prompt
- **Vote** for the better answer and build your own model ranking

### Live Canvas
- Preview and edit HTML, CSS, JavaScript, SVG and Markdown beside the chat
- Desktop and mobile viewports, reload, copy and a resizable panel
- **Run Python, C, C++ and Java:** press **Run** on a code block and a command prompt or terminal window opens; **Open in Canvas** shows the raw output inside the app. Python comes with the app. Installed tools are used, and a missing compiler is offered as a one-time download (Zig for C and C++ about 90 MB, Java about 200 MB), checked against its SHA-256. The code runs on your computer, not in a sandbox, so each new piece asks first unless tools are on Full access
- **When a program fails:** a missing library is named in plain words, and **Ask the AI to fix it** sends the error back to be rewritten
- Output appears while the program runs, and you can **type input** for programs that ask for it. A run is stopped after 10 minutes
- The window, sidebar and Canvas size themselves to your screen
- Run HTML straight inside a code block with **Preview**

### Files, folders and voice
- Attach up to 6 files per message by paperclip, drag-and-drop or `Ctrl+V`
- **Images** (PNG, JPG, WebP) on models that can read them
- **PDF and Word** (.docx), plus text and code files
- **Folder chat:** share a project folder with a chat (build folders and likely secret files are skipped)
- **Voice input** with live audio bars and a microphone picker under Toolbox, App; if nothing is heard, the message names the silent microphone
- Character and token estimate as you type

### Chats
- Streaming replies you can stop, with Markdown, syntax highlighting and copy buttons
- **Chat mode** has its own greetings and starter cards, warmer replies and one-press follow-ups
- Edit and resend, regenerate, or branch a chat from any message
- Search inside messages and jump to the match
- Pin, rename, delete and export chats to Markdown

### Prompts and personas
- **Prompt library:** type `/` to insert a saved prompt
- **Personas:** Default, Concise, Senior Coder, Creative, or write your own. Close the box with ✕ and bring it back with **Personality**. Senior Coder is offered in Code mode
- Optional temperature setting

### Code mode and editors
- **Chat** and **Code** modes, switched in the title bar or with `Ctrl+Shift+E`. It starts in Chat, remembers your last one, and opening a project switches to Code
- **Workspace panel:** browse the folder, find or create files, edit several in tabs, run them, or ask the model about one
- Code a model writes to a file is shown in the app first, with **Apply** and **Decline**
- In Code mode, a Python, C, C++ or Java program you ask for opens and runs inside the app
- **Open in your editor:** VS Code, Cursor, Windsurf, VSCodium, Zed or IntelliJ IDEA, with all the tabs you have open
- **Link an editor:** files the model writes open there, and what you save there shows up in OmniChat
- Rename a file with the pen before saving it

### Appearance
- Ten accent colors, any exact color by picker or code, and six dark backgrounds
- Text and controls scale to your screen by themselves, or pick Auto, Small, Normal, Large or an exact size under Toolbox, App. The app opens maximized
- An animated title when you switch to Code mode
- Chat font size, animation speed and reduced motion
- Collapsible sidebar, and an up button that glides back to your earlier prompt

### Project folders and schedules
- **Projects:** group chats, and give each group its own instructions and files that go with every message. Pick one above the chat list
- **Scheduled prompts** (Toolbox, Schedule): for example a news summary every morning. Each runs once a day while OmniChat is open or in the tray (turn on **Keep running** under Toolbox, App), answers in a new chat and notifies you. A scheduled run can search and read the web but cannot change anything on your computer

### Desktop app
- **Ask about highlighted text:** select text in any app and press `Alt+Shift+Space` (`Option+Shift+Space` on macOS). OmniChat opens with it in the message box. macOS asks for Accessibility permission the first time. On Windows and macOS this copies the text, then puts your clipboard back. It may not work on Wayland
- Windows, macOS (Apple silicon) and Linux
- **Global hotkey:** `Alt+Space` on Windows, `Cmd+Space` on macOS and `Super+Space` on Linux opens OmniChat from anywhere. Where the system keeps that combination for itself (Spotlight on macOS, for example), use `Ctrl+Shift+Space` (`Cmd+Shift+Space` on macOS)
- **Shortcuts that follow updates:** each start creates or repairs a shortcut: Desktop and Start menu on Windows, Desktop on macOS, Desktop and app menu on Linux. On Windows an older copy never takes the shortcut from a newer one
- On macOS, use `Cmd` wherever this page says `Ctrl`
- Keep running in the tray (Windows and macOS), or pin the window on top. Closing the window offers **Minimize to tray** or **Quit**
- **Spotify player (Windows and macOS only, Linux is not supported):** while the Spotify app is open, a small player at the foot of the sidebar shows the cover, song and artist and lets you play, pause, skip and move within the song. Its three lines follow the music. No Spotify sign-in; macOS asks once for permission. Turn it off under Toolbox, App
- **Backup and restore** chats, prompts, rankings and preferences in one file, with API keys only if you choose
- **One-click updates:** the **Update** button downloads the new release from GitHub, checks its SHA-256 and restarts into it on Windows, macOS and Linux. The `.deb` install asks for your password. A copy that cannot replace itself, such as one run from the disk image, opens the releases page instead

## Quick start

To run from source you need [Git](https://git-scm.com/) and [Node.js](https://nodejs.org/) 22 or newer.

1. Clone the repository.

```powershell
git clone https://github.com/robloxguyscripts-jpg/OmniChat.git
cd OmniChat
```

2. Install dependencies.

```powershell
npm install
```

3. Run in development.

```powershell
npm start
```

There is no hot reload: close the window and run `npm start` again after editing.

4. Build for the system you are on (the Mac build needs a Mac). `npm run dist` makes the Windows exe; on macOS or Linux run `npx electron-builder` instead.

```powershell
npm run dist
```

The result is `dist/OmniChat.exe`. It is not code-signed, so Windows SmartScreen may warn you: choose **More info**, then **Run anyway**.

## Using it

### Signing in with Puter

If the Puter window does not work, click **Sign in with browser** in Settings. Sign in on puter.com in your own browser and allow OmniChat.

Puter.js uses a **User-Pays** model: the app has no API key of its own, and each person's usage counts against their own Puter account.

1. Pick a model under **Free (No Key Required)** and send a message.
2. A Puter window opens. Sign in or create an account there.
3. Send your message. The sign-in is saved for next time.

New accounts get a free usage allowance. Puter decides how large it is and how it renews, and heavier models use it up faster. If Google sign-in is refused inside the popup, use a Puter username and password. **Settings and API keys** has a sign-out button.

### Adding your own API keys

1. Open **Settings and API keys**, choose a provider tab and paste the key.
2. Click **Check key and load models**. If it connects, click the models you want, or type their IDs (comma separated).
3. Save. The models appear under **My API Keys**, and after adding a new key OmniChat switches to that provider.

**Local models** need nothing installed: choose **Download Ollama models** in the model menu, press **Set up**, then download a model. **Settings, Ollama** changes the address. For other local servers use **Custom**.

If a reply is slow, a counter shows how long OmniChat has been waiting; press **Stop** to switch to a lighter model.

### Shortcuts

| Keys | Action |
| --- | --- |
| `Alt+Space` (`Cmd+Space`, `Super+Space`) | Show or minimize OmniChat from anywhere |
| `Alt+Shift+Space` (`Option+Shift+Space`) | Ask about the highlighted text |
| `/` | Prompt library |
| `Ctrl+K` | Command and model palette |
| `Ctrl+N` | New chat |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+\` | Toggle Live Canvas |
| `Ctrl+V` | Paste a screenshot or file as an attachment |
| `Enter` / `Shift+Enter` | Send / new line |
| `Esc` | Close panels or stop the reply |

## Tech stack

Electron and electron-builder, plain HTML, CSS and JavaScript (no framework), Puter.js, [marked](https://github.com/markedjs/marked), [DOMPurify](https://github.com/cure53/DOMPurify), [highlight.js](https://github.com/highlightjs/highlight.js), [PDF.js](https://github.com/mozilla/pdf.js), [Mammoth](https://github.com/mwilliamson/mammoth.js), [Phosphor Icons](https://phosphoricons.com/), Inter and JetBrains Mono.

## Project structure

```text
OmniChat/
  main.js            window, loopback server, popups, permissions
  preload.js         window controls over IPC
  keys.js            holds API keys outside the page
  json-file.js       loads and saves the main process's files
  keyring.js         finds or installs a Linux keyring
  spotify.js         reads and controls the Spotify app
  workspace.js       files for the workspace panel
  window-size.js     fits the window and text to the screen
  updater.js         self-update for all platforms
  shortcuts.js       desktop and menu shortcuts
  agent.js           model tools, permissions and MCP
  websearch.js       searches and reads the web
  processes.js       runs commands and stops them
  vault.js           API key encryption
  runner.js          runs Python, C, C++ and Java
  webguard.js        keeps the web tools off the local network
  selection.js       reads highlighted text for the ask hotkey
  library.js         reads the model list on ollama.com
  local-models.js    sets up and runs Ollama for local models
  approve-preload.js the approval window's link to the app
  approve.html       the Allow or Deny window
  index.html         markup and Content Security Policy
  test/              app and launch tests run by GitHub Actions
  assets/icon.png
  docs/              website, screenshot and showcase
  src/
    app.js           chats, the thread and the sidebar
    reply.js         writes a reply, running the tools it asks for
    providers.js     streaming from every model provider
    tools.js         how models call tools
    local-model.js   extra rules that keep small models on track
    message-view.js  the markup of one message
    attachments.js   files, images and folders added to a message
    key-settings.js  the API key window
    catalog-window.js the window for adding models
    catalog.js       the Puter model list
    palette.js       the command palette
    drawer.js        the Customize panel
    canvas.js        Live Canvas
    markdown.js      rendering and sanitizing
    dom.js           small page helpers
    files.js         file type rules
    documents.js     PDF, Word and folder reading
    appearance.js    theming and motion
    store.js         localStorage persistence
    workspace.js     the workspace panel
    whats-new.js     what changed, shown after an update
    extras.js        the toolbox
    slash-menu.js    saved prompts after typing /
    backup.js        export and restore
    updates.js       the update check and button
    voice.js         recording and transcription
    projects.js      project folders
    schedule.js      when scheduled prompts are due
    ollama-library.js browse and download Ollama models
    spotify.js       the sidebar player
    beat.js          follows the music's beat
    puter-bridge.js  talks to Puter in its own frame
    puter.html       that frame
    puter-frame.js   the code inside it
    styles.css       all styles
    approve.js       the approval window
    preview.html     the Canvas preview page
```

## Privacy and limitations

- While a song plays, the Spotify player's lines follow this computer's sound. It is only measured on your computer, never saved or sent, and you can turn it off under Toolbox, App. On macOS it needs 14.2 or newer and your permission; without it the lines move on their own.
- On macOS the Spotify player fetches each song's cover from Spotify's image host. On Windows the cover comes from the system.
- Chats, projects, settings and API keys are stored on your computer, as are the copies kept for **Undo**.
- With a local model, your messages stay on your computer. Web search and other tools still use the internet if the model calls them.
- The app's page never holds your API keys, only a stand-in: the real key is added as a request leaves, and only to that provider.
- API keys are **encrypted** with Windows DPAPI, the macOS Keychain or the Linux keyring, and keys saved by an older version are encrypted on the first start. Linux without a keyring stores them as plain text. macOS may ask for Keychain access again after an update, because the builds are not signed with a developer certificate. The Puter.js script runs in a sandboxed frame on a separate origin, so it cannot read your chats or keys or use the tools. It still receives what you send to Puter models. Use keys with spending limits. On Linux without a keyring, OmniChat offers to install one.
- Prompts and attachments are sent to the provider that serves the selected model.
- Reply costs are estimates from text length and list prices, not Puter's billing.
- At startup the app asks GitHub for the latest release; you can turn that off under Toolbox, App.
- An internet connection is needed for Puter.js, icons and fonts, also when you use a local model.
- Voice input is transcribed through Puter, so it needs a connection and a Puter sign-in.
- The app serves its UI from `127.0.0.1:47615`; that port must be free.
- Early release: the UI was checked with a stubbed model and a local test endpoint. Live provider replies have not been verified by automated testing, so bug reports are welcome.

## License

[MIT](LICENSE). Third-party libraries keep their own licenses. Not affiliated with Puter or any model provider.
