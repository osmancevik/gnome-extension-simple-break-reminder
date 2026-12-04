import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {State, IndicatorTone} from './state.js';

const TONE_CLASSES = [
    `sbr-tone-${IndicatorTone.BLUE}`,
    `sbr-tone-${IndicatorTone.RED}`,
    `sbr-tone-${IndicatorTone.GREEN}`,
    `sbr-tone-${IndicatorTone.IDLE}`,
];

function formatDuration(seconds) {
    const clamped = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(clamped / 60);
    const secs = clamped % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Connect a primary click/tap handler compatible with GNOME 45-51.
 * Uses Clutter.ClickGesture on GNOME 49+ and falls back to button-press-event.
 */
export function connectClick(actor, callback) {
    if (typeof Clutter.ClickGesture === 'function') {
        const gesture = new Clutter.ClickGesture();
        gesture.set_recognize_on_press?.(true);
        const id = gesture.connect('recognize', () => callback());
        actor.add_action(gesture);
        return () => {
            gesture.disconnect(id);
            actor.remove_action(gesture);
        };
    }

    const id = actor.connect('button-press-event', (_actor, event) => {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        callback();
        return Clutter.EVENT_STOP;
    });
    return () => actor.disconnect(id);
}

export function getLeftPanelIndex() {
    const activities = Main.panel.statusArea.activities;
    if (activities?.container) {
        const leftBox = Main.panel._leftBox;
        const count = leftBox.get_n_children();
        for (let i = 0; i < count; i++) {
            if (leftBox.get_child_at_index(i) === activities.container)
                return i + 1;
        }
    }

    return 0;
}

export const BreakIndicator = GObject.registerClass(
class BreakIndicator extends PanelMenu.Button {
    _init(timer, onToggle) {
        super._init(0.0, 'Simple Break Reminder', true);

        this._timer = timer;
        this._onToggle = onToggle;

        this.add_style_class_name('sbr-panel-button');

        this._pill = new St.BoxLayout({
            style_class: `sbr-pill sbr-tone-${IndicatorTone.BLUE}`,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._breakLabel = new St.Label({
            style_class: 'sbr-pill-label',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._pill.add_child(this._breakLabel);
        this.add_child(this._pill);

        this._disconnectClick = connectClick(this, () => this._onToggle?.());
        this._stateChangedId = this._timer.connect('state-changed', () => this._updateState());
        this._tickId = this._timer.connect('tick', () => this._updateBreakLabel());

        this._updateState();
    }

    getPillActor() {
        return this._pill;
    }

    setExpanded(expanded) {
        this._pill.opacity = expanded ? 0 : 255;
    }

    _updateState() {
        for (const cls of TONE_CLASSES)
            this._pill.remove_style_class_name(cls);

        this._pill.add_style_class_name(`sbr-tone-${this._timer.indicatorTone}`);

        const inBreak = this._timer.state === State.BREAK;
        if (inBreak) {
            this._pill.add_style_class_name('sbr-pill-break');
            this._breakLabel.show();
            this._updateBreakLabel();
        } else {
            this._pill.remove_style_class_name('sbr-pill-break');
            this._breakLabel.hide();
        }
    }

    _updateBreakLabel() {
        if (this._timer.state !== State.BREAK)
            return;

        this._breakLabel.text = `Break  ${formatDuration(this._timer.remainingSeconds)}`;
    }

    destroy() {
        if (this._disconnectClick) {
            this._disconnectClick();
            this._disconnectClick = null;
        }

        if (this._stateChangedId && this._timer) {
            this._timer.disconnect(this._stateChangedId);
            this._stateChangedId = 0;
        }

        if (this._tickId && this._timer) {
            this._timer.disconnect(this._tickId);
            this._tickId = 0;
        }

        this._onToggle = null;
        this._timer = null;

        super.destroy();
    }
});
