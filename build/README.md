# Building

## Application Icons

If you update the app icon, you also need to update all those file generated from it and based on https://www.electron.build/icons.html.

The current source file is [build/session_icon_source_1024px.png](./session_icon_source_1024px.png)

### Linux

Export the 1024px source at 16, 32, 48, 64, 128, 256, 512 and 1024 pixels into [build/icons](./icons/), named `<size>x<size>.png` (e.g. `256x256.png`): electron-builder ignores any other name in that folder.

### macOS

Use https://cloudconvert.com/png-to-icns to get an `.icns` file from the 1024px.png source file. Save as `icon-mac.icns`.

### Windows

Use https://cloudconvert.com/png-to-ico to get an `.ico` file from the 1024px.png source file. Save as `icon.ico`.
