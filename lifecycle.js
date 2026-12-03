import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {State, AUTO_RESET_THRESHOLD_SECONDS} from './state.js';

export function getCurrentTimestampSeconds() {
    return Math.floor(GLib.get_real_time() / 1_000_000);
}

export class SystemLifecycle {
    constructor(settings, timer, options = {}) {
        this._settings = settings;
        this._timer = timer;
        this._systemBus = options.systemBus ?? Gio.DBus.system;
        this._sessionBus = options.sessionBus ?? Gio.DBus.session;
        this._getNowSeconds = options.getNowSeconds ?? getCurrentTimestampSeconds;

        this._sleepSubId = 0;
        this._screenSaverSubId = 0;
        this._interruptedAt = 0;
    }

    start() {
        this.recordActiveTimestamp();

        try {
            this._sleepSubId = this._systemBus.signal_subscribe(
                'org.freedesktop.login1',
                'org.freedesktop.login1.Manager',
                'PrepareForSleep',
                '/org/freedesktop/login1',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    const [goingToSleep] = params.deepUnpack();
                    this._onInterruptionChanged(Boolean(goingToSleep));
                }
            );
        } catch (e) {
            console.warn(`SimpleBreakReminder: Failed to subscribe to login1 PrepareForSleep: ${e.message}`);
        }

        try {
            this._screenSaverSubId = this._sessionBus.signal_subscribe(
                'org.gnome.ScreenSaver',
                'org.gnome.ScreenSaver',
                'ActiveChanged',
                '/org/gnome/ScreenSaver',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    const [isLocked] = params.deepUnpack();
                    this._onInterruptionChanged(Boolean(isLocked));
                }
            );
        } catch (e) {
            console.warn(`SimpleBreakReminder: Failed to subscribe to ScreenSaver ActiveChanged: ${e.message}`);
        }
    }

    recordActiveTimestamp() {
        const now = this._getNowSeconds();
        this._settings.set_int64('last-active-timestamp', now);
        return now;
    }

    _onInterruptionChanged(interrupted) {
        if (interrupted) {
            this._interruptedAt = this.recordActiveTimestamp();
            return;
        }

        const now = this._getNowSeconds();
        const startedAt = this._interruptedAt || this._settings.get_int64('last-active-timestamp');
        this._interruptedAt = 0;
        this._settings.set_int64('last-active-timestamp', now);

        const elapsed = startedAt > 0 ? Math.max(0, now - startedAt) : 0;
        this.handleResume(elapsed);
    }

    handleResume(elapsedSeconds) {
        const state = this._timer.state;
        if (state === State.IDLE)
            return;

        if (state === State.WORK || state === State.WAITING_BREAK) {
            if (elapsedSeconds >= AUTO_RESET_THRESHOLD_SECONDS)
                this._timer.resetWorkTimer();
            return;
        }

        if (state === State.BREAK) {
            if (elapsedSeconds >= AUTO_RESET_THRESHOLD_SECONDS ||
                elapsedSeconds >= this._timer.remainingSeconds) {
                this._timer.resumeWork();
            } else if (elapsedSeconds > 0) {
                const snapshot = this._timer.getSnapshot();
                this._timer.restoreSnapshot({
                    ...snapshot,
                    remainingSeconds: snapshot.remainingSeconds - elapsedSeconds,
                });
            }
            return;
        }

        if (state === State.WAITING_WORK && elapsedSeconds >= AUTO_RESET_THRESHOLD_SECONDS)
            this._timer.resumeWork();
    }

    restoreAfterLock(snapshot) {
        const now = this._getNowSeconds();
        this._settings.set_int64('last-active-timestamp', now);
        const elapsed = snapshot.timestamp > 0 ? Math.max(0, now - snapshot.timestamp) : 0;

        if (snapshot.state === State.IDLE) {
            this._timer.restoreSnapshot(snapshot);
            return;
        }

        if (snapshot.state === State.WORK || snapshot.state === State.WAITING_BREAK) {
            if (elapsed >= AUTO_RESET_THRESHOLD_SECONDS)
                this._timer.start();
            else
                this._timer.restoreSnapshot(snapshot);
            return;
        }

        if (snapshot.state === State.BREAK) {
            if (elapsed >= AUTO_RESET_THRESHOLD_SECONDS || elapsed >= snapshot.remainingSeconds) {
                this._timer.start();
            } else {
                this._timer.restoreSnapshot({
                    ...snapshot,
                    remainingSeconds: snapshot.remainingSeconds - elapsed,
                });
            }
            return;
        }

        if (snapshot.state === State.WAITING_WORK) {
            if (elapsed >= AUTO_RESET_THRESHOLD_SECONDS)
                this._timer.start();
            else
                this._timer.restoreSnapshot(snapshot);
        }
    }

    destroy() {
        if (this._sleepSubId && this._systemBus) {
            this._systemBus.signal_unsubscribe(this._sleepSubId);
            this._sleepSubId = 0;
        }

        if (this._screenSaverSubId && this._sessionBus) {
            this._sessionBus.signal_unsubscribe(this._screenSaverSubId);
            this._screenSaverSubId = 0;
        }

        this._systemBus = null;
        this._sessionBus = null;
        this._timer = null;
        this._settings = null;
    }
}
