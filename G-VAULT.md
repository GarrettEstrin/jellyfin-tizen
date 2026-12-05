# G-Vault changes

This is the `g-vault` branch of a fork of [jellyfin/jellyfin-tizen](https://github.com/jellyfin/jellyfin-tizen).
It is built and published by g-vault (`clients/tizen/build.sh` for the app, `clients/web/build.sh` for the web part)
and kept up to date with upstream by rebasing this branch (`scripts/forks.sh sync jellyfin-tizen`).

Keep the changes small and in few places, so rebases stay easy:

- `config.xml`: its own app id (`GVltJfnTzn.JellyfinG`) and name (`Jellyfin G`), so it installs next to the regular
  Jellyfin app, and the filesystem privileges for the web cache. The version is written by the build.
- `icon.png`: the Jellyfin logo with a "G" badge (g-vault `clients/tizen/icons/make-icons.swift`).
- `index.html` redirects to `loader.html` instead of `www/index.html`. Keep the redirect: on some TVs an app's first
  page must not render anything itself.
- `loader.html`, `loader.js`: open the newest jellyfin-web the TV has, the cached one or the bundled `www/`.
  `SHELL_LEVEL` in `loader.js` goes up when web builds start to need something new from the app.
- `websync.js`: downloads newer jellyfin-web builds from the Jellyfin server into the app's storage.
- `updater.js`: runs the web sync, applies new web builds silently, and offers app updates (home network only).
- `gulpfile.babel.js`: injects the settings (`GVAULT_CONFIG` -> `window.GVAULT`), `websync.js` and `updater.js` into
  `index.html` (from `GVAULT_SCRIPT_BASE`: `../` in the app, `gvault/` on the server). Without the settings the build
  is plain upstream. `shell-config.js` is written by the build.
