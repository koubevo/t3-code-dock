import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const PS = ['/usr/bin/ps', '-eo', 'pid=,etimes=,args='];

function duration(seconds) {
    if (seconds < 60)
        return `${seconds} s`;
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)} min`;
    return `${Math.floor(seconds / 3600)} h ${Math.floor(seconds % 3600 / 60)} min`;
}

function inspectWorker(pid, seconds) {
    const sessionPaths = [];
    let threadId = null;

    try {
        const files = Gio.File.new_for_path(`/proc/${pid}/fd`).enumerate_children(
            'standard::symlink-target',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null,
        );
        let file;
        while ((file = files.next_file(null))) {
            const target = file.get_symlink_target() ?? '';
            if (target.includes('/.codex/sessions/') && target.endsWith('.jsonl')) {
                sessionPaths.push(target);
            }
        }
        files.close(null);
    } catch (_) {
        // A process can disappear between ps and /proc inspection.
    }

    let running = false;
    let completed = false;
    for (const sessionPath of sessionPaths) {
        try {
            const file = Gio.File.new_for_path(sessionPath);
            const size = file.query_info(
                'standard::size', Gio.FileQueryInfoFlags.NONE, null,
            ).get_size();
            const stream = file.read(null);
            stream.seek(Math.max(0, size - 65536), GLib.SeekType.SET, null);
            const input = new Gio.DataInputStream({base_stream: stream});
            let lastStarted = -1;
            let lastComplete = -1;
            let position = 0;
            while (true) {
                const [line] = input.read_line_utf8(null);
                if (line === null)
                    break;
                try {
                    const event = JSON.parse(line);
                    const kind = event.type === 'event_msg' ? event.payload?.type : null;
                    if (kind === 'task_started')
                        lastStarted = position;
                    if (kind === 'task_complete')
                        lastComplete = position;
                } catch (_) {
                    // The first line can be partial after seeking into the tail.
                }
                position++;
            }
            input.close(null);
            const sessionRunning = lastComplete === -1 || lastStarted > lastComplete;
            if (sessionRunning) {
                running = true;
                threadId = sessionPath.match(/([0-9a-f-]{36})\.jsonl$/)?.[1] ?? null;
            } else {
                completed = true;
                threadId ??= sessionPath.match(/([0-9a-f-]{36})\.jsonl$/)?.[1] ?? null;
            }
        } catch (_) {
            // Treat an unreadable session as idle, never as running.
        }
    }

    let cwd = '';
    try {
        cwd = GLib.file_read_link(`/proc/${pid}/cwd`);
    } catch (_) {
        // Keep the fallback title below.
    }

    return {
        pid,
        seconds,
        running,
        completed,
        threadId,
        project: cwd ? GLib.path_get_basename(cwd) : `worker ${pid}`,
    };
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'T3 Code status', false);
        this._workers = [];
        this._finished = new Set();
        this._initialized = false;
        this._busy = false;

        this._capsule = new St.BoxLayout({
            style_class: 't3ti-panel t3ti-idle',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label = new St.Label({
            text: 'T3',
            style_class: 't3ti-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._capsule.add_child(this._label);
        this.add_child(this._capsule);

        this._focusSignal = global.display.connect('notify::focus-window', () => {
            const window = global.display.focus_window;
            const identity = [
                window?.get_wm_class(),
                window?.get_wm_class_instance(),
                window?.get_gtk_application_id(),
            ].filter(Boolean).join(' ').toLowerCase();
            if (identity.includes('t3code') && this._finished.size) {
                this._finished.clear();
                this._render();
            }
        });

        this.refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    refresh() {
        if (this._busy)
            return;
        this._busy = true;

        try {
            const process = Gio.Subprocess.new(
                PS,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            );
            process.communicate_utf8_async(null, null, (source, result) => {
                try {
                    const [, stdout] = source.communicate_utf8_finish(result);
                    const previous = new Map(this._workers.map(w => [w.pid, w]));
                    const rawWorkers = stdout.split('\n').flatMap(line => {
                        if (!line.includes('codex app-server') ||
                            !line.includes('mcp_servers.t3-code'))
                            return [];
                        const match = line.trim().match(/^(\d+)\s+(\d+)\s+/);
                        return match ? [inspectWorker(Number(match[1]), Number(match[2]))] : [];
                    });
                    const uniqueWorkers = new Map();
                    for (const worker of rawWorkers) {
                        const key = worker.threadId ?? `pid:${worker.pid}`;
                        if (!uniqueWorkers.has(key) || worker.running)
                            uniqueWorkers.set(key, worker);
                    }
                    const workers = [...uniqueWorkers.values()];

                    if (this._initialized) {
                        for (const worker of workers) {
                            if (previous.get(worker.pid)?.running && !worker.running)
                                this._finished.add(worker.pid);
                            if (worker.running)
                                this._finished.delete(worker.pid);
                        }
                    }
                    const pids = new Set(workers.map(w => w.pid));
                    for (const pid of this._finished) {
                        if (!pids.has(pid))
                            this._finished.delete(pid);
                    }

                    this._workers = workers;
                    this._initialized = true;
                    this._render();
                } catch (error) {
                    console.error(`[T3 indicator] ${error}`);
                } finally {
                    this._busy = false;
                }
            });
        } catch (error) {
            this._busy = false;
            console.error(`[T3 indicator] ${error}`);
        }
    }

    _render() {
        const running = this._workers.filter(w => w.running).length;
        const finished = this._finished.size;
        let state = 'idle';

        if (running) {
            state = 'running';
        }
        if (finished) {
            state = 'finished';
        }

        this._label.text = 'T3';
        this._capsule.set_style_class_name(`t3ti-panel t3ti-${state}`);
        this._renderMenu(running, finished);
    }

    _renderMenu(running, finished) {
        this.menu.removeAll();
        const visibleWorkers = this._workers.filter(
            worker => worker.running || this._finished.has(worker.pid),
        );

        const header = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const box = new St.BoxLayout({vertical: true, style_class: 't3ti-header'});
        box.add_child(new St.Label({text: 'T3 CODE', style_class: 't3ti-kicker'}));
        box.add_child(new St.Label({
            text: finished ? `${finished} FINISHED — READY FOR REVIEW` :
                running ? `${running} RUNNING` :
                this._workers.length ? 'ALL QUIET' : 'APP IS OFFLINE',
            style_class: 't3ti-title',
        }));
        header.add_child(box);
        this.menu.addMenuItem(header);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        for (const worker of visibleWorkers) {
            const done = this._finished.has(worker.pid);
            const item = new PopupMenu.PopupBaseMenuItem();
            const row = new St.BoxLayout({style_class: 't3ti-row'});
            const identity = new St.BoxLayout({vertical: true, x_expand: true});
            identity.add_child(new St.Label({
                text: worker.project.toUpperCase(),
                style_class: 't3ti-worker',
            }));
            identity.add_child(new St.Label({
                text: worker.running ? `Running · connected ${duration(worker.seconds)}` :
                    done ? 'Finished · click to open T3' : 'Ready',
                style_class: 't3ti-meta',
            }));
            row.add_child(identity);
            row.add_child(new St.Label({
                text: worker.running ? 'RUNNING' : done ? 'FINISHED' : 'IDLE',
                style_class: `t3ti-status ${worker.running ? 't3ti-status-running' :
                    done ? 't3ti-status-finished' : ''}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            item.add_child(row);
            item.connect('activate', () => this._openT3(worker.pid));
            this.menu.addMenuItem(item);
        }

        if (!this._workers.length) {
            const open = new PopupMenu.PopupMenuItem('OPEN T3 CODE');
            open.label.add_style_class_name('t3ti-open');
            open.connect('activate', () => this._openT3());
            this.menu.addMenuItem(open);
        }
    }

    _openT3(pid = null) {
        if (pid !== null)
            this._finished.delete(pid);
        Gio.DesktopAppInfo.new('t3-code.desktop')?.launch([], null);
        this._render();
    }

    destroy() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        if (this._focusSignal)
            global.display.disconnect(this._focusSignal);
        super.destroy();
    }
});

export default class T3ThreadIndicatorExtension extends Extension {
    enable() {
        this._indicator = new Indicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
