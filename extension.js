import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BreakTimer} from './timer.js';
import {SystemLifecycle} from './lifecycle.js';
import {BreakIndicator, getLeftPanelIndex} from './indicator.js';
import {DynamicIsland} from './island.js';
import {BreakDimmingOverlay} from './overlay.js';
import {NotificationController} from './notifications.js';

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

        this._indicator = new BreakIndicator(this._settings, this._timer, () => {
            this._notifications?.hideFloatingNotice();
            this._island?.toggle();
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator, getLeftPanelIndex(), 'left');

        this._island = new DynamicIsland(this._settings, this._timer, this._indicator);
        this._overlay = new BreakDimmingOverlay(this._timer);
        this._notifications = new NotificationController(
            this.dir, this._settings, this._timer, this._island);

        if (lockSnapshot)
            this._notifications.syncPendingReminder();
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

        this._notifications?.destroy();
        this._notifications = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._island?.destroy();
        this._island = null;

        this._indicator?.destroy();
        this._indicator = null;

        this._lifecycle?.destroy();
        this._lifecycle = null;

        this._timer?.destroy();
        this._timer = null;

        this._settings = null;
    }
}
