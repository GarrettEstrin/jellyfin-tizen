/*
 * G-Vault loader: opens the newest copy of jellyfin-web this TV has.
 *
 * - The app package has a copy in www/ (the "bundled" one).
 * - websync.js downloads newer builds from the Jellyfin server into the app's storage (wgt-private/web/<build>/)
 *   and records the newest complete one in localStorage 'gvault.web'.
 * A cached build is opened when it is newer than the bundled one and its index.html is there. One that fails to
 * start twice in a row (updater.js marks a start as good once jellyfin-web shows a page) is dropped.
 *
 * Plain ES5: the oldest TV runs Chrome 56.
 */
(function () {
    'use strict';

    // Raised when the shell changes in a way web builds depend on; a manifest names the lowest level it needs.
    var SHELL_LEVEL = 1;
    var BUNDLED = 'www/index.html';
    var MAX_FAILED_STARTS = 2;

    var shell = window.GVAULT_SHELL || {};
    localStorage.setItem('gvault.shell', JSON.stringify({
        build: shell.build || 0,
        versionName: shell.versionName || '',
        webBuild: shell.webBuild || 0,
        level: SHELL_LEVEL
    }));

    var done = false;
    function open(url, why) {
        if (done) return;
        done = true;
        console.log('G-Vault loader: ' + why + ' -> ' + url);
        location.replace(url);
    }

    function read(key) {
        try {
            return JSON.parse(localStorage.getItem(key) || 'null');
        } catch (e) {
            return null;
        }
    }

    function dropCache(why) {
        console.log('G-Vault loader: dropping the cached build: ' + why);
        localStorage.removeItem('gvault.web');
        localStorage.removeItem('gvault.web.files');
        localStorage.removeItem('gvault.web.starting');
    }

    var cached = read('gvault.web'); // { build, versionName, path: 'wgt-private/web/<build>', index: 'file://…' }
    if (!cached || !cached.index || !cached.path) {
        open(BUNDLED, 'nothing cached');
        return;
    }
    if (cached.build <= (shell.webBuild || 0)) {
        dropCache('the package has the same or a newer build');
        open(BUNDLED, 'bundled build is newest');
        return;
    }

    // { build, count }: starts of this build that did not get as far as a page
    var starting = read('gvault.web.starting');
    var failed = starting && starting.build === cached.build ? starting.count : 0;
    if (failed >= MAX_FAILED_STARTS) {
        dropCache('build ' + cached.build + ' failed to start ' + failed + ' times');
        open(BUNDLED, 'cached build is broken');
        return;
    }

    // Never wait long: a missing answer means the bundled copy
    setTimeout(function () { open(BUNDLED, 'cache check timed out'); }, 3000);
    try {
        tizen.filesystem.resolve(cached.path + '/index.html', function () {
            localStorage.setItem('gvault.web.starting', JSON.stringify({ build: cached.build, count: failed + 1 }));
            open(cached.index, 'cached build ' + cached.build);
        }, function () {
            dropCache('its index.html is missing');
            open(BUNDLED, 'cache is incomplete');
        }, 'r');
    } catch (e) {
        open(BUNDLED, 'cannot read the cache: ' + e.message);
    }
})();
