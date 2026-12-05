/*
 * G-Vault web sync: keeps a copy of the newest jellyfin-web build from the Jellyfin server in the app's storage, so
 * web changes reach the TV (at home or not) without reinstalling the app. loader.js opens the copy at the next start.
 *
 * The server publishes the build with gvault/manifest.json:
 *   { build, versionName, minShellLevel, files: { "<path>": [size, "<sha256>"], … } }
 * A build is downloaded into wgt-private/web/<build>/. A file whose hash the TV already has (in the copy it has
 * cached, or in the copy in the app package) is copied instead of downloaded. Every downloaded file is checked
 * against its size and SHA-256. Only a complete build is recorded (localStorage 'gvault.web'), and then older ones
 * are deleted, except the one that is running.
 *
 * gvault/tizen-index.html becomes the copy's index.html (the server's index.html is the browser one).
 * Only files of this build are touched; nothing outside wgt-private/web/.
 *
 * Plain ES5 + Promise/fetch: the oldest TV runs Chrome 56. Usable from Node for tests (module.exports).
 */
(function (root) {
    'use strict';

    var CACHE_ROOT = 'wgt-private/web';
    var BUNDLED_ROOT = 'wgt-package/www';
    var CONCURRENCY = 4;
    var RETRIES = 2;

    // --- SHA-256 (crypto.subtle is not there on every TV page) ------------------------------------------------------

    var K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    function sha256(bytes) {
        var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var length = bytes.length;
        var padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
        padded.set(bytes);
        padded[length] = 0x80;
        var bits = length * 8;
        var end = padded.length;
        // length in bits, big-endian, in the last 8 bytes (files here are far below 2^32 bits)
        padded[end - 4] = (bits >>> 24) & 0xff;
        padded[end - 3] = (bits >>> 16) & 0xff;
        padded[end - 2] = (bits >>> 8) & 0xff;
        padded[end - 1] = bits & 0xff;
        padded[end - 5] = Math.floor(length / 0x20000000) & 0xff;

        var w = new Array(64);
        for (var offset = 0; offset < end; offset += 64) {
            for (var i = 0; i < 16; i++) {
                var j = offset + i * 4;
                w[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3];
            }
            for (i = 16; i < 64; i++) {
                var x = w[i - 15];
                var y = w[i - 2];
                var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
                var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
            }
            var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
            for (i = 0; i < 64; i++) {
                var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
                var t1 = (k + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
                var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
                var t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                k = g; g = f; f = e; e = (d + t1) | 0;
                d = c; c = b; b = a; a = (t1 + t2) | 0;
            }
            h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
            h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
        }
        return h.map(function (v) { return ('00000000' + (v >>> 0).toString(16)).slice(-8); }).join('');
    }

    // --- Tizen filesystem (Promise wrappers) ----------------------------------------------------------------------

    function base64(bytes) {
        var chunks = [];
        for (var i = 0; i < bytes.length; i += 0x8000) {
            chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
        }
        return btoa(chunks.join(''));
    }

    function parentOf(path) { return path.slice(0, path.lastIndexOf('/')); }
    function nameOf(path) { return path.slice(path.lastIndexOf('/') + 1); }

    // Tizen's original File API (resolve/openStream/copyTo), which the TVs from 2018 on have.
    function createTizenFs(fs) {
        fs = fs || tizen.filesystem;
        var dirs = {};

        function resolve(path, mode) {
            return new Promise(function (ok, fail) { fs.resolve(path, ok, fail, mode || 'rw'); });
        }

        // The File object of a directory, made with its parents when missing
        function dir(path) {
            if (dirs[path]) return Promise.resolve(dirs[path]);
            var parts = path.split('/');
            return resolve(parts[0]).then(function (current) {
                for (var i = 1; i < parts.length; i++) {
                    try {
                        current = current.resolve(parts[i]);
                    } catch (e) {
                        current = current.createDirectory(parts[i]);
                    }
                }
                dirs[path] = current;
                return current;
            });
        }

        // The File object of a directory to read from (wgt-package is read-only)
        var sourceDirs = {};
        function sourceDir(path) {
            if (!sourceDirs[path]) {
                sourceDirs[path] = resolve(path, 'r').catch(function (e) {
                    delete sourceDirs[path];
                    throw e;
                });
            }
            return sourceDirs[path];
        }

        function stream(file, mode, encoding) {
            return new Promise(function (ok, fail) { file.openStream(mode, ok, fail, encoding || 'UTF-8'); });
        }

        return {
            writeBytes: function (path, bytes) {
                return dir(parentOf(path)).then(function (parent) {
                    var file;
                    try {
                        file = parent.resolve(nameOf(path));
                    } catch (e) {
                        file = parent.createFile(nameOf(path));
                    }
                    return stream(file, 'w').then(function (s) {
                        s.writeBase64(base64(bytes));
                        s.close();
                    });
                });
            },
            readText: function (path) {
                return resolve(path, 'r').then(function (file) {
                    return stream(file, 'r').then(function (s) {
                        var text = s.read(file.fileSize);
                        s.close();
                        return text;
                    });
                });
            },
            copy: function (from, to) {
                // copyTo must be called on a directory that contains the source (else "Source file should be
                // subdirectory of"); the destination's directory must exist.
                return dir(parentOf(to)).then(function () {
                    return sourceDir(parentOf(from));
                }).then(function (source) {
                    return new Promise(function (ok, fail) {
                        source.copyTo(from, to, true, ok, fail);
                    });
                });
            },
            list: function (path) {
                return resolve(path).then(function (d) {
                    return new Promise(function (ok, fail) {
                        d.listFiles(function (files) {
                            ok(files.map(function (f) { return f.name; }));
                        }, fail);
                    });
                }, function () { return []; });
            },
            removeDir: function (path) {
                return resolve(parentOf(path)).then(function (parent) {
                    return new Promise(function (ok, fail) {
                        parent.deleteDirectory(parent.fullPath + '/' + nameOf(path), true, ok, fail);
                    });
                }).then(function () {
                    [dirs, sourceDirs].forEach(function (cache) {
                        Object.keys(cache).forEach(function (key) {
                            if (key === path || key.indexOf(path + '/') === 0) delete cache[key];
                        });
                    });
                });
            },
            uri: function (path) {
                return resolve(path, 'r').then(function (file) { return file.toURI(); });
            }
        };
    }

    // --- Sync ------------------------------------------------------------------------------------------------------

    /*
     * options:
     *   webUrl       where the server's jellyfin-web is, e.g. https://mint.tailcda07.ts.net/web
     *   runningBuild the build of the page that is open (never deleted)
     *   shellLevel   the installed shell's level (loader.js)
     *   fs, storage (getItem/setItem/removeItem), fetch, log: replaceable for tests
     */
    function createWebSync(options) {
        var fs = options.fs;
        var storage = options.storage;
        var doFetch = options.fetch;
        var log = options.log || function () {};

        function get(key) {
            try {
                return JSON.parse(storage.getItem(key) || 'null');
            } catch (e) {
                return null;
            }
        }

        function fetchOk(url) {
            return doFetch(url, { cache: 'no-store' }).then(function (response) {
                if (!response.ok) throw new Error(url + ': HTTP ' + response.status);
                return response;
            });
        }

        function readManifest(m) {
            var valid = m && typeof m.build === 'number' && m.build > 0 && m.files && typeof m.files === 'object' &&
                m.files['gvault/tizen-index.html'];
            if (!valid) throw new Error('the manifest is not valid');
            return m;
        }

        // Runs fn on every item, at most `limit` at a time; rejects with the first error.
        function eachLimit(items, limit, fn) {
            return new Promise(function (ok, fail) {
                var next = 0;
                var active = 0;
                var failed = false;
                function start() {
                    if (failed) return;
                    if (next === items.length && active === 0) { ok(); return; }
                    while (active < limit && next < items.length) {
                        active++;
                        fn(items[next++]).then(function () {
                            active--;
                            start();
                        }, function (error) {
                            failed = true;
                            fail(error);
                        });
                    }
                }
                start();
            });
        }

        function download(path, size, hash, attempt) {
            var url = options.webUrl + '/' + path.split('/').map(encodeURIComponent).join('/');
            return fetchOk(url).then(function (response) {
                return response.arrayBuffer();
            }).then(function (buffer) {
                var bytes = new Uint8Array(buffer);
                if (bytes.length !== size) throw new Error(path + ': ' + bytes.length + ' bytes, expected ' + size);
                if (sha256(bytes) !== hash) throw new Error(path + ': SHA-256 does not match');
                return bytes;
            }).catch(function (error) {
                if (attempt >= RETRIES) throw error;
                return download(path, size, hash, attempt + 1);
            });
        }

        function bundledFiles() {
            return fs.readText(BUNDLED_ROOT + '/gvault/manifest.json').then(function (text) {
                return JSON.parse(text).files || {};
            }).catch(function () { return {}; });
        }

        function install(m) {
            var target = CACHE_ROOT + '/' + m.build;
            var previous = get('gvault.web');
            var previousFiles = (previous && get('gvault.web.files')) || {};
            var stats = { copied: 0, downloaded: 0, bytes: 0 };

            return bundledFiles().then(function (bundled) {
                // The server's index.html is the browser one; the TV's is written from gvault/tizen-index.html.
                var paths = Object.keys(m.files).filter(function (path) { return path !== 'index.html'; });
                log('downloading build ' + m.build + ' (' + paths.length + ' files) into ' + target);
                return eachLimit(paths, CONCURRENCY, function (path) {
                    var size = m.files[path][0];
                    var hash = m.files[path][1];
                    var to = target + '/' + path;
                    var have = previousFiles[path];
                    if (previous && have && have[1] === hash) {
                        stats.copied++;
                        return fs.copy(previous.path + '/' + path, to);
                    }
                    if (bundled[path] && bundled[path][1] === hash) {
                        stats.copied++;
                        return fs.copy(BUNDLED_ROOT + '/' + path, to);
                    }
                    return download(path, size, hash, 0).then(function (bytes) {
                        stats.downloaded++;
                        stats.bytes += bytes.length;
                        return fs.writeBytes(to, bytes);
                    });
                });
            }).then(function () {
                return fs.copy(target + '/gvault/tizen-index.html', target + '/index.html');
            }).then(function () {
                return fs.uri(target + '/index.html');
            }).then(function (index) {
                // Recorded only now that the build is complete
                storage.setItem('gvault.web.files', JSON.stringify(m.files));
                storage.setItem('gvault.web', JSON.stringify({
                    build: m.build, versionName: m.versionName, path: target, index: index
                }));
                log('build ' + m.build + ' is ready: ' + stats.downloaded + ' files downloaded (' +
                    Math.round(stats.bytes / 1024) + ' KiB), ' + stats.copied + ' copied');
                return cleanUp(m.build).then(function () {
                    return { state: 'ready', build: m.build, downloaded: stats.downloaded, copied: stats.copied, bytes: stats.bytes };
                });
            });
        }

        // Deletes cached builds other than the new one and the one that is running
        function cleanUp(keep) {
            return fs.list(CACHE_ROOT).then(function (names) {
                var old = names.filter(function (name) {
                    return name !== String(keep) && name !== String(options.runningBuild);
                });
                return Promise.all(old.map(function (name) {
                    return fs.removeDir(CACHE_ROOT + '/' + name).catch(function (error) {
                        log('could not delete ' + name + ': ' + (error && error.message));
                    });
                }));
            });
        }

        /* Resolves with { state: 'current' | 'ready' | 'shell-too-old', … }; rejects when something failed. */
        function run() {
            return fetchOk(options.webUrl + '/gvault/manifest.json').then(function (response) {
                return response.json();
            }).then(readManifest).then(function (m) {
                var cached = get('gvault.web');
                if (m.build <= (options.runningBuild || 0)) return { state: 'current', build: m.build };
                if (cached && cached.build >= m.build) return { state: 'ready', build: cached.build };
                if ((m.minShellLevel || 0) > (options.shellLevel || 0)) {
                    return { state: 'shell-too-old', build: m.build, needs: m.minShellLevel };
                }
                return install(m);
            });
        }

        return { run: run };
    }

    var api = { createWebSync: createWebSync, createTizenFs: createTizenFs, sha256: sha256 };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.GVaultWebSync = api;
    }
})(this);
