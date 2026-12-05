/*
 * G-Vault updates for Jellyfin on Tizen. Two kinds:
 *
 * Web updates (jellyfin-web, tizen.js, this file): websync.js downloads the newest build from the Jellyfin server
 * into the app's storage, in the background, from anywhere. It is applied without asking: at the next start
 * (loader.js), or when the app comes back after a while with nothing playing.
 *
 * App (shell) updates (config.xml, loader): a Tizen web app cannot install packages itself (that needs a Samsung
 * platform certificate), so the G-Vault updater service installs them over sdb. This script asks it which build is
 * the newest, offers it, and on "Update" asks the service to install it on this TV; the service starts the app
 * again. Only on the home network: elsewhere the service cannot be reached and nothing is shown.
 *
 * window.GVAULT, written into index.html by the build:
 *   updateUrl       the updater service, e.g. http://192.168.50.15:8190
 *   webUrl          the server's jellyfin-web, e.g. https://mint.tailcda07.ts.net/web
 *   webBuild        the build of this jellyfin-web copy (minutes since 1970); a higher one is newer
 *   webVersionName  shown to the user
 * The shell's build, version and level come from loader.js (localStorage 'gvault.shell').
 *
 * Plain ES5 + Promise/fetch: the oldest TVs run Chrome 56.
 */
