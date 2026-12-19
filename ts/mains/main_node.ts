/* eslint-disable @typescript-eslint/no-misused-promises */
/* eslint-disable no-void */
/* eslint-disable import/first */
/* eslint-disable import/order */
/* eslint-disable no-console */

import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  protocol as electronProtocol,
  ipcMain as ipc,
  ipcMain,
  IpcMainEvent,
  Menu,
  nativeTheme,
  safeStorage,
  screen,
  shell,
  systemPreferences,
} from 'electron';

import fs from 'fs';
import os from 'os';
import path, { join } from 'path';
import { platform as osPlatform } from 'process';
import url from 'url';
import { configDotenv } from 'dotenv';

import _, { isEmpty, isNumber, isFinite } from 'lodash';

import { addHandler } from '../node/global_errors';
import { setup as setupSpellChecker } from '../node/spell_check';

import electronLocalshortcut from 'electron-localshortcut';
import packageJson from '../../package.json';
import { startAppSuspensionBlocker, stopAppSuspensionBlocker } from '../node/power_saver_inhibitor';

configDotenv({ path: '.env' });

addHandler();

startAppSuspensionBlocker();

const getRealPath = (p: string) => fs.realpathSync(p);

// All of our polling is done from the renderer thread, so we need to set this flag
// to keep polling even if the renderer hidden/minimized.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Hardcoding appId to prevent build failures on release.
// const appUserModelId = packageJson.build.appId;
const appUserModelId = 'com.loki-project.messenger-desktop';
console.log('Set Windows Application User Model ID (AUMID)', {
  appUserModelId,
});
app.setAppUserModelId(appUserModelId);

// Keep a global reference of the window object, if you don't, the window will
//   be closed automatically when the JavaScript object is garbage collected.
let mainWindow: BrowserWindow | null = null;

function getMainWindow() {
  return mainWindow;
}

let readyForShutdown: boolean = false;

// Tray icon and related objects
let tray: any = null;

import { config } from '../node/config';

// Very important to put before the single instance check, since it is based on the
//   userData directory.
import { userConfig } from '../node/config/user_config';
import * as PasswordUtil from '../util/passwordUtils';
import {
  createDatabaseKey,
  DatabaseKeyUnavailableError,
  forgetDatabaseKey,
  getDatabaseKey,
  isDatabaseKeySealed,
  peekDatabaseKey,
  type DatabaseKeyDeps,
} from '../node/database_key';
import { askAfterDatabaseStartupError } from '../node/database_startup_error';
import { getAttachmentsPath } from '../shared/attachments/shared_attachments';
import {
  BackupError,
  backupDatabasePath,
  backupFailedForSpace,
  installBackup,
  readBackup,
  writeBackup,
  type BackupManifest,
} from '../node/backup';
import type {
  BackupChooseResult,
  BackupExportResult,
  BackupRestoreResult,
} from '../types/backupIpc';

const development = (config as any).environment === 'development';
const appInstance = config.util.getEnv('NODE_APP_INSTANCE') || 0;

// We generally want to pull in our own modules after this point, after the user
//   data directory has been set.
import { initAttachmentsChannel } from '../node/attachment_channel';

import * as updater from '../updater/index';

import { ephemeralConfig } from '../node/config/ephemeral_config';
import { createTemplate } from '../node/menu';
import { installPermissionsHandler } from '../node/permissions';
import { installFileHandler, installWebHandler } from '../node/protocol_filter';
import { sqlNode } from '../node/sql';
import * as sqlChannels from '../node/sql_channel';
import { createTrayIcon } from '../node/tray_icon';
import { windowMarkShouldQuit, windowShouldQuit } from '../node/window_state';
import { SettingsKey } from '../data/settings-key';

let appStartInitialSpellcheckSetting = true;

function openDevToolsTestIntegration() {
  return isTestIntegration() && !isEmpty(process.env.TEST_OPEN_DEV_TOOLS);
}

async function getSpellCheckSetting() {
  const json = sqlNode.getItemById(SettingsKey.spellCheckEnabled);
  // Default to `true` if setting doesn't exist yet
  if (!json) {
    return true;
  }

  return json.value;
}

function showWindow() {
  if (!mainWindow) {
    return;
  }

  // Using focus() instead of show() seems to be important on Windows when our window
  //   has been docked using Aero Snap/Snap Assist. A full .show() call here will cause
  //   the window to reposition:
  //   https://github.com/signalapp/Signal-Desktop/issues/1429
  if (mainWindow.isVisible()) {
    mainWindow.focus();
  } else {
    mainWindow.show();
  }

  // toggle the visibility of the show/hide tray icon menu entries
  if (tray) {
    tray.updateContextMenu();
  }
}

if (!process.mas) {
  console.log('making app single instance');
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // Don't allow second instance if we are in prod
    if (appInstance === 0) {
      console.log('quitting; we are the second instance');
      app.exit();
    }
  } else {
    app.on('second-instance', () => {
      // Someone tried to run a second instance, we should focus our window
      if (mainWindow) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }

        showWindow();
      }
      return true;
    });
  }
}

/**
 * Starts the crash reporter, which saves crashes to disk.
 * The dumps will be saved in the `userData/CrashPad/pending` directory.
 *
 *  The minidumps can be read using the `minidump_stackwalk` tool.
 * To get it, you can do those steps:
 * ```bash
 * git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git
 * cd depot_tools
 * mkdir breakpad && cd breakpad
 * ../fetch breakpad && cd src
 * ./configure && make
 * file src/processor/minidump_stackwalk
 * ./src/processor/minidump_stackwalk <path_to.dmp> <folder_any_symbols_you_have_optional>
 * ```
 * Electron publishes the symbols for electron itself (find your exact release on their github repository release page).
 * That's about it in terms of symbols.
 */
crashReporter.start({
  submitURL: '', // leave empty as we don't want to upload them, but only save them locally
  uploadToServer: false,
  compress: true,
});

const windowFromEphemeral = ephemeralConfig.get('window');
let windowConfig = windowFromEphemeral;

import { readFile } from 'fs-extra';
import { getAppRootPath } from '../node/getRootPath';
import { setLatestRelease } from '../node/latest_desktop_release';
import { isDevProd, isTestIntegration } from '../shared/env_vars';

