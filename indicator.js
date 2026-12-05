import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {State, IndicatorTone, TONE_CLASSES, formatDuration, getWorkStatusLabel} from './state.js';

// Use ClickGesture on GNOME 49+ with button-press fallback for GNOME 45-48.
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
    _init(settings, timer, onToggle) {
        super._init(0.0, 'Simple Break Reminder', true);

        this._settings = settings;
        this._timer = timer;
        this._onToggle = onToggle;

        this.add_style_class_name('sbr-panel-button');

        this._pill = new St.BoxLayout({
            style_class: `sbr-pill sbr-tone-${IndicatorTone.BLUE}`,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._pillLabel = new St.Label({
            style_class: 'sbr-pill-label',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._pill.add_child(this._pillLabel);
        this.add_child(this._pill);

        this._disconnectClick = connectClick(this, () => this._onToggle?.());
        this._stateChangedId = this._timer.connect('state-changed', () => this._updateState());
        this._tickId = this._timer.connect('tick', () => this._updateLabel());
        this._showLabelChangedId = this._settings.connect('changed::show-panel-label', () => this._updateState());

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

        const showLabel = this._settings.get_boolean('show-panel-label');
        if (showLabel) {
            this._pill.add_style_class_name('sbr-pill-expanded');
            this._pillLabel.show();
            this._updateLabel();
        } else {
            this._pill.remove_style_class_name('sbr-pill-expanded');
            this._pillLabel.hide();
        }
    }

    _updateLabel() {
        if (!this._settings?.get_boolean('show-panel-label'))
            return;

        const {state, remainingSeconds, postponeCount} = this._timer;
        const timeText = state === State.IDLE && remainingSeconds <= 0
            ? '--:--'
            : formatDuration(remainingSeconds);

        let statusText;
        if (state === State.WORK)
            statusText = getWorkStatusLabel(postponeCount);
        else if (state === State.BREAK)
            statusText = 'Break';
        else if (state === State.IDLE)
            statusText = 'Paused';
        else if (state === State.WAITING_BREAK) {
            if (postponeCount >= 3)
                statusText = 'Posture Failure';
            else if (postponeCount === 2)
                statusText = 'Overtime';
            else
                statusText = 'Break Ready';
        }
        else
            statusText = 'Break Done';

        this._pillLabel.text = `${statusText}  ${timeText}`;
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

        if (this._showLabelChangedId && this._settings) {
            this._settings.disconnect(this._showLabelChangedId);
            this._showLabelChangedId = 0;
        }

        this._onToggle = null;
        this._timer = null;
        this._settings = null;

        super.destroy();
    }
});
