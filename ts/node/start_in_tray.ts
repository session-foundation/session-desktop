/**
 * Whether the app was asked, with `--start-in-tray`, to start with its main window hidden and only
 * the tray icon as a way in. This is for the app the system launches at login.
 */
export function hasStartInTrayFlag(argv: ReadonlyArray<string>) {
  return argv.includes('--start-in-tray');
}

/**
 * Whether the app was asked to use the tray icon, by either of the flags that imply it.
 */
export function hasUseTrayIconFlag(argv: ReadonlyArray<string>) {
  return hasStartInTrayFlag(argv) || argv.includes('--use-tray-icon');
}