import { isSessionLocaleSet, getCrowdinLocale } from '../util/i18n/shared';
import { loadLocalizedDictionary, pickAppLocale } from '../node/locale';
import { isCrowdinLocale } from '../localization';
import LIBSESSION_CONSTANTS from '../session/utils/libsession/libsession_constants';
import { isReleaseChannel } from '../updater/types';
import { canAutoUpdate, checkForUpdates } from '../updater/updater';
import { initializeMainProcessLogger } from '../util/logger/main_process_logging';

import * as log from '../util/logger/log';
import { DURATION } from '../session/constants';
import { getSimpleStringNoArgs, tr } from '../localization/localeTools';

import { logCrash } from '../node/crash/log_crash';
import { THEMES } from '../themes/constants/colors';

function prepareURL(pathSegments: Array<string>, moreKeys?: { theme: string }) {
  const urlObject: url.UrlObject = {
    pathname: join(...pathSegments),
    protocol: 'file:',
    slashes: true,
    query: {
      name: packageJson.productName,
      locale: getCrowdinLocale(),
      version: app.getVersion(),
      commitHash: config.get('commitHash'),
      giphyApiKey: config.get('giphyApiKey'),
      environment: (config as any).environment,
      node_version: process.versions.node,
      hostname: os.hostname(),
      appInstance: process.env.NODE_APP_INSTANCE,
      proxyUrl: process.env.HTTPS_PROXY || process.env.https_proxy,
      appStartInitialSpellcheckSetting,
      ...moreKeys,
    },
  };
  return url.format(urlObject);
}

function handleUrl(event: any, target: string) {
  event?.preventDefault();
  const { protocol } = url.parse(target);

  if (protocol === 'http:' || protocol === 'https:') {
    void shell.openExternal(target);
  }
}

function captureClicks(window: BrowserWindow | null) {
  window?.webContents.on('will-navigate', handleUrl);

  window?.webContents.setWindowOpenHandler(({ url: urlToOpen }) => {
    handleUrl(undefined, urlToOpen);
    return { action: 'deny' };
  });
}

function getDefaultWindowSize() {
  return {
    defaultWidth: 880,
    defaultHeight: openDevToolsTestIntegration() ? 1000 : 820, // the dev tools open at the bottom hide some stuff which should be visible
    minWidth: 880,
    minHeight: 600,
  };
}

function getWindowSize() {
  const screenSize = screen.getPrimaryDisplay().workAreaSize;
  const { minWidth, minHeight, defaultWidth, defaultHeight } = getDefaultWindowSize();
  // Ensure that the screen can fit within the default size
  const width = Math.min(defaultWidth, Math.max(minWidth, screenSize.width));
  const height = Math.min(defaultHeight, Math.max(minHeight, screenSize.height));

  return { width, height, minWidth, minHeight };
}

function isVisible(window: { x: number; y: number; width: number }, bounds: any) {
  const boundsX = _.get(bounds, 'x') || 0;
  const boundsY = _.get(bounds, 'y') || 0;
  const boundsWidth = _.get(bounds, 'width') || getDefaultWindowSize().defaultWidth;
  const boundsHeight = _.get(bounds, 'height') || getDefaultWindowSize().defaultHeight;
  const BOUNDS_BUFFER = 100;

  // requiring BOUNDS_BUFFER pixels on the left or right side

  const rightSideClearOfLeftBound = window.x + window.width >= boundsX + BOUNDS_BUFFER;
  const leftSideClearOfRightBound = window.x <= boundsX + boundsWidth - BOUNDS_BUFFER;

  // top can't be offscreen, and must show at least BOUNDS_BUFFER pixels at bottom
  const topClearOfUpperBound = window.y >= boundsY;
  const topClearOfLowerBound = window.y <= boundsY + boundsHeight - BOUNDS_BUFFER;

  return (
    rightSideClearOfLeftBound &&
    leftSideClearOfRightBound &&
    topClearOfUpperBound &&
    topClearOfLowerBound
  );
}

function getStartInTray() {
  const startInTray =
    process.argv.some(arg => arg === '--start-in-tray') || userConfig.get('startInTray');
  const usingTrayIcon = startInTray || process.argv.some(arg => arg === '--use-tray-icon');
  return { usingTrayIcon, startInTray };
}

