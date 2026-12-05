import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {State, IndicatorTone, TONE_CLASSES, formatDuration} from './state.js';
import {connectClick} from './indicator.js';

const ISLAND_WIDTH = 320;
const HEADER_HEIGHT = 34;
const WORK_MIN = 30;
const WORK_MAX = 90;
const WORK_STEP = 5;
const BREAK_MIN = 5;
const BREAK_MAX = 20;
const BREAK_STEP = 1;

// Report zero minimum size so fixed-width children never expand the shrinking pill.
const ClipBox = GObject.registerClass(
class ClipBox extends St.Widget {
    vfunc_get_preferred_width(_forHeight) {
        return [0, 0];
    }

    vfunc_get_preferred_height(_forWidth) {
        return [0, 0];
    }
});

export class DynamicIsland {
    constructor(settings, timer, indicator) {
        this._settings = settings;
        this._timer = timer;
        this._indicator = indicator;

        this._isOpen = false;
        this._isReminderMode = false;
        this._confirmingReset = false;
        this._resetConfirmTimeoutId = 0;
        this._stageEventId = 0;
        this._repositionIdleId = 0;
        this._lastActionsKey = '';

        this._backdrop = new Clutter.Actor({
            reactive: true,
            visible: false,
        });
        this._disconnectBackdropClick = connectClick(this._backdrop, () => this.close());

        this._container = new St.Widget({
            style_class: `sbr-island sbr-tone-${IndicatorTone.BLUE}`,
            reactive: true,
            visible: false,
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
            }),
        });

        this._headerBar = new St.Widget({
            style_class: 'sbr-header-bar',
            x_expand: true,
            y_expand: false,
            height: HEADER_HEIGHT,
            layout_manager: new Clutter.BinLayout(),
        });

        this._headerClip = new ClipBox({
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._headerContent = new St.BoxLayout({
            style_class: 'sbr-header-content',
            width: ISLAND_WIDTH - 2,
            height: HEADER_HEIGHT,
        });

        this._statusLabel = new St.Label({
            style_class: 'sbr-status-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._timerLabel = new St.Label({
            style_class: 'sbr-header-timer',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._headerContent.add_child(this._statusLabel);
        this._headerContent.add_child(this._timerLabel);
        this._headerClip.add_child(this._headerContent);
        this._headerBar.add_child(this._headerClip);
        this._container.add_child(this._headerBar);

        this._bodyClip = new ClipBox({
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._bodyContent = new St.BoxLayout({
            style_class: 'sbr-island-content',
            orientation: Clutter.Orientation.VERTICAL,
            width: ISLAND_WIDTH - 2,
        });
        this._bodyClip.add_child(this._bodyContent);
        this._container.add_child(this._bodyClip);

        this._buildBody();
        this._bodyContent.add_child(new St.Widget({style_class: 'sbr-divider', x_expand: true}));
        this._buildPreferences();

        Main.uiGroup.add_child(this._backdrop);
        Main.uiGroup.add_child(this._container);

        this._timerHandlerIds = [
            this._timer.connect('state-changed', () => this._syncAll()),
            this._timer.connect('tick', () => this._syncTimerDisplay()),
        ];

        this._settingsHandlerIds = [
            this._settings.connect('changed::work-duration', () => this._syncPreferences()),
            this._settings.connect('changed::break-duration', () => this._syncPreferences()),
            this._settings.connect('changed::sound-enabled', () => this._syncPreferences()),
        ];

        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            if (!this._isOpen)
                return;

            if (this._backdrop.visible)
                this._backdrop.set_size(global.stage.width, global.stage.height);
            this.reposition();
        });

        this._syncAll();
        this._syncPreferences();
    }

    _buildBody() {
        this._actionsRow = new St.BoxLayout({
            style_class: 'sbr-actions-row',
            x_expand: true,
        });
        this._bodyContent.add_child(this._actionsRow);
    }

    _buildPreferences() {
        const prefsBox = new St.BoxLayout({
            style_class: 'sbr-prefs',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._workControl = this._createStepperRow('Work', value => {
            const next = Math.max(WORK_MIN, Math.min(WORK_MAX, value));
            this._settings.set_int('work-duration', next);
        }, WORK_STEP);
        prefsBox.add_child(this._workControl.row);

        this._breakControl = this._createStepperRow('Break', value => {
            const next = Math.max(BREAK_MIN, Math.min(BREAK_MAX, value));
            this._settings.set_int('break-duration', next);
        }, BREAK_STEP);
        prefsBox.add_child(this._breakControl.row);

        const soundRow = new St.BoxLayout({
            style_class: 'sbr-pref-row',
            x_expand: true,
        });
        soundRow.add_child(new St.Label({
            text: 'Sound',
            style_class: 'sbr-pref-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._soundSwitch = new PopupMenu.Switch(this._settings.get_boolean('sound-enabled'));
        this._soundSwitch.reactive = false;
        const soundButton = new St.Button({
            style_class: 'sbr-switch-button',
            child: this._soundSwitch,
            y_align: Clutter.ActorAlign.CENTER,
        });
        soundButton.connect('clicked', () => {
            const current = this._settings.get_boolean('sound-enabled');
            this._settings.set_boolean('sound-enabled', !current);
        });
        soundRow.add_child(soundButton);
        prefsBox.add_child(soundRow);

        this._bodyContent.add_child(prefsBox);
    }

    _createStepperRow(title, onChange, step) {
        const row = new St.BoxLayout({
            style_class: 'sbr-pref-row',
            x_expand: true,
        });

        row.add_child(new St.Label({
            text: title,
            style_class: 'sbr-pref-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const controls = new St.BoxLayout({
            style_class: 'sbr-stepper',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const minusBtn = new St.Button({
            style_class: 'sbr-stepper-button',
            child: new St.Label({
                text: '−',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        const valueLabel = new St.Label({
            style_class: 'sbr-stepper-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const plusBtn = new St.Button({
            style_class: 'sbr-stepper-button',
            child: new St.Label({
                text: '+',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });

        let currentValue = 0;
        minusBtn.connect('clicked', () => onChange(currentValue - step));
        plusBtn.connect('clicked', () => onChange(currentValue + step));

        controls.add_child(minusBtn);
        controls.add_child(valueLabel);
        controls.add_child(plusBtn);
        row.add_child(controls);

        return {
            row,
            update(value, min, max) {
                currentValue = value;
                valueLabel.text = `${value} min`;
                minusBtn.reactive = value > min;
                minusBtn.opacity = value > min ? 255 : 100;
                plusBtn.reactive = value < max;
                plusBtn.opacity = value < max ? 255 : 100;
            },
        };
    }

    _syncAll() {
        this._syncTone();
        this._syncStatus();
        this._syncTimerDisplay();
        this._syncActions();

        if (this._isOpen && this._isReminderMode &&
            this._timer.state !== State.WAITING_BREAK &&
            this._timer.state !== State.WAITING_WORK) {
            this.close();
            return;
        }

        if (this._isOpen)
            this.reposition();
    }

    _syncTone() {
        const toneClass = `sbr-tone-${this._timer.indicatorTone}`;
        for (const cls of TONE_CLASSES)
            this._container.remove_style_class_name(cls);
        this._container.add_style_class_name(toneClass);
    }

    _syncStatus() {
        const {state, postponeCount, isBreakExtended} = this._timer;

        if (state === State.WORK)
            this._statusLabel.text = postponeCount > 0 ? `Working · ${postponeCount}/3` : 'Working';
        else if (state === State.WAITING_BREAK)
            this._statusLabel.text = postponeCount > 0 ? `Break Ready · ${postponeCount}/3` : 'Time for a Break';
        else if (state === State.BREAK)
            this._statusLabel.text = isBreakExtended ? 'Break · Extended' : 'Break';
        else if (state === State.WAITING_WORK)
            this._statusLabel.text = 'Break Complete';
        else
            this._statusLabel.text = 'Paused';
    }

    _syncTimerDisplay() {
        const {state, remainingSeconds} = this._timer;
        if (state === State.IDLE && remainingSeconds <= 0)
            this._timerLabel.text = '--:--';
        else
            this._timerLabel.text = formatDuration(remainingSeconds);
    }

    _clearResetConfirmation() {
        this._confirmingReset = false;
        if (this._resetConfirmTimeoutId) {
            GLib.Source.remove(this._resetConfirmTimeoutId);
            this._resetConfirmTimeoutId = 0;
        }
    }

    _startResetConfirmation() {
        this._clearResetConfirmation();
        this._confirmingReset = true;
        this._resetConfirmTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            this._resetConfirmTimeoutId = 0;
            this._confirmingReset = false;
            this._syncActions();
            return GLib.SOURCE_REMOVE;
        });
        this._syncActions();
    }

    _syncActions() {
        if (this._timer.state !== State.WORK && this._confirmingReset)
            this._clearResetConfirmation();

        const key = `${this._timer.state}:${this._timer.canPostpone}:${this._confirmingReset}`;
        if (key === this._lastActionsKey)
            return;
        this._lastActionsKey = key;

        this._actionsRow.destroy_all_children();

        const {state, canPostpone} = this._timer;
        if (state === State.WORK) {
            if (this._confirmingReset) {
                this._addActionButton('Confirm Reset', 'sbr-button-danger', () => {
                    this._clearResetConfirmation();
                    this._timer.resetWorkTimer();
                    this._syncActions();
                });
                this._addActionButton('Cancel', 'sbr-button-secondary', () => {
                    this._clearResetConfirmation();
                    this._syncActions();
                });
            } else {
                this._addActionButton('Reset', 'sbr-button-secondary', () => this._startResetConfirmation());
                this._addActionButton('Pause', 'sbr-button-secondary', () => this._timer.setIdle(true));
            }
        } else if (state === State.BREAK) {
            this._addActionButton('End Break Early', 'sbr-button-secondary', () => this._timer.endBreakEarly());
            this._addActionButton('Pause', 'sbr-button-secondary', () => this._timer.setIdle(true));
        } else if (state === State.IDLE) {
            this._addActionButton('Resume', 'sbr-button-primary', () => this._timer.setIdle(false));
        } else if (state === State.WAITING_BREAK) {
            this._addActionButton('Start Break', 'sbr-button-primary', () => {
                this._timer.startBreak();
                this.close();
            });
            if (canPostpone) {
                this._addActionButton('Postpone (+5m)', 'sbr-button-secondary', () => {
                    this._timer.postponeBreak();
                    this.close();
                });
            } else {
                this._addActionButton('Skip Break', 'sbr-button-secondary', () => {
                    this._timer.skipBreak();
                    this.close();
                });
            }
        } else if (state === State.WAITING_WORK) {
            this._addActionButton('Resume Work', 'sbr-button-primary', () => {
                this._timer.resumeWork();
                this.close();
            });
            this._addActionButton('Extend (+10m)', 'sbr-button-secondary', () => {
                this._timer.extendBreak();
                this.close();
            });
        }
    }

    _addActionButton(label, variantClass, onClick) {
        const button = new St.Button({
            style_class: `sbr-button ${variantClass}`,
            x_expand: true,
            child: new St.Label({
                text: label,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        button.connect('clicked', onClick);
        this._actionsRow.add_child(button);
    }

    _syncPreferences() {
        this._workControl.update(this._settings.get_int('work-duration'), WORK_MIN, WORK_MAX);
        this._breakControl.update(this._settings.get_int('break-duration'), BREAK_MIN, BREAK_MAX);
        this._soundSwitch.state = this._settings.get_boolean('sound-enabled');
    }

    _getAnchorGeometry() {
        const pill = this._indicator.getPillActor();
        const [pillX, allocPillY] = pill.get_transformed_position();
        const [allocPillW, allocPillH] = pill.get_transformed_size();
        const [, natPillW] = pill.get_preferred_width(-1);
        const [, natPillH] = pill.get_preferred_height(-1);
        const monitor = Main.layoutManager.primaryMonitor ?? {
            x: 0,
            y: 0,
            width: global.stage.width,
            height: global.stage.height,
        };

        const pillW = Math.max(Math.round(natPillW || allocPillW), 1);
        const pillH = Math.max(Math.round(natPillH || allocPillH), 1);
        const pillY = pillH !== Math.round(allocPillH)
            ? Math.round(monitor.y + (Main.panel.height - pillH) / 2)
            : Math.round(allocPillY);

        const targetW = ISLAND_WIDTH;
        const [, bodyNatH] = this._bodyContent.get_preferred_height(ISLAND_WIDTH - 2);
        const targetH = HEADER_HEIGHT + Math.ceil(bodyNatH) + 2;

        const minX = monitor.x + 8;
        const maxX = monitor.x + monitor.width - targetW - 8;
        const targetX = Math.round(Math.max(minX, Math.min(maxX, pillX)));

        const panelHeight = Main.layoutManager.panelBox?.height || Main.panel.height || 0;
        const targetY = Math.round(monitor.y + panelHeight + 6);

        return {
            pillX: Math.round(pillX),
            pillY,
            pillW,
            pillH,
            targetX,
            targetY,
            targetW,
            targetH,
        };
    }

    _disconnectStageEscape() {
        if (this._stageEventId) {
            global.stage.disconnect(this._stageEventId);
            this._stageEventId = 0;
        }
    }

    _configureDismissal(dismissOnOutsideClick) {
        this._isReminderMode = !dismissOnOutsideClick;
        this._disconnectStageEscape();
        if (!dismissOnOutsideClick) {
            this._backdrop.hide();
            return;
        }

        this._backdrop.set_position(0, 0);
        this._backdrop.set_size(global.stage.width, global.stage.height);
        this._backdrop.show();

        this._stageEventId = global.stage.connect('captured-event', (_stage, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    open(options = {}) {
        const dismissOnOutsideClick = options.dismissOnOutsideClick ?? true;

        if (!this._isOpen)
            this._clearResetConfirmation();

        this._syncAll();
        this._syncPreferences();

        if (this._isOpen) {
            this._configureDismissal(dismissOnOutsideClick);
            return;
        }

        this._container.remove_all_transitions();
        this._headerBar.remove_all_transitions();
        this._headerContent.remove_all_transitions();
        this._bodyContent.remove_all_transitions();

        this._configureDismissal(dismissOnOutsideClick);

        this._bodyClip.show();

        // Show container before measuring so St resolves theme styles cleanly.
        this._container.opacity = 0;
        this._container.show();

        const {
            pillX,
            pillY,
            pillW,
            pillH,
            targetX,
            targetY,
            targetW,
            targetH,
        } = this._getAnchorGeometry();

        const collapsedHeaderH = Math.max(1, pillH - 2);

        this._container.set_position(pillX, pillY);
        this._container.set_size(pillW, pillH);
        this._container.opacity = 255;

        this._headerBar.height = collapsedHeaderH;
        this._headerContent.opacity = 0;

        this._bodyContent.opacity = 0;
        this._bodyContent.translation_y = -8;

        this._indicator.setExpanded(true);
        this._isOpen = true;

        this._container.ease({
            x: targetX,
            y: targetY,
            width: targetW,
            duration: 420,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });

        this._container.ease({
            height: targetH,
            delay: 45,
            duration: 410,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });

        this._headerBar.ease({
            height: HEADER_HEIGHT,
            delay: 45,
            duration: 320,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });

        this._headerContent.ease({
            opacity: 255,
            delay: 130,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._bodyContent.ease({
            opacity: 255,
            translation_y: 0,
            delay: 165,
            duration: 230,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    close() {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._isReminderMode = false;
        this._clearResetConfirmation();
        this._disconnectStageEscape();
        this._backdrop.hide();

        const {pillX, pillY, pillW, pillH} = this._getAnchorGeometry();

        this._container.remove_all_transitions();
        this._headerBar.remove_all_transitions();
        this._headerContent.remove_all_transitions();
        this._bodyContent.remove_all_transitions();

        this._headerContent.ease({
            opacity: 0,
            duration: 95,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });

        const collapsedHeaderH = Math.max(1, pillH - 2);

        this._bodyContent.ease({
            opacity: 0,
            translation_y: -6,
            duration: 105,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen)
                    this._bodyClip.hide();
            },
        });

        this._container.ease({
            height: pillH,
            duration: 300,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
        });

        this._headerBar.ease({
            height: collapsedHeaderH,
            delay: 35,
            duration: 265,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
        });

        this._container.ease({
            x: pillX,
            y: pillY,
            width: pillW,
            delay: 70,
            duration: 310,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUINT,
            onComplete: () => {
                if (this._isOpen)
                    return;

                this._indicator?.setExpanded(false);
                this._container.hide();
                this._container.set_size(-1, -1);
                this._headerBar.height = HEADER_HEIGHT;
            },
        });
    }

    reposition() {
        if (!this._isOpen)
            return;

        if (this._repositionIdleId) {
            GLib.Source.remove(this._repositionIdleId);
            this._repositionIdleId = 0;
        }

        this._repositionIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._repositionIdleId = 0;
            if (!this._isOpen)
                return GLib.SOURCE_REMOVE;

            const {targetX, targetY, targetW, targetH} = this._getAnchorGeometry();
            this._container.ease({
                x: targetX,
                y: targetY,
                width: targetW,
                height: targetH,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    get isOpen() {
        return this._isOpen;
    }

    destroy() {
        this._isOpen = false;
        this._clearResetConfirmation();
        this._disconnectStageEscape();

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }

        if (this._repositionIdleId) {
            GLib.Source.remove(this._repositionIdleId);
            this._repositionIdleId = 0;
        }

        if (this._disconnectBackdropClick) {
            this._disconnectBackdropClick();
            this._disconnectBackdropClick = null;
        }

        if (this._timer) {
            for (const id of this._timerHandlerIds)
                this._timer.disconnect(id);
        }
        this._timerHandlerIds = [];

        if (this._settings) {
            for (const id of this._settingsHandlerIds)
                this._settings.disconnect(id);
        }
        this._settingsHandlerIds = [];

        this._container.remove_all_transitions();
        this._headerBar.remove_all_transitions();
        this._headerContent.remove_all_transitions();
        this._bodyContent.remove_all_transitions();

        this._indicator?.setExpanded(false);

        Main.uiGroup.remove_child(this._container);
        Main.uiGroup.remove_child(this._backdrop);
        this._container.destroy();
        this._backdrop.destroy();

        this._indicator = null;
        this._timer = null;
        this._settings = null;
    }
}