(function () {
    'use strict';

    var config = window.GVAULT || {};
    var shell = readJson('gvault.shell') || {};
    var UPDATE_URL = String(config.updateUrl || '').replace(/\/+$/, '');
    var WEB_URL = String(config.webUrl || '').replace(/\/+$/, '');
    var WEB_BUILD = Number(config.webBuild) || 0;
    // Shells from before the loader wrote their build into window.GVAULT.build
    var BUILD = Number(shell.build) || Number(config.build) || 0;
    var VERSION_NAME = shell.versionName || config.versionName || String(BUILD);
    var SHELL_UPDATES = !!(UPDATE_URL && BUILD);

    function readJson(key) {
        try {
            return JSON.parse(localStorage.getItem(key) || 'null');
        } catch (e) {
            return null;
        }
    }

    var DISMISSED_KEY = 'gvault.dismissedBuild';
    var FIRST_CHECK_DELAY = 10 * 1000;
    var CHECK_INTERVAL = 6 * 60 * 60 * 1000;
    var REQUEST_TIMEOUT = 15 * 1000;
    var POLL_INTERVAL = 3 * 1000;
    var INSTALL_TIMEOUT = 5 * 60 * 1000;

    var KEY_ENTER = 13;
    var KEY_LEFT = 37;
    var KEY_UP = 38;
    var KEY_RIGHT = 39;
    var KEY_DOWN = 40;
    var KEY_ESCAPE = 27;
    var KEY_BACK = 10009;

    var pending = null; // a newer release that is waiting to be shown
    var dialog = null;  // { root, message, buttons, focused, onBack }
    var installing = false;

    function request(method, path, body) {
        var options = { method: method, cache: 'no-store' };
        if (body) {
            // text/plain keeps this a "simple" request: no CORS preflight
            options.headers = { 'Content-Type': 'text/plain' };
            options.body = JSON.stringify(body);
        }
        var timeout = new Promise(function (resolve, reject) {
            setTimeout(function () {
                reject(new Error('The update server did not answer.'));
            }, REQUEST_TIMEOUT);
        });
        return Promise.race([fetch(UPDATE_URL + path, options), timeout]).then(function (response) {
            return response.json().catch(function () {
                return {};
            }).then(function (data) {
                if (!response.ok) {
                    throw new Error(data.error || ('The update server answered ' + response.status + '.'));
                }
                return data;
            });
        });
    }

    function isDismissed(release) {
        return Number(localStorage.getItem(DISMISSED_KEY)) === release.build;
    }

    // Never interrupt something that is playing: the prompt waits until playback has stopped.
    function isPlaying() {
        if (location.hash.indexOf('/video') !== -1) return true;
        var media = document.querySelectorAll('video, audio');
        for (var i = 0; i < media.length; i++) {
            if (!media[i].paused && !media[i].ended) return true;
        }
        return false;
    }

    function check() {
        if (!SHELL_UPDATES || dialog || installing) return;
        request('GET', '/tizen/latest').then(function (release) {
            if (typeof release.build === 'number' && release.build > BUILD && !isDismissed(release)) {
                pending = release;
                showPending();
            }
        }).catch(function (error) {
            console.log('G-Vault updater: no update check: ' + error.message);
        });
    }

    function showPending() {
        if (!pending || dialog || isPlaying()) return;
        var release = pending;
        pending = null;
        showDialog(
            'Update available',
            'Jellyfin G ' + release.versionName + ' is ready. You have ' + VERSION_NAME + '.',
            [
                { label: 'Update', action: function () { install(release); } },
                { label: 'Not now', action: function () { dismiss(release); } }
            ],
            function () { dismiss(release); }
        );
    }

    function dismiss(release) {
        localStorage.setItem(DISMISSED_KEY, String(release.build));
        closeDialog();
    }

    function install(release) {
        installing = true;
        setDialog('Installing the update. Jellyfin G will close and start again by itself.', [], null);
        request('POST', '/tizen/update', { build: release.build }).then(function () {
            return waitForInstall(Date.now());
        }).catch(function (error) {
            installing = false;
            setDialog('The update failed: ' + error.message, [
                { label: 'OK', action: closeDialog }
            ], closeDialog);
        });
    }

    // The install normally closes this app before it finishes. If the app is still running, ask how it went.
    function waitForInstall(started) {
        return new Promise(function (resolve) {
            setTimeout(resolve, POLL_INTERVAL);
        }).then(function () {
            return request('GET', '/tizen/update');
        }).then(function (job) {
            if (job.state === 'failed') throw new Error(job.error || 'unknown error');
            if (job.state === 'done') {
                installing = false;
                setDialog('The update is installed. Close Jellyfin G and open it again to use it.', [
                    { label: 'OK', action: closeDialog }
                ], closeDialog);
                return;
            }
            if (Date.now() - started > INSTALL_TIMEOUT) throw new Error('it took too long.');
            return waitForInstall(started);
        });
    }

    // --- Dialog -------------------------------------------------------------------------------------------------

    function showDialog(title, text, buttons, onBack) {
        var root = document.createElement('div');
        root.setAttribute('style', [
            'position:fixed', 'top:0', 'left:0', 'right:0', 'bottom:0', 'z-index:2147483647',
            'background:rgba(0,0,0,0.7)', 'display:flex', 'align-items:center', 'justify-content:center',
            'font-family:inherit'
        ].join(';'));

        var box = document.createElement('div');
        box.setAttribute('style', [
            'background:#202020', 'color:#fff', 'border-radius:0.6em', 'padding:2em 2.5em', 'max-width:40em',
            'box-shadow:0 0 2em rgba(0,0,0,0.6)', 'font-size:1.4em', 'text-align:center'
        ].join(';'));

        var heading = document.createElement('div');
        heading.textContent = title;
        heading.setAttribute('style', 'font-size:1.3em;font-weight:bold;margin-bottom:0.8em');

        var message = document.createElement('div');
        message.setAttribute('style', 'margin-bottom:1.5em;line-height:1.4');

        var row = document.createElement('div');

        box.appendChild(heading);
        box.appendChild(message);
        box.appendChild(row);
        root.appendChild(box);
        document.body.appendChild(root);

        dialog = { root: root, message: message, row: row, buttons: [], focused: 0, onBack: null };
        window.addEventListener('keydown', onKey, true);
        setDialog(text, buttons, onBack);
    }

    function setDialog(text, buttons, onBack) {
        if (!dialog) return;
        dialog.message.textContent = text;
        dialog.onBack = onBack;
        dialog.row.innerHTML = '';
        dialog.buttons = buttons.map(function (button) {
            var element = document.createElement('div');
            element.textContent = button.label;
            element.setAttribute('style', 'display:inline-block;padding:0.5em 1.5em;margin:0 0.5em;border-radius:0.3em');
            element.addEventListener('click', button.action);
            dialog.row.appendChild(element);
            return { element: element, action: button.action };
        });
        dialog.focused = 0;
        renderFocus();
    }

    function renderFocus() {
        dialog.buttons.forEach(function (button, index) {
            var focused = index === dialog.focused;
            button.element.style.background = focused ? '#00a4dc' : '#3a3a3a';
            button.element.style.transform = focused ? 'scale(1.08)' : 'none';
        });
    }

    function closeDialog() {
        if (!dialog) return;
        window.removeEventListener('keydown', onKey, true);
        dialog.root.parentNode.removeChild(dialog.root);
        dialog = null;
    }

    // While the dialog is open it gets every key, and jellyfin-web none.
    function onKey(event) {
        if (!dialog) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        var count = dialog.buttons.length;
        switch (event.keyCode) {
            case KEY_LEFT:
            case KEY_UP:
                if (count) dialog.focused = (dialog.focused + count - 1) % count;
                renderFocus();
                break;
            case KEY_RIGHT:
            case KEY_DOWN:
                if (count) dialog.focused = (dialog.focused + 1) % count;
                renderFocus();
                break;
            case KEY_ENTER:
                if (count) dialog.buttons[dialog.focused].action();
                break;
            case KEY_BACK:
            case KEY_ESCAPE:
                if (dialog.onBack) dialog.onBack();
                break;
        }
    }

    // --- When to check --------------------------------------------------------------------------------------------

    window.addEventListener('load', function () {
        setTimeout(check, FIRST_CHECK_DELAY);
        setInterval(check, CHECK_INTERVAL);
        setTimeout(syncWeb, WEB_SYNC_DELAY);
        setTimeout(reportStatus, FIRST_CHECK_DELAY);
        setInterval(syncWeb, CHECK_INTERVAL);
    });

    // The TV keeps apps in the background: check again when it comes back, and apply a downloaded web build if the
    // app was away long enough that nobody is in the middle of something.
    var hiddenSince = null;
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            hiddenSince = Date.now();
            return;
        }
        var away = hiddenSince ? Date.now() - hiddenSince : 0;
        hiddenSince = null;
        if (away >= APPLY_AFTER_AWAY && applyWebBuild()) return;
        check();
        syncWeb();
    });

    // --- Web updates ----------------------------------------------------------------------------------------------

    var WEB_SYNC_DELAY = 60 * 1000;
    var APPLY_AFTER_AWAY = 10 * 60 * 1000;
    var SHELL_NOTICE_KEY = 'gvault.shellNoticeBuild';
    var syncing = false;

    // jellyfin-web showed a page: this build starts fine (loader.js drops builds that never get this far).
    window.addEventListener('viewshow', function () {
        localStorage.removeItem('gvault.web.starting');
    });

    function syncWeb() {
        var sync = window.GVaultWebSync;
        if (syncing) return;
        var skip = !WEB_URL ? 'no webUrl' : !WEB_BUILD ? 'no webBuild' : !sync ? 'websync.js is not loaded' :
            typeof tizen === 'undefined' || !tizen.filesystem ? 'no tizen.filesystem' : isPlaying() ? 'playing' : '';
        if (skip) {
            if (skip !== 'playing') {
                localStorage.setItem('gvault.web.lastSync', JSON.stringify({
                    state: 'skipped', why: skip, time: new Date().toISOString()
                }));
                reportStatus();
            }
            return;
        }
        syncing = true;
        var started = Date.now();
        sync.createWebSync({
            webUrl: WEB_URL,
            runningBuild: WEB_BUILD,
            shellLevel: Number(shell.level) || 0,
            fs: sync.createTizenFs(),
            storage: localStorage,
            fetch: function (url, options) { return fetch(url, options); },
            log: function (line) { console.log('G-Vault web sync: ' + line); }
        }).run().then(function (result) {
            result.time = new Date().toISOString();
            result.seconds = Math.round((Date.now() - started) / 1000);
            localStorage.setItem('gvault.web.lastSync', JSON.stringify(result));
            if (result.state === 'shell-too-old') noteShellTooOld(result);
        }).catch(function (error) {
            var message = (error && error.message) || String(error);
            console.log('G-Vault web sync failed: ' + message);
            localStorage.setItem('gvault.web.lastSync', JSON.stringify({
                state: 'failed', error: message, time: new Date().toISOString()
            }));
        }).then(function () {
            syncing = false;
            reportStatus();
        });
    }

    // Tells the updater service (home network only) which builds this TV runs and how its web sync went, so they
    // can be seen without a debugger: GET <updateUrl>/tizen/status.
    var errors = [];
    window.addEventListener('error', function (event) {
        if (errors.length < 10) errors.push(String(event.message) + ' @ ' + event.filename + ':' + event.lineno);
    });

    function reportStatus() {
        if (!UPDATE_URL) return;
        var status = {
            page: location.href,
            shell: readJson('gvault.shell'),
            webBuild: WEB_BUILD,
            webVersionName: config.webVersionName || '',
            cached: readJson('gvault.web'),
            lastSync: readJson('gvault.web.lastSync'),
            starting: readJson('gvault.web.starting'),
            tizen: typeof tizen !== 'undefined' && !!tizen.filesystem,
            webSync: !!window.GVaultWebSync,
            errors: errors,
            time: new Date().toISOString()
        };
        try {
            fetch(UPDATE_URL + '/tizen/status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(status)
            }).catch(function () {});
        } catch (e) { /* away from home */ }
    }

    // Opens a downloaded build that is newer than this page. False when there is none or it is not a good moment.
    function applyWebBuild() {
        var cached = readJson('gvault.web');
        if (!cached || !cached.index || cached.build <= WEB_BUILD || dialog || installing || isPlaying()) return false;
        var starting = readJson('gvault.web.starting');
        var failed = starting && starting.build === cached.build ? starting.count : 0;
        localStorage.setItem('gvault.web.starting', JSON.stringify({ build: cached.build, count: failed + 1 }));
        console.log('G-Vault: opening web build ' + cached.build);
        location.replace(cached.index);
        return true;
    }

    // A newer web build needs a newer app than this TV has: say so once per build. At home the app update is offered
    // anyway; elsewhere it takes an install in person.
    function noteShellTooOld(result) {
        if (Number(localStorage.getItem(SHELL_NOTICE_KEY)) === result.build || dialog) return;
        localStorage.setItem(SHELL_NOTICE_KEY, String(result.build));
        showDialog('Jellyfin G needs an update',
            'Newer versions need a newer Jellyfin G app on this TV. It has to be installed again from the home ' +
            'network (see the G-Vault notes). Until then this version keeps working.',
            [{ label: 'OK', action: closeDialog }], closeDialog);
    }

    // jellyfin-web fires viewshow on every page change: the moment to show a prompt that waited for playback to end.
    window.addEventListener('viewshow', showPending);
    document.addEventListener('ended', showPending, true);
    document.addEventListener('pause', showPending, true);
})();