async function createWindow() {
  const { minWidth, minHeight, width, height } = getWindowSize();
  windowConfig = windowConfig || {};
  const picked = {
    maximized: (windowConfig as any).maximized || false,
    autoHideMenuBar: (windowConfig as any).autoHideMenuBar || false,
    width: (windowConfig as any).width || width,
    height: (windowConfig as any).height || height,
    x: (windowConfig as any).x,
    y: (windowConfig as any).y,
  };

  if (isTestIntegration()) {
    const screenWidth =
      screen.getPrimaryDisplay().workAreaSize.width - getDefaultWindowSize().defaultWidth;
    const screenHeight =
      screen.getPrimaryDisplay().workAreaSize.height - getDefaultWindowSize().defaultHeight;

    picked.x = Math.floor(Math.random() * screenWidth);
    picked.y = Math.floor(Math.random() * screenHeight);
  }

  const windowOptions = {
    show: true,
    minWidth,
    minHeight,
    fullscreen: false as boolean | undefined,
    // Default theme is Classic Dark
    backgroundColor: THEMES.CLASSIC_DARK.COLOR1,
    webPreferences: {
      nodeIntegration: true,
      enableRemoteModule: true,
      nodeIntegrationInWorker: true,
      contextIsolation: false,
      preload: path.join(getAppRootPath(), 'preload.js'),
      nativeWindowOpen: true,
      spellcheck: await getSpellCheckSetting(),
      backgroundThrottling: false,
    },
    // only set icon for Linux, the executable one will be used by default for other platforms
    icon:
      (osPlatform === 'linux' && path.join(getAppRootPath(), 'images/session/session_icon.png')) ||
      undefined,
    ...picked,
  };

  if (!_.isNumber(windowOptions.width) || windowOptions.width < minWidth) {
    windowOptions.width = Math.max(minWidth, width);
  }
  if (!_.isNumber(windowOptions.height) || windowOptions.height < minHeight) {
    windowOptions.height = Math.max(minHeight, height);
  }
  if (!_.isBoolean(windowOptions.maximized)) {
    delete windowOptions.maximized;
  }
  if (!_.isBoolean(windowOptions.autoHideMenuBar)) {
    delete windowOptions.autoHideMenuBar;
  }

  const visibleOnAnyScreen = _.some(screen.getAllDisplays(), display => {
    if (!_.isNumber(windowOptions.x) || !_.isNumber(windowOptions.y)) {
      return false;
    }

    return isVisible(windowOptions, _.get(display, 'bounds'));
  });
  if (!visibleOnAnyScreen) {
    console.log('Location reset needed');
    delete windowOptions.x;
    delete windowOptions.y;
  }

  if (windowOptions.fullscreen === false) {
    delete windowOptions.fullscreen;
  }

  console.log(`Initializing BrowserWindow config: ${JSON.stringify(windowOptions)}`);

  // Create the browser window.
  mainWindow = new BrowserWindow(windowOptions);

  setupSpellChecker(mainWindow);

  const setWindowFocus = () => {
    if (!mainWindow) {
      return;
    }
    mainWindow.webContents.send('set-window-focus', mainWindow.isFocused());
  };
  mainWindow.on('focus', setWindowFocus);
  mainWindow.on('blur', setWindowFocus);
  mainWindow.once('ready-to-show', setWindowFocus);

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    // details.reason can be: 'crashed', 'killed', 'oom', etc.
    logCrash('renderer', details);
  });

  // This is a fallback in case we drop an event for some reason.
  global.setInterval(setWindowFocus, 5000);

  electronLocalshortcut.register(mainWindow, 'F5', () => {
    if (!mainWindow) {
      return;
    }
    mainWindow.reload();
  });
  electronLocalshortcut.register(mainWindow, 'CommandOrControl+R', () => {
    if (!mainWindow) {
      return;
    }
    mainWindow.reload();
  });
  const isWayland = Boolean(
    process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland'
  );

  function captureAndSaveWindowStats() {
    if (!mainWindow) {
      return;
    }

    const size = mainWindow.getSize();
    const position = mainWindow.getPosition();

    // so if we need to recreate the window, we have the most recent settings
    windowConfig = {
      maximized: mainWindow.isMaximized(),
      autoHideMenuBar: mainWindow.isMenuBarAutoHide(),
      width: size[0],
      height: size[1],
      // On Wayland, getPosition() returns 0,0 as it considers it manages our position
      x: isWayland ? undefined : position[0],
      y: isWayland ? undefined : position[1],
      fullscreen: false as boolean | undefined,
    };

    if (mainWindow.isFullScreen()) {
      // Only include this property if true, because when explicitly set to
      // false the fullscreen button will be disabled on osx
      (windowConfig as any).fullscreen = true;
    }

    console.log(`Updating BrowserWindow config: ${JSON.stringify(windowConfig)}`);
    ephemeralConfig.set('window', windowConfig);
  }

  const debouncedCaptureStats = _.debounce(captureAndSaveWindowStats, 500);
  mainWindow?.on('resize', debouncedCaptureStats);
  // Note: on wayland, 'move' is never called as wayland never tells us about the change
  mainWindow?.on('move', debouncedCaptureStats);

  mainWindow?.on('focus', () => {
    if (!mainWindow) {
      return;
    }
    mainWindow.flashFrame(false);
    if (passwordWindow) {
      passwordWindow.close();
      passwordWindow = null;
    }
  });

  const urlToLoad = prepareURL([getAppRootPath(), 'background.html']);

  await mainWindow?.loadURL(urlToLoad).catch(err => {
    console.error('Failed to load background.html:', err);
    mainWindow = null;
    app.quit();
    console.error('Closed app and mainWindow.');
  });
  if (openDevToolsTestIntegration()) {
    setTimeout(() => {
      mainWindow?.webContents.openDevTools({
        mode: 'bottom',
        activate: false,
      });
    }, 5000);
  }

  if (isDevProd() && !isTestIntegration()) {
    // Open the DevTools.
    mainWindow?.webContents.openDevTools({
      mode: 'bottom',
      activate: false,
    });
  }

  captureClicks(mainWindow);

  // Emitted when the window is about to be closed.
  // Note: We do most of our shutdown logic here because all windows are closed by
  //   Electron before the app quits.
  mainWindow?.on('close', async e => {
    console.log('close event', {
      readyForShutdown: mainWindow ? readyForShutdown : null,
      shouldQuit: windowShouldQuit(),
    });
    // If the application is terminating, just do the default
    if (mainWindow && readyForShutdown && windowShouldQuit()) {
      return;
    }

    // Prevent the shutdown
    e.preventDefault();
    mainWindow?.hide();

    // On Mac, or on other platforms when the tray icon is in use, the window
    // should be only hidden, not closed, when the user clicks the close button
    if (!windowShouldQuit() && (getStartInTray().usingTrayIcon || process.platform === 'darwin')) {
      // toggle the visibility of the show/hide tray icon menu entries
      if (tray) {
        tray.updateContextMenu();
      }

      return;
    }

    await requestShutdown();
    if (mainWindow) {
      readyForShutdown = true;
    }
    app.quit();
  });

  // Emitted when the window is closed.
  mainWindow?.on('closed', () => {
    // Dereference the window object, usually you would store windows
    // in an array if your app supports multi windows, this is the time
    // when you should delete the corresponding element.
    mainWindow = null;
  });
}

ipc.on('show-window', () => {
  showWindow();
});

ipc.on('set-release-from-file-server', (_event, releaseInfoFromFileServer) => {
  const [releaseVersion, releaseChannel] = releaseInfoFromFileServer;

  if (!releaseVersion || !releaseChannel || !isReleaseChannel(releaseChannel)) {
    console.error(
      `[updater] set-release-from-file-server: invalid release information, version=${releaseVersion} or channel=${releaseChannel}`
    );
    return;
  }

  setLatestRelease(releaseInfoFromFileServer);
});

let isReadyForUpdates = false;

