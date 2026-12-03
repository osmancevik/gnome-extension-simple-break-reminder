import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {BreakTimer} from './timer.js';

export default class SimpleBreakReminderExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timer = new BreakTimer(this._settings);
        this._timer.start();
    }

    disable() {
        this._timer?.destroy();
        this._timer = null;
        this._settings = null;
    }
}
