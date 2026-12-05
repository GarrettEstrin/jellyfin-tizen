# G-Vault changes

This is the `g-vault` branch of a fork of [jellyfin/jellyfin-tizen](https://github.com/jellyfin/jellyfin-tizen).
It is built and published by [g-vault](https://github.com/GarrettEstrin/g-vault) (`clients/tizen/build.sh`) and kept
up to date with upstream by rebasing this branch (`scripts/forks.sh sync jellyfin-tizen`).

Keep the changes small and in few places, so rebases stay easy:

- `config.xml`: its own app id (`GVltJfnTzn.JellyfinG`) and name (`Jellyfin G`), so it installs next to the regular
  Jellyfin app. The version is written by the build.
- `icon.png`: the Jellyfin logo with a "G" badge, to tell it apart from the regular app. Made by
  `clients/tizen/icons/make-icons.swift` in g-vault, from upstream's icon.
- `updater.js`: asks the G-Vault updater service for newer builds and has it install them on this TV.
- `gulpfile.babel.js`: injects the build settings (`window.GVAULT`) and `updater.js` into `index.html` when the build
  sets `GVAULT_UPDATE_URL` and `GVAULT_BUILD`. Without them the build is plain upstream.