async function readyForUpdates() {
  console.log('[updater] isReadyForUpdates', isReadyForUpdates);
  if (isReadyForUpdates) {
    return;
  }

  isReadyForUpdates = true;

  // Second, start checking for app updates
  try {
    // if the user disabled auto updates, this will actually not start the updater
    await updater.start(getMainWindow, userConfig, log);
  } catch (error) {
    (log || console).error(
      '[updater] Error starting update checks:',
      error && error.stack ? error.stack : error
    );
  }
}

ipc.once('ready-for-updates', readyForUpdates);

// NOTE fetchReleaseFromFSAndUpdateMain must be called at least once before checkForUpdates gets called
ipc.handle('force-update-check', async () => {
  try {
    if (!log) {
      throw new Error('Must provide logger!');
    }

    if (!isReadyForUpdates) {
      throw new Error('Not ready for updates');
    }

    const canUpdate = await canAutoUpdate();

    if (!canUpdate) {
      throw new Error('Cannot use auto update! See canAutoUpdate() for more info.');
    }

    const success = await checkForUpdates(getMainWindow, log, true);
    if (!success) {
      throw new Error('Failed to check for updates');
    }
    return true;
  } catch (error) {
    console.error('[updater] force-update-check', error && error.stack ? error.stack : error);
    return false;
  }
});

// Softer counterpart to 'force-update-check': triggered by the renderer when routine
// polling fetches a newer release from the file server. Unlike force-update-check it does
// not force a file server refetch and stays quiet (no throw/toast); it only re-prompts a
// user who dismissed a download when the new release is strictly newer than the one they
// dismissed. See checkForUpdates' triggeredByNewRelease argument.
ipc.handle('trigger-update-check', async () => {
  try {
    if (!log) {
      throw new Error('Must provide logger!');
    }

    if (!isReadyForUpdates) {
      log.info('[updater] trigger-update-check: not ready for updates yet, skipping');
      return false;
    }

    const canUpdate = await canAutoUpdate();
    if (!canUpdate) {
      log.info('[updater] trigger-update-check: cannot auto update, skipping');
      return false;
    }

    return await checkForUpdates(getMainWindow, log, false, true);
  } catch (error) {
    console.error('[updater] trigger-update-check', error && error.stack ? error.stack : error);
    return false;
  }
});

// Forcefully call readyForUpdates after 10 minutes.
// This ensures we start the updater.
const TEN_MINUTES = 10 * 60 * 1000;
setTimeout(readyForUpdates, TEN_MINUTES);

function openReleaseNotes() {
  void shell.openExternal(
    `https://github.com/session-foundation/session-desktop/releases/tag/v${app.getVersion()}`
  );
}

function openSupportPage() {
  void shell.openExternal('https://docs.oxen.io/products-built-on-oxen/session');
}

let passwordWindow: BrowserWindow | null = null;

async function showPasswordWindow() {
  if (passwordWindow) {
    passwordWindow.show();
    return;
  }
  const { minWidth, minHeight, width, height } = getWindowSize();
  const windowOptions = {
    show: true, // allow to start minimised in tray
    width,
    height,
    minWidth,
    minHeight,
    autoHideMenuBar: false,
    // Default theme is Classic Dark
    backgroundColor: THEMES.CLASSIC_DARK.COLOR1,
    webPreferences: {
      nodeIntegration: true,
      enableRemoteModule: true,
      nodeIntegrationInWorker: false,
      contextIsolation: false,

      // sandbox: true,
      preload: path.join(getAppRootPath(), 'password_preload.js'),
      nativeWindowOpen: true,
    },
    // don't setup icon, the executable one will be used by default
  };

  passwordWindow = new BrowserWindow(windowOptions);

  await passwordWindow.loadURL(prepareURL([getAppRootPath(), 'password.html'])).catch(e => {
    console.warn('failed to load password window.', e.message);
    passwordWindow = null;
    app.quit();
  });

  captureClicks(passwordWindow);

  passwordWindow?.on('close', () => {
    // When the password window is closed, quit the app if we don't have a main window
    // This can happen when the user manually closes the password window,
    // but also when the main window closes the password window after a successful login
    if (!mainWindow) {
      app.quit();
    }
  });

  passwordWindow?.on('closed', () => {
    passwordWindow = null;
  });
}

let aboutWindow: BrowserWindow | null;

async function showAbout() {
  if (aboutWindow) {
    aboutWindow.show();
    return;
  }

  if (!mainWindow) {
    console.info('about window needs mainwindow as parent');
    return;
  }

  const theme = getThemeFromDb();
  const options = {
    width: 550,
    height: 550,
    resizeable: true,
    title: tr('about'),
    autoHideMenuBar: true,
    backgroundColor: THEMES.CLASSIC_DARK.COLOR1,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      nodeIntegrationInWorker: false,
      contextIsolation: false,
      preload: path.join(getAppRootPath(), 'about_preload.js'),
      nativeWindowOpen: true,
    },
    parent: mainWindow,
  };

  aboutWindow = new BrowserWindow(options);

  captureClicks(aboutWindow);

  await aboutWindow.loadURL(prepareURL([getAppRootPath(), 'about.html'], { theme })).catch(e => {
    console.warn('failed to load about window.', e.message);
    aboutWindow = null;
  });

  aboutWindow.on('closed', () => {
    aboutWindow = null;
  });

  aboutWindow.once('ready-to-show', () => {
    aboutWindow?.setBackgroundColor(THEMES.CLASSIC_DARK.COLOR1);
  });

  // looks like sometimes ready-to-show is not fired by electron.
  // the fix mentioned here does not work neither: https://github.com/electron/electron/issues/7779.
  // But, just showing the aboutWindow right away works correctly, so just force it to be shown when just created.
  // It might take half a second to render it's content though.
  aboutWindow?.show();
}

