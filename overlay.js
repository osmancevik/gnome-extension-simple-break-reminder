import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {State} from './state.js';

export class BreakDimmingOverlay {
    constructor(timer) {
        this._timer = timer;
        this._active = false;

        this._overlay = new St.Widget({
            style_class: 'sbr-dim-overlay',
            reactive: false,
            can_focus: false,
            visible: false,
            opacity: 0,
        });

        // Keep top panel, Dynamic Island, and floating notice bright above the dim layer.
        if (Main.layoutManager.panelBox?.get_parent() === Main.uiGroup)
            Main.uiGroup.insert_child_below(this._overlay, Main.layoutManager.panelBox);
        else
            Main.uiGroup.insert_child_above(this._overlay, global.window_group);

        this._syncGeometry();

        this._monitorsChangedId = Main.layoutManager.connect(
            'monitors-changed', () => this._syncGeometry());
        this._stateChangedId = this._timer.connect(
            'state-changed', () => this._syncState());

        this._syncState();
    }

    _syncGeometry() {
        this._overlay.set_position(0, 0);
        this._overlay.set_size(global.stage.width, global.stage.height);
    }

    _syncState() {
        const shouldDim = this._timer.state === State.BREAK;
        if (shouldDim === this._active)
            return;

        this._active = shouldDim;
        this._overlay.remove_all_transitions();

        if (shouldDim) {
            this._syncGeometry();
            this._overlay.show();
            this._overlay.ease({
                opacity: 255,
                duration: 500,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._overlay.ease({
                opacity: 0,
                duration: 360,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    if (!this._active)
                        this._overlay.hide();
                },
            });
        }
    }

    destroy() {
        this._active = false;

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }

        if (this._stateChangedId && this._timer) {
            this._timer.disconnect(this._stateChangedId);
            this._stateChangedId = 0;
        }

        this._overlay.remove_all_transitions();
        this._overlay.get_parent()?.remove_child(this._overlay);
        this._overlay.destroy();
        this._overlay = null;
        this._timer = null;
    }
}
