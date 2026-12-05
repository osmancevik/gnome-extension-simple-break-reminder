import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {State, IndicatorTone, TONE_CLASSES, formatDuration, getWorkStatusLabel} from './state.js';
import {connectClick} from './indicator.js';

const ISLAND_WIDTH = 320;
const HEADER_HEIGHT = 34;
const ACTIONS_BUTTON_SPACING = 8;
const ACTIONS_BUTTON_FALLBACK_HPAD = 28;
const ACTIONS_BUTTON_FALLBACK_VPAD = 16;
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
        this._actionButtons = [];
        this._exitingActionButtons = new Set();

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
            this._settings.connect('changed::show-panel-label', () => this._syncPreferences()),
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
        this._actionsContainer = new St.Widget({
            style_class: 'sbr-actions-container',
            x_expand: true,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._bodyContent.add_child(this._actionsContainer);
    }

    _buildPreferences() {
        const prefsBox = new St.BoxLayout({
            style_class: 'sbr-prefs',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._workControl = this._createStepperRow('Work', (current, direction) => {
            let next;
            if (direction < 0)
                next = current <= WORK_MIN ? 0 : Math.max(WORK_MIN, current - WORK_STEP);
            else
                next = current === 0 ? WORK_MIN : Math.min(WORK_MAX, current + WORK_STEP);
            this._settings.set_int('work-duration', next);
        });
        prefsBox.add_child(this._workControl.row);

        this._breakControl = this._createStepperRow('Break', (current, direction) => {
            let next;
            if (direction < 0)
                next = current <= BREAK_MIN ? 0 : Math.max(BREAK_MIN, current - BREAK_STEP);
            else
                next = current === 0 ? BREAK_MIN : Math.min(BREAK_MAX, current + BREAK_STEP);
            this._settings.set_int('break-duration', next);
        });
        prefsBox.add_child(this._breakControl.row);

        const soundControl = this._createSwitchRow('Sound', 'sound-enabled');
        this._soundSwitch = soundControl.toggle;
        prefsBox.add_child(soundControl.row);

        const panelLabelControl = this._createSwitchRow('Panel Timer', 'show-panel-label');
        this._panelLabelSwitch = panelLabelControl.toggle;
        prefsBox.add_child(panelLabelControl.row);

        this._bodyContent.add_child(prefsBox);
    }

    _createSwitchRow(title, settingKey) {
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
        const toggle = new PopupMenu.Switch(this._settings.get_boolean(settingKey));
        toggle.reactive = false;
        const button = new St.Button({
            style_class: 'sbr-switch-button',
            child: toggle,
            y_align: Clutter.ActorAlign.CENTER,
        });
        button.connect('clicked', () => {
            const current = this._settings.get_boolean(settingKey);
            this._settings.set_boolean(settingKey, !current);
        });
        row.add_child(button);
        return {row, toggle};
    }

    _createStepperRow(title, onStep) {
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
        minusBtn.connect('clicked', () => onStep(currentValue, -1));
        plusBtn.connect('clicked', () => onStep(currentValue, 1));

        controls.add_child(minusBtn);
        controls.add_child(valueLabel);
        controls.add_child(plusBtn);
        row.add_child(controls);

        return {
            row,
            update(value, min, max) {
                currentValue = value;
                valueLabel.text = value === 0 ? '10 sec' : `${value} min`;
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
            this._statusLabel.text = getWorkStatusLabel(postponeCount);
        else if (state === State.WAITING_BREAK) {
            if (postponeCount >= 3)
                this._statusLabel.text = 'Posture Failure';
            else if (postponeCount === 2)
                this._statusLabel.text = 'Overtime';
            else
                this._statusLabel.text = 'Time for a Break';
        }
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

    _getActionSpecs() {
        const {state, canPostpone} = this._timer;
        if (state === State.WORK) {
            if (this._confirmingReset) {
                return [
                    {
                        label: 'Confirm Reset',
                        variantClass: 'sbr-button-danger',
                        onClick: () => {
                            this._clearResetConfirmation();
                            this._timer.resetWorkTimer();
                            this._syncActions();
                        },
                    },
                    {
                        label: 'Cancel',
                        variantClass: 'sbr-button-secondary',
                        onClick: () => {
                            this._clearResetConfirmation();
                            this._syncActions();
                        },
                    },
                ];
            }

            return [
                {
                    label: 'Reset',
                    variantClass: 'sbr-button-secondary',
                    onClick: () => this._startResetConfirmation(),
                },
                {
                    label: 'Pause',
                    variantClass: 'sbr-button-secondary',
                    onClick: () => this._timer.setIdle(true),
                },
            ];
        }

        if (state === State.BREAK) {
            return [
                {
                    label: 'End Break Early',
                    variantClass: 'sbr-button-secondary',
                    onClick: () => this._timer.endBreakEarly(),
                },
                {
                    label: 'Pause',
                    variantClass: 'sbr-button-secondary',
                    onClick: () => this._timer.setIdle(true),
                },
            ];
        }

        if (state === State.IDLE) {
            return [
                {
                    label: 'Resume',
                    variantClass: 'sbr-button-primary',
                    onClick: () => this._timer.setIdle(false),
                },
            ];
        }

        if (state === State.WAITING_BREAK) {
            return [
                {
                    label: 'Start Break',
                    variantClass: 'sbr-button-primary',
                    onClick: () => {
                        this._timer.startBreak();
                        this.close();
                    },
                },
                canPostpone
                    ? {
                        label: this._timer.isWorkTestMode ? 'Postpone (+10s)' : 'Postpone (+5m)',
                        variantClass: 'sbr-button-secondary',
                        onClick: () => {
                            this._timer.postponeBreak();
                            this.close();
                        },
                    }
                    : {
                        label: 'Skip Break',
                        variantClass: 'sbr-button-secondary',
                        onClick: () => {
                            this._timer.skipBreak();
                            this.close();
                        },
                    },
            ];
        }

        if (state === State.WAITING_WORK) {
            return [
                {
                    label: 'Resume Work',
                    variantClass: 'sbr-button-primary',
                    onClick: () => {
                        this._timer.resumeWork();
                        this.close();
                    },
                },
                {
                    label: this._timer.isBreakTestMode ? 'Extend (+10s)' : 'Extend (+10m)',
                    variantClass: 'sbr-button-secondary',
                    onClick: () => {
                        this._timer.extendBreak();
                        this.close();
                    },
                },
            ];
        }

        return [];
    }

    _createActionLabel(text) {
        return new St.Label({
            text,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
    }

    _createActionButtonEntry(spec) {
        const labelStack = new St.Widget({
            x_expand: true,
            y_expand: true,
            layout_manager: new Clutter.BinLayout(),
        });
        const label = this._createActionLabel(spec.label);
        labelStack.add_child(label);

        const button = new St.Button({
            style_class: `sbr-button ${spec.variantClass}`,
            child: labelStack,
        });
        button.set_pivot_point(0.5, 0.5);

        const entry = {
            button,
            labelStack,
            label,
            labelText: spec.label,
            variantClass: spec.variantClass,
            onClick: spec.onClick,
            exitingLabels: new Set(),
        };
        button.connect('clicked', () => entry.onClick?.());
        this._actionsContainer.add_child(button);
        return entry;
    }

    _destroyActionButtonEntry(entry) {
        entry.onClick = null;
        for (const label of entry.exitingLabels) {
            label.remove_all_transitions();
            label.destroy();
        }
        entry.exitingLabels.clear();
        entry.label?.remove_all_transitions();
        entry.button.remove_all_transitions();
        entry.button.destroy();
    }

    _setActionButtonLabel(entry, text, animate) {
        if (entry.labelText === text)
            return;

        const newLabel = this._createActionLabel(text);
        const oldLabel = entry.label;
        entry.label = newLabel;
        entry.labelText = text;
        entry.labelStack.add_child(newLabel);

        if (!animate) {
            for (const label of entry.exitingLabels) {
                label.remove_all_transitions();
                label.destroy();
            }
            entry.exitingLabels.clear();
            if (oldLabel) {
                oldLabel.remove_all_transitions();
                oldLabel.destroy();
            }
            newLabel.opacity = 255;
            return;
        }

        if (oldLabel) {
            oldLabel.remove_all_transitions();
            if (oldLabel.opacity === 0) {
                oldLabel.destroy();
            } else {
                entry.exitingLabels.add(oldLabel);
                oldLabel.ease({
                    opacity: 0,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        entry.exitingLabels.delete(oldLabel);
                        oldLabel.destroy();
                    },
                });
            }
        }

        newLabel.opacity = 0;
        newLabel.ease({
            opacity: 255,
            delay: 55,
            duration: 185,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _setActionButtonVariant(entry, variantClass) {
        if (entry.variantClass === variantClass)
            return;

        entry.button.remove_style_class_name(entry.variantClass);
        entry.button.add_style_class_name(variantClass);
        entry.variantClass = variantClass;
    }

    _measureActionsLayout(entries) {
        if (this._container.visible)
            this._bodyContent.ensure_style();

        const bodyHPad = this._bodyContent.peek_theme_node()?.get_horizontal_padding() ?? 32;
        const rowWidth = Math.max(ISLAND_WIDTH - 2 - bodyHPad, 1);

        const natWidths = [];
        const heights = [];
        for (const entry of entries) {
            if (this._container.visible) {
                entry.button.ensure_style();
                entry.label.ensure_style();
            }

            const themeNode = entry.button.peek_theme_node();
            const hPad = themeNode ? themeNode.get_horizontal_padding() : ACTIONS_BUTTON_FALLBACK_HPAD;
            const vPad = themeNode ? themeNode.get_vertical_padding() : ACTIONS_BUTTON_FALLBACK_VPAD;
            const [, labelNatW] = entry.label.get_preferred_width(-1);
            const [, labelNatH] = entry.label.get_preferred_height(-1);
            natWidths.push(Math.ceil(labelNatW + hPad));
            heights.push(Math.ceil(labelNatH + vPad));
        }

        const rowHeight = Math.max(...heights, 1);
        let rects = [];
        if (entries.length === 1) {
            rects = [{x: 0, width: rowWidth}];
        } else if (entries.length === 2) {
            const avail = Math.max(rowWidth - ACTIONS_BUTTON_SPACING, 2);
            const extra = avail - (natWidths[0] + natWidths[1]);
            const w0 = extra >= 0
                ? Math.round(natWidths[0] + Math.floor(extra / 2))
                : Math.round(avail * (natWidths[0] / Math.max(natWidths[0] + natWidths[1], 1)));
            const w1 = avail - w0;
            rects = [
                {x: 0, width: w0},
                {x: w0 + ACTIONS_BUTTON_SPACING, width: w1},
            ];
        }

        return {rowWidth, rowHeight, rects};
    }

    _layoutActionsImmediate() {
        if (this._actionButtons.length === 0)
            return;

        const {rowWidth, rowHeight, rects} = this._measureActionsLayout(this._actionButtons);
        this._actionsContainer.set_size(rowWidth, rowHeight);
        for (let i = 0; i < this._actionButtons.length; i++) {
            const entry = this._actionButtons[i];
            entry.button.remove_all_transitions();
            entry.button.set_position(rects[i].x, 0);
            entry.button.set_size(rects[i].width, rowHeight);
            entry.button.opacity = 255;
            entry.button.scale_x = 1;
            entry.button.scale_y = 1;
            entry.button.translation_x = 0;
        }
    }

    _finishActionTransitions() {
        for (const entry of this._exitingActionButtons)
            this._destroyActionButtonEntry(entry);
        this._exitingActionButtons.clear();

        for (const entry of this._actionButtons) {
            for (const label of entry.exitingLabels) {
                label.remove_all_transitions();
                label.destroy();
            }
            entry.exitingLabels.clear();
            entry.label.remove_all_transitions();
            entry.label.opacity = 255;
        }

        this._layoutActionsImmediate();
    }

    _retireActionButton(entry) {
        entry.onClick = null;
        entry.button.reactive = false;
        entry.button.remove_all_transitions();
        if (entry.button.opacity === 0) {
            this._destroyActionButtonEntry(entry);
            return;
        }

        this._exitingActionButtons.add(entry);
        entry.button.ease({
            opacity: 0,
            scale_x: 0.9,
            scale_y: 0.92,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._exitingActionButtons.delete(entry);
                this._destroyActionButtonEntry(entry);
            },
        });
    }

    _morphActionButton(entry, rect, rowHeight) {
        entry.button.remove_all_transitions();
        entry.button.ease({
            x: rect.x,
            y: 0,
            width: rect.width,
            height: rowHeight,
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_x: 0,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
    }

    _emergeActionButton(entry, rect, rowHeight) {
        entry.button.set_position(rect.x, 0);
        entry.button.set_size(rect.width, rowHeight);
        entry.button.opacity = 0;
        entry.button.scale_x = 0.92;
        entry.button.scale_y = 0.94;
        entry.button.translation_x = 14;
        entry.button.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_x: 0,
            delay: 55,
            duration: 235,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
    }

    _syncActions() {
        if (this._timer.state !== State.WORK && this._confirmingReset)
            this._clearResetConfirmation();

        const workTest = this._timer.isWorkTestMode;
        const breakTest = this._timer.isBreakTestMode;
        const key = `${this._timer.state}:${this._timer.canPostpone}:${this._confirmingReset}:${workTest}:${breakTest}`;
        if (key === this._lastActionsKey)
            return;
        this._lastActionsKey = key;

        const specs = this._getActionSpecs();
        const oldButtons = this._actionButtons;

        if (!this._isOpen || oldButtons.length === 0) {
            for (const entry of this._exitingActionButtons)
                this._destroyActionButtonEntry(entry);
            this._exitingActionButtons.clear();
            for (const entry of oldButtons)
                this._destroyActionButtonEntry(entry);

            this._actionButtons = specs.map(spec => this._createActionButtonEntry(spec));
            this._layoutActionsImmediate();
            return;
        }

        if (oldButtons.length === 2 && specs.length === 2) {
            for (let i = 0; i < 2; i++) {
                this._setActionButtonVariant(oldButtons[i], specs[i].variantClass);
                this._setActionButtonLabel(oldButtons[i], specs[i].label, true);
                oldButtons[i].onClick = specs[i].onClick;
            }
            const {rowWidth, rowHeight, rects} = this._measureActionsLayout(oldButtons);
            this._actionsContainer.set_size(rowWidth, rowHeight);
            for (let i = 0; i < 2; i++)
                this._morphActionButton(oldButtons[i], rects[i], rowHeight);
            return;
        }

        if (oldButtons.length === 2 && specs.length === 1) {
            const [retiringEntry, morphEntry] = oldButtons;
            this._setActionButtonVariant(morphEntry, specs[0].variantClass);
            this._setActionButtonLabel(morphEntry, specs[0].label, true);
            morphEntry.onClick = specs[0].onClick;
            this._actionButtons = [morphEntry];

            const {rowWidth, rowHeight, rects} = this._measureActionsLayout(this._actionButtons);
            this._actionsContainer.set_size(rowWidth, rowHeight);
            this._actionsContainer.set_child_above_sibling(morphEntry.button, null);
            this._retireActionButton(retiringEntry);
            this._morphActionButton(morphEntry, rects[0], rowHeight);
            return;
        }

        if (oldButtons.length === 1 && specs.length === 2) {
            const [morphEntry] = oldButtons;
            const leftEntry = this._createActionButtonEntry(specs[0]);
            this._setActionButtonVariant(morphEntry, specs[1].variantClass);
            this._setActionButtonLabel(morphEntry, specs[1].label, true);
            morphEntry.onClick = specs[1].onClick;
            this._actionButtons = [leftEntry, morphEntry];

            const {rowWidth, rowHeight, rects} = this._measureActionsLayout(this._actionButtons);
            this._actionsContainer.set_size(rowWidth, rowHeight);
            this._actionsContainer.set_child_above_sibling(morphEntry.button, null);
            this._emergeActionButton(leftEntry, rects[0], rowHeight);
            this._morphActionButton(morphEntry, rects[1], rowHeight);
            return;
        }

        if (oldButtons.length === 1 && specs.length === 1) {
            this._setActionButtonVariant(oldButtons[0], specs[0].variantClass);
            this._setActionButtonLabel(oldButtons[0], specs[0].label, true);
            oldButtons[0].onClick = specs[0].onClick;
            const {rowWidth, rowHeight, rects} = this._measureActionsLayout(oldButtons);
            this._actionsContainer.set_size(rowWidth, rowHeight);
            this._morphActionButton(oldButtons[0], rects[0], rowHeight);
            return;
        }

        for (const entry of oldButtons)
            this._destroyActionButtonEntry(entry);
        this._actionButtons = specs.map(spec => this._createActionButtonEntry(spec));
        this._layoutActionsImmediate();
    }

    _syncPreferences() {
        this._workControl.update(this._settings.get_int('work-duration'), 0, WORK_MAX);
        this._breakControl.update(this._settings.get_int('break-duration'), 0, BREAK_MAX);
        this._soundSwitch.state = this._settings.get_boolean('sound-enabled');
        this._panelLabelSwitch.state = this._settings.get_boolean('show-panel-label');
        this._syncActions();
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

        if (!this._isOpen) {
            this._clearResetConfirmation();
            this._finishActionTransitions();
        }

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
        this._layoutActionsImmediate();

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
                this._finishActionTransitions();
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

        for (const entry of this._exitingActionButtons)
            this._destroyActionButtonEntry(entry);
        this._exitingActionButtons.clear();
        for (const entry of this._actionButtons)
            this._destroyActionButtonEntry(entry);
        this._actionButtons = [];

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