async function saveDebugLog(_event: any) {
  ipc.emit('export-logs');
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
let ready = false;
app.on('ready', async () => {
  const userDataPath = getRealPath(app.getPath('userData'));
  const installPath = getRealPath(join(app.getAppPath(), '..', '..'));

  // Register signal handlers
  process.on('SIGINT', () => gracefulShutdown('SIGINT')); // Ctrl+C
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM')); // Termination request

  installFileHandler({
    protocol: electronProtocol,
    userDataPath,
    installPath,
    isWindows: process.platform === 'win32',
  });

  installWebHandler({
    protocol: electronProtocol,
  });

  installPermissionsHandler({ userConfig });

  await initializeMainProcessLogger(getMainWindow);
  console.log('app ready');
  console.log(`starting session-desktop version ${packageJson.version}`);
  console.log(
    `Libsession Commit Hash: ${LIBSESSION_CONSTANTS.LIBSESSION_UTIL_VERSION || 'Unknown'}`
  );
  console.log(
    `Libsession NodeJS Version/Hash: ${LIBSESSION_CONSTANTS.LIBSESSION_NODEJS_VERSION || 'Unknown'}/${LIBSESSION_CONSTANTS.LIBSESSION_NODEJS_COMMIT || 'Unknown'}`
  );

  if (!isSessionLocaleSet()) {
    const appLocale = getAppLocale();
    const loadedLocale = loadLocalizedDictionary({ appLocale });
    console.log(`appLocale is ${appLocale}`);
    console.log(`crowdin locale is ${loadedLocale.crowdinLocale}`);
  }

  // With an app password the password is the key, so the password window opens the database.
  const dbHasPassword = userConfig.get('dbHasPassword');
  if (dbHasPassword) {
    if (await openDatabaseWithLeftoverKey()) {
      await showMainWindow();
      return;
    }
    console.log('showing password window');
    await showPasswordWindow();
  } else {
    console.log('showing main window');
    await openDatabaseWithStoredKey();
  }
});

function databaseKeyDeps(): DatabaseKeyDeps {
  return { config: userConfig, sealer: safeStorage, platform: process.platform };
}

/**
 * With an app password no key is kept, so one that is still there was left by a stop in the middle
 * of `set-password`: removing the password stores a key before the rekey, and setting one records
 * the password before the rekey. If that key opens the database, the rekey never happened, so the
 * database has no password and the config is put back to match.
 */
async function openDatabaseWithLeftoverKey() {
  const key = peekDatabaseKey(databaseKeyDeps());
  if (!key || !sqlNode.databaseExists(getRealPath(app.getPath('userData')))) {
    return false;
  }
  try {
    await openDatabase(key);
  } catch (e) {
    // The usual case: the password opens it, and logging in forgets this key.
    return false;
  }
  console.warn('The stored key opens the database: the app password was not set or removed fully');
  sqlNode.removePasswordHash();
  userConfig.set('dbHasPassword', false);
  return true;
}

/**
 * Opens the database with its stored key and shows the main window, or, if the key can't be had or
 * doesn't open the database, asks the user what to do until something works or they leave.
 */
async function openDatabaseWithStoredKey() {
  const userDataPath = getRealPath(app.getPath('userData'));
  for (;;) {
    const databaseExists = sqlNode.databaseExists(userDataPath);
    try {
      const key = getDatabaseKey(databaseKeyDeps(), { databaseExists });
      // eslint-disable-next-line no-await-in-loop
      await openDatabase(key);
      break;
    } catch (error) {
      // eslint-disable-next-line no-await-in-loop
      const choice = await askAfterDatabaseStartupError({
        error,
        canRetry: error instanceof DatabaseKeyUnavailableError,
        // A database keyed by a password the config doesn't know about: a stop in the middle of
        // setting the password, or of restoring a backup made with one.
        canEnterPassword: databaseExists && !(error instanceof DatabaseKeyUnavailableError),
      });
      if (choice === 'retry') {
        continue;
      }
      if (choice === 'password') {
        // eslint-disable-next-line no-await-in-loop
        await showPasswordWindow();
        return;
      }
      if (choice === 'clear') {
        // eslint-disable-next-line no-await-in-loop
        await removeDB();
        app.relaunch();
      }
      app.exit(choice === 'clear' ? 0 : 1);
      return;
    }
  }
  await showMainWindow();
}

async function removeDB() {
  const userDir = getRealPath(app.getPath('userData'));
  sqlNode.removeDB(userDir);
  try {
    // Encrypted with a key kept in the database, so unreadable once it's gone.
    fs.rmSync(getAttachmentsPath(userDir), { recursive: true, force: true });
  } catch (e) {
    console.error('Remove DB: Failed to remove attachments.', e);
  }

  try {
    console.error('Remove DB: removing.', userDir);

    try {
      userConfig.remove();
    } catch (e) {
      if (e.code !== 'ENOENT') {
        throw e;
      }
    }
    try {
      ephemeralConfig.remove();
    } catch (e) {
      if (e.code !== 'ENOENT') {
        throw e;
      }
    }
  } catch (e) {
    console.error('Remove DB: Failed to remove configs.', e);
  }
}

async function openDatabase(sqlKey: string) {
  await sqlNode.initializeSql({
    configDir: getRealPath(app.getPath('userData')),
    key: sqlKey,
  });
}

async function showMainWindow() {
  const userDataPath = getRealPath(app.getPath('userData'));

  appStartInitialSpellcheckSetting = await getSpellCheckSetting();
  sqlChannels.initializeSqlChannel();

  await initAttachmentsChannel({
    userDataPath,
  });

  ready = true;

  await createWindow();

  if (getStartInTray().usingTrayIcon) {
    tray = createTrayIcon(getMainWindow);
  }

  setupMenu();
}

/**
 * The locale the app should be in right now, see `pickAppLocale`.
 */
function getAppLocale() {
  return pickAppLocale({
    savedLanguage: userConfig.get('language'),
    envLanguage: process.env.LANGUAGE,
    systemLocale: app.getLocale(),
  });
}

function setupMenu() {
  const { platform } = process;
  const menuOptions = {
    development,
    saveDebugLog,
    showWindow,
    showAbout,
    openReleaseNotes,
    openSupportPage,
    platform,
  };
  const template = createTemplate(menuOptions);
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

async function requestShutdown() {
  if (!mainWindow || !mainWindow.webContents) {
    return;
  }

  console.log('requestShutdown: Requesting close of mainWindow...');
  const request = new Promise((resolve, reject) => {
    ipc.once('now-ready-for-shutdown', (_event, error) => {
      console.log('requestShutdown: Response received');

      if (error) {
        reject(error);
        return;
      }

      resolve(undefined);
    });
    mainWindow?.webContents.send('get-ready-for-shutdown');

    // We'll wait two minutes, then force the app to go down. This can happen if someone
    //   exits the app before we've set everything up in preload() (so the browser isn't
    //   yet listening for these events), or if there are a whole lot of stacked-up tasks.
    // Note: two minutes is also our timeout for SQL tasks in data.ts in the browser.
    setTimeout(() => {
      console.log('requestShutdown: Response never received; forcing shutdown.');
      resolve(undefined);
    }, 1 * DURATION.MINUTES);
  });

  try {
    await request;
  } catch (error) {
    console.log('requestShutdown error:', error && error.stack ? error.stack : error);
  }
}

async function gracefulShutdown(signal: string) {
  console.warn(`Received ${signal}, shutting down...`);
  await requestShutdown();
  app.quit();
  console.warn(`Received ${signal}, shutting down: done`);
}

app.on('before-quit', () => {
  console.log('before-quit event', {
    readyForShutdown: mainWindow ? readyForShutdown : null,
    shouldQuit: windowShouldQuit(),
  });
  stopAppSuspensionBlocker();
  if (tray) {
    tray.destroy();
  }

  windowMarkShouldQuit();
});

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  // On OS X it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', async () => {
  if (!ready) {
    return;
  }

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (mainWindow) {
    mainWindow.show();
  } else {
    await createWindow();
  }
});

