import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BreakTimer} from './timer.js';
import {SystemLifecycle} from './lifecycle.js';

export default class SimpleBreakReminderExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timer = new BreakTimer(this._settings);
        this._lifecycle = new SystemLifecycle(this._settings, this._timer);

        // Preserve timer state across short in-session locks; always start fresh on login/reboot.
        const lockSnapshot = this._lockSnapshot ?? null;
        this._lockSnapshot = null;

        if (lockSnapshot)
            this._lifecycle.restoreAfterLock(lockSnapshot);
        else
            this._timer.start();

        this._lifecycle.start();
    }

    disable() {
        if (this._timer && this._lifecycle && Main.sessionMode.isLocked) {
            const timestamp = this._lifecycle.recordActiveTimestamp();
            this._lockSnapshot = {
                ...this._timer.getSnapshot(),
                timestamp,
            };
        } else {
            this._lockSnapshot = null;
        }

        this._lifecycle?.destroy();
        this._lifecycle = null;

        this._timer?.destroy();
        this._timer = null;

        this._settings = null;
    }
}