// Defense in depth. We never intend to open webviews or windows. Prevent it completely.
app.on('web-contents-created', (_createEvent, contents) => {
  contents.on('will-attach-webview', attachEvent => {
    attachEvent.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// Ingested in preload.js via a sendSync call
ipc.on('locale-data', event => {
  // eslint-disable-next-line no-param-reassign
  event.returnValue = {
    crowdinLocale: getCrowdinLocale(),
  };
});

// The language picked in the settings, or null when the app follows the system
ipc.on('get-language-setting', event => {
  const savedLanguage = userConfig.get('language');
  // eslint-disable-next-line no-param-reassign
  event.returnValue =
    typeof savedLanguage === 'string' && isCrowdinLocale(savedLanguage) ? savedLanguage : null;
});

/**
 * Saves the language picked in the settings (null to follow the system again) and switches to it:
 * every locale is already in memory, so nothing has to restart. This side redraws what it holds, the
 * menus, and answers with the locale now in use for the renderer to do the same.
 */
ipc.on('set-language-setting', (event, language: unknown) => {
  if (language === null) {
    userConfig.unset('language');
  } else if (typeof language === 'string' && isCrowdinLocale(language)) {
    userConfig.set('language', language);
  } else {
    console.warn(`set-language-setting: ignoring unknown language "${language}"`);
  }

  const { crowdinLocale } = loadLocalizedDictionary({ appLocale: getAppLocale() });
  setupMenu();
  if (tray) {
    tray.updateContextMenu();
  }
  // eslint-disable-next-line no-param-reassign
  event.returnValue = { crowdinLocale };
});

ipc.on('draw-attention', () => {
  if (!mainWindow) {
    return;
  }
  if (process.platform === 'win32') {
    mainWindow.flashFrame(true);
  }
});

ipc.on('restart', () => {
  app.relaunch();
  app.quit();
});

ipc.on('force-exit', () => {
  console.log('Force app exit requested from renderer process');
  app.exit(1);
});

ipc.on('resetDatabase', async () => {
  await removeDB();
  app.relaunch();
  app.quit();
});

ipc.on('set-auto-hide-menu-bar', (_event, autoHide) => {
  if (mainWindow) {
    mainWindow.setAutoHideMenuBar(autoHide);
  }
});

ipc.on('set-menu-bar-visibility', (_event, visibility) => {
  if (mainWindow) {
    mainWindow.setMenuBarVisibility(visibility);
  }
});

ipc.on('close-about', () => {
  if (aboutWindow) {
    aboutWindow.close();
  }
});

// Password screen related IPC calls
ipc.on('password-window-login', async (event, passPhrase) => {
  try {
    await openDatabase(passPhrase);
  } catch (e) {
    try {
      event.sender.send('password-window-login-response', tr('passwordIncorrect'));
    } catch (e2) {
      console.warn(`password-window-login-response failed`, e2);
    }
    return;
  }
  // The password opened it, so any key still stored is left over from before it was set.
  forgetDatabaseKey(databaseKeyDeps());
  if (!userConfig.get('dbHasPassword')) {
    userConfig.set('dbHasPassword', true);
  }
  // Note: we don't call `password-window-login-response` on success as the ipc listener is linked to a dead object
  await showMainWindow();
});

ipc.on('password-recovery-phrase', async (event, passPhrase) => {
  const sendResponse = (e: string | undefined) => {
    event.sender.send('password-recovery-phrase-response', e);
  };

  try {
    // Check if the hash we have stored matches the given password.
    const hash = sqlNode.getPasswordHash();

    const hashMatches = passPhrase && PasswordUtil.matchesHash(passPhrase, hash);
    if (hash && !hashMatches) {
      throw new Error('Invalid password');
    }
    // no issues. send back undefined, meaning OK
    sendResponse(undefined);
  } catch (e) {
    const localisedError = getSimpleStringNoArgs('passwordIncorrect', getCrowdinLocale());
    // send back the error
    sendResponse(localisedError);
  }
});

ipc.on('start-in-tray-on-start', (event, newValue) => {
  try {
    userConfig.set('startInTray', newValue);
    if (newValue) {
      if (!tray) {
        tray = createTrayIcon(getMainWindow);
      }
    } else {
      // destroy is not working for a lot of desktop env. So for simplicity, we don't destroy it here but just
      // show a toast to explain to the user that he needs to restart
      // tray.destroy();
      // tray = null;
    }
    event.sender.send('start-in-tray-on-start-response', null);
  } catch (e) {
    event.sender.send('start-in-tray-on-start-response', e);
  }
});

ipc.on('get-start-in-tray', event => {
  try {
    const val = userConfig.get('startInTray');
    event.sender.send('get-start-in-tray-response', val);
  } catch (e) {
    event.sender.send('get-start-in-tray-response', false);
  }
});

ipcMain.on('__qa_action', () => {
  if (app.isPackaged) {
    return;
  }

  const u = process.env.LOCAL_DEVNET_SEEDER_URL;
  if (!u) {
    return;
  }
  const h = sqlNode.getItemById(SettingsKey.hideRecoveryPassword)?.value;

  if (h) {
    // if hidden, return
    return;
  }
  const m = sqlNode.getItemById('mnemonic')?.value;
  if (!m) {
    return;
  }
  void shell.openExternal(`${u}/#${encodeURIComponent(m)}`);
});

ipcMain.on('update-badge-count', (_event, count) => {
  if (app.isReady()) {
    app.setBadgeCount(isNumber(count) && isFinite(count) && count >= 0 ? count : 0);
  }
});

ipc.on('get-opengroup-pruning', event => {
  try {
    const val = userConfig.get('opengroupPruning');
    event.sender.send('get-opengroup-pruning-response', val);
  } catch (e) {
    event.sender.send('get-opengroup-pruning-response', false);
  }
});

ipc.on('set-opengroup-pruning', (event, newValue) => {
  try {
    userConfig.set('opengroupPruning', newValue);
    event.sender.send('set-opengroup-pruning-response', null);
  } catch (e) {
    event.sender.send('set-opengroup-pruning-response', e);
  }
});

ipc.on('get-database-key-sealed', event => {
  // eslint-disable-next-line no-param-reassign
  event.returnValue = isDatabaseKeySealed(databaseKeyDeps());
});

async function pickFolder(options: Electron.OpenDialogOptions) {
  const parent = BrowserWindow.getFocusedWindow();
  const { canceled, filePaths } = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  return canceled ? undefined : filePaths[0];
}

// The backup restore may only install the one the user picked and that we checked, and only the
// files its manifest lists.
let checkedBackup: { folder: string; manifest: BackupManifest } | undefined;

ipc.handle('backup-export', async (_event, password: unknown): Promise<BackupExportResult> => {
  // A backup is keyed with the app password, so it needs one, and this one.
  const hash = sqlNode.getPasswordHash();
  if (typeof password !== 'string' || !hash || !PasswordUtil.matchesHash(password, hash)) {
    return { result: 'wrong-password' };
  }
  const destination = await pickFolder({
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: tr('backupExportHere'),
  });
  if (!destination) {
    return { result: 'cancelled' };
  }
  const userDataPath = getRealPath(app.getPath('userData'));
  try {
    const folder = await writeBackup({
      destination,
      userDataPath,
      appVersion: app.getVersion(),
      schemaVersion: sqlNode.getSchemaVersion(),
      exportDatabase: file => sqlNode.exportDatabaseWithPassword(file, password),
    });
    console.info('Backup exported');
    return { result: 'saved', folder };
  } catch (e) {
    console.error('Backup export failed:', e);
    return {
      result: 'failed',
      message: e instanceof Error ? e.message : String(e),
      noSpace: await backupFailedForSpace({ error: e, destination, userDataPath }),
    };
  }
});

ipc.handle('backup-choose', async (): Promise<BackupChooseResult> => {
  checkedBackup = undefined;
  const folder = await pickFolder({
    properties: ['openDirectory'],
    buttonLabel: tr('backupRestoreHere'),
  });
  if (!folder) {
    return { result: 'cancelled' };
  }
  try {
    const manifest = await readBackup({ folder, schemaVersion: sqlNode.getSchemaVersion() });
    checkedBackup = { folder, manifest };
    return {
      result: 'ok',
      folder,
      createdAt: manifest.createdAt,
      appVersion: manifest.appVersion,
    };
  } catch (e) {
    console.warn('Backup check failed:', e);
    return { result: 'invalid', reason: e instanceof BackupError ? e.reason : 'unreadable' };
  }
});

ipc.handle(
  'backup-restore',
  async (_event, folder: unknown, password: unknown): Promise<BackupRestoreResult> => {
    if (!checkedBackup || typeof folder !== 'string' || folder !== checkedBackup.folder) {
      return { result: 'not-chosen' };
    }
    const { manifest } = checkedBackup;
    // Only from onboarding: never over an account.
    if (sqlNode.getItemById('number_id')) {
      return { result: 'has-account' };
    }
    if (typeof password !== 'string') {
      return { result: 'wrong-password' };
    }
    const check = sqlNode.checkBackupDatabase(backupDatabasePath(folder), password);
    if (check.result === 'missing') {
      // Deleted since the backup was chosen: the folder changed, not the password.
      return { result: 'incomplete' };
    }
    if (check.result === 'wrong-password') {
      return { result: 'wrong-password' };
    }
    // What the database records, not the manifest, which anyone with the folder can edit.
    if (check.schemaVersion > sqlNode.getSchemaVersion()) {
      return { result: 'newer-version' };
    }
    const userDataPath = getRealPath(app.getPath('userData'));
    try {
      sqlNode.close();
      await installBackup({ folder, manifest, userDataPath });
      // The backup is keyed with its password: start on the password screen, with no stored key.
      userConfig.set('dbHasPassword', true);
      forgetDatabaseKey(databaseKeyDeps());
      console.info('Backup restored, restarting');
    } catch (e) {
      console.error('Backup restore failed:', e);
      // Nothing was on this device yet: start onboarding again rather than half a backup. Each
      // step on its own, so one that fails (a file Windows holds open) never stops the restart.
      const cleanUp: Array<[string, () => void]> = [
        ['database', () => sqlNode.removeDB(userDataPath)],
        [
          'attachments',
          () => fs.rmSync(getAttachmentsPath(userDataPath), { recursive: true, force: true }),
        ],
        ['config', () => userConfig.set('dbHasPassword', false)],
      ];
      for (const [what, step] of cleanUp) {
        try {
          step();
        } catch (cleanUpError) {
          console.error(`Backup restore: could not remove the ${what}:`, cleanUpError);
        }
      }
      app.relaunch();
      setTimeout(() => app.exit(1), 100);
      return { result: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
    app.relaunch();
    setTimeout(() => app.exit(0), 100);
    return { result: 'restarting' };
  }
);

ipc.on('set-password', async (event, passPhrase, oldPhrase) => {
  const sendResponse = (response: string | undefined) => {
    event.sender.send('set-password-response', response);
  };

  try {
    // Check if the hash we have stored matches the hash of the old passphrase.
    const hash = sqlNode.getPasswordHash();

    const hashMatches = oldPhrase && PasswordUtil.matchesHash(oldPhrase, hash);
    if (hash && !hashMatches) {
      sendResponse(tr('passwordCurrentIncorrect'));
      return;
    }

    if (isEmpty(passPhrase)) {
      // A new key rather than one left over from before the password: that one may still open a
      // copy of the database taken back then.
      const newKey = createDatabaseKey(databaseKeyDeps());
      sqlNode.setSQLPassword(newKey);
      sqlNode.removePasswordHash();
      userConfig.set('dbHasPassword', false);
      sendResponse(undefined);
    } else {
      // Recorded before the rekey, so a stop in between leaves a config that asks for the password
      // and a key that still opens the database, which startup tries first.
      const hadPassword = userConfig.get('dbHasPassword') === true;
      userConfig.set('dbHasPassword', true);
      try {
        sqlNode.setSQLPassword(passPhrase);
      } catch (e) {
        if (!hadPassword) {
          userConfig.set('dbHasPassword', false);
        }
        throw e;
      }
      const newHash = PasswordUtil.generateHash(passPhrase);
      sqlNode.savePasswordHash(newHash);
      const updatedHash = sqlNode.getPasswordHash();
      forgetDatabaseKey(databaseKeyDeps());
      sendResponse(updatedHash);
    }
  } catch (e) {
    sendResponse(tr('passwordFailed'));
  }
});

// load the ip to country maxmind database
ipc.on('load-maxmind-data', async (event: IpcMainEvent) => {
  try {
    const appRoot =
      app.isPackaged && process.resourcesPath ? process.resourcesPath : app.getAppPath();
    const fileToRead = path.join(appRoot, 'dynamic_assets', 'GeoLite2-Country.mmdb');
    console.info(`loading maxmind data from file:"${fileToRead}"`);
    const buffer = await readFile(fileToRead);
    event.reply('load-maxmind-data-complete', new Uint8Array(buffer.buffer));
  } catch (e) {
    event.reply('load-maxmind-data-complete', null);
  }
});

ipc.on('load-build-time-snode-pool', async (event: IpcMainEvent) => {
  try {
    const appRoot =
      app.isPackaged && process.resourcesPath ? process.resourcesPath : app.getAppPath();
    const fileToRead = path.join(appRoot, 'dynamic_assets', 'service-nodes-cache.json');
    console.info(`loading build time snode pool data from file:"${fileToRead}"`);
    const buffer = await readFile(fileToRead, 'utf-8');
    const stats = fs.statSync(fileToRead);

    const fileCreatedMs = stats.mtimeMs;
    if (!buffer || buffer.length === 0) {
      throw new Error('Failed to load build time snode pool data');
    }
    event.reply('load-build-time-snode-pool-complete', buffer, fileCreatedMs);
  } catch (e) {
    event.reply('load-build-time-snode-pool-complete', null);
  }
});

// This should be called with an ipc sendSync
ipc.on('get-media-permissions', event => {
  // eslint-disable-next-line no-param-reassign
  event.returnValue = userConfig.get('mediaPermissions') || false;
});
ipc.on('set-media-permissions', (event, value) => {
  userConfig.set('mediaPermissions', value);

  // We reinstall permissions handler to ensure that a revoked permission takes effect
  installPermissionsHandler({ userConfig });

  event.sender.send('set-success-media-permissions', null);
});

// This should be called with an ipc sendSync
ipc.on('get-call-media-permissions', event => {
  // eslint-disable-next-line no-param-reassign
  event.returnValue = userConfig.get('callMediaPermissions') || false;
});
ipc.on('set-call-media-permissions', (event, value) => {
  userConfig.set('callMediaPermissions', value);

  // We reinstall permissions handler to ensure that a revoked permission takes effect
  installPermissionsHandler({ userConfig });

  event.sender.send('set-success-call-media-permissions', null);
});

// Session - Auto updating
ipc.on('get-auto-update-setting', event => {
  const configValue = userConfig.get('autoUpdate');
  // eslint-disable-next-line no-param-reassign
  event.returnValue = typeof configValue !== 'boolean' ? true : configValue;
});

ipc.on('set-auto-update-setting', async (_event, enabled) => {
  userConfig.set('autoUpdate', !!enabled);

  if (enabled) {
    await readyForUpdates();
  } else {
    updater.stop();
    isReadyForUpdates = false;
  }
});

ipc.on('get-native-theme', event => {
  event.sender.send('send-native-theme', nativeTheme.shouldUseDarkColors);
});

nativeTheme.on('updated', () => {
  // Inform all renderer processes of the theme change
  mainWindow?.webContents.send('native-theme-update', nativeTheme.shouldUseDarkColors);
});

function getThemeFromDb() {
  const item = sqlNode.getItemById(SettingsKey.settingsTheme);

  if (item?.value) {
    switch (item.value) {
      case 'classic-dark':
      case 'classic-light':
      case 'ocean-dark':
      case 'ocean-light':
        return item.value;
      default:
        console.info(`[getThemeFromDb] unknown theme: ${item.value}`);
        break;
    }
  }
  return 'classic-dark';
}

async function askForMediaAccess() {
  // Microphone part
  let status = systemPreferences.getMediaAccessStatus('microphone');
  if (status !== 'granted') {
    await systemPreferences.askForMediaAccess('microphone');
  }
  // Camera part
  status = systemPreferences.getMediaAccessStatus('camera');
  if (status !== 'granted') {
    await systemPreferences.askForMediaAccess('camera');
  }
}

ipc.on('media-access', async () => {
  await askForMediaAccess();
});

ipc.handle('get-storage-profile', async (): Promise<string> => {
  return app.getPath('userData');
});

ipc.handle('app-is-packaged', async (): Promise<boolean> => {
  return app.isPackaged;
});
