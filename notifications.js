import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {State, IndicatorTone, TONE_CLASSES} from './state.js';

const NOTICE_WIDTH = 296;
const NOTICE_HEADER_HEIGHT = 34;
const NOTICE_MARGIN = 16;

export function getFullscreenMonitor() {
    const focusWindow = global.display.get_focus_window();
    if (focusWindow?.is_fullscreen()) {
        const monitorIndex = focusWindow.get_monitor();
        return Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
    }

    if (Main.layoutManager.primaryMonitor?.inFullscreen)
        return Main.layoutManager.primaryMonitor;

    return null;
}

class FloatingNotice {
    constructor(timer) {
        this._timer = timer;
        this._visible = false;
        this._monitorIndex = -1;

        this._container = new St.Widget({
            style_class: `sbr-floating-notice sbr-tone-${IndicatorTone.BLUE}`,
            reactive: true,
            can_focus: false,
            visible: false,
            width: NOTICE_WIDTH,
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
            }),
        });

        const headerBar = new St.Widget({
            style_class: 'sbr-header-bar',
            x_expand: true,
            height: NOTICE_HEADER_HEIGHT,
            layout_manager: new Clutter.BinLayout(),
        });

        const headerContent = new St.BoxLayout({
            style_class: 'sbr-header-content',
            width: NOTICE_WIDTH - 2,
            height: NOTICE_HEADER_HEIGHT,
        });

        this._titleLabel = new St.Label({
            style_class: 'sbr-status-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._timeLabel = new St.Label({
            text: '00:00',
            style_class: 'sbr-header-timer',
            y_align: Clutter.ActorAlign.CENTER,
        });

        headerContent.add_child(this._titleLabel);
        headerContent.add_child(this._timeLabel);
        headerBar.add_child(headerContent);
        this._container.add_child(headerBar);

        const body = new St.BoxLayout({
            style_class: 'sbr-floating-body',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._actionsRow = new St.BoxLayout({
            style_class: 'sbr-actions-row',
            x_expand: true,
        });
        body.add_child(this._actionsRow);
        this._container.add_child(body);

        Main.uiGroup.add_child(this._container);

        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            if (!this._visible)
                return;

            const monitor = Main.layoutManager.monitors[this._monitorIndex] ??
                Main.layoutManager.primaryMonitor ?? {x: 0, y: 0};
            this._container.set_position(
                Math.round(monitor.x + NOTICE_MARGIN),
                Math.round(monitor.y + NOTICE_MARGIN)
            );
        });
    }

    _syncContent() {
        for (const cls of TONE_CLASSES)
            this._container.remove_style_class_name(cls);
        this._container.add_style_class_name(`sbr-tone-${this._timer.indicatorTone}`);

        this._actionsRow.destroy_all_children();

        const {state, postponeCount, canPostpone} = this._timer;
        if (state === State.WAITING_BREAK) {
            if (postponeCount >= 3)
                this._titleLabel.text = 'Posture Failure';
            else if (postponeCount === 2)
                this._titleLabel.text = 'Overtime';
            else
                this._titleLabel.text = 'Time for a Break';

            this._addButton('Start Break', 'sbr-button-primary', () => this._timer.startBreak());
            if (canPostpone) {
                const label = this._timer.isWorkTestMode ? 'Postpone (+10s)' : 'Postpone (+5m)';
                this._addButton(label, 'sbr-button-secondary', () => this._timer.postponeBreak());
            } else {
                this._addButton('Skip Break', 'sbr-button-secondary', () => this._timer.skipBreak());
            }
        } else if (state === State.WAITING_WORK) {
            this._titleLabel.text = 'Break Complete';
            this._addButton('Resume Work', 'sbr-button-primary', () => this._timer.resumeWork());
            const label = this._timer.isBreakTestMode ? 'Extend (+10s)' : 'Extend (+10m)';
            this._addButton(label, 'sbr-button-secondary', () => this._timer.extendBreak());
        }
    }

    _addButton(label, variantClass, onClick) {
        const button = new St.Button({
            style_class: `sbr-button ${variantClass}`,
            x_expand: true,
            can_focus: false,
            child: new St.Label({
                text: label,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        button.connect('clicked', onClick);
        this._actionsRow.add_child(button);
    }

    show(monitor) {
        this._syncContent();

        const targetMonitor = monitor ?? Main.layoutManager.primaryMonitor ?? {x: 0, y: 0};
        this._monitorIndex = targetMonitor.index ?? -1;
        this._container.remove_all_transitions();
        this._container.set_position(
            Math.round(targetMonitor.x + NOTICE_MARGIN),
            Math.round(targetMonitor.y + NOTICE_MARGIN)
        );
        this._container.opacity = 0;
        this._container.translation_y = -14;
        this._container.show();

        this._visible = true;
        this._container.ease({
            opacity: 255,
            translation_y: 0,
            duration: 260,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
        });
    }

    hide() {
        if (!this._visible)
            return;

        this._visible = false;
        this._container.remove_all_transitions();
        this._container.ease({
            opacity: 0,
            translation_y: -10,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._visible)
                    this._container.hide();
            },
        });
    }

    destroy() {
        this._visible = false;

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }

        this._container.remove_all_transitions();
        this._container.get_parent()?.remove_child(this._container);
        this._container.destroy();
        this._container = null;
        this._timer = null;
    }
}

export class NotificationController {
    constructor(extensionDir, settings, timer, island) {
        this._extensionDir = extensionDir;
        this._settings = settings;
        this._timer = timer;
        this._island = island;

        this._floatingNotice = new FloatingNotice(timer);

        this._timerHandlerIds = [
            this._timer.connect('work-finished', () => {
                this._onReminder('break-reminder.oga', 'Time for a break');
            }),
            this._timer.connect('break-finished', () => {
                this._onReminder('break-end.oga', 'Break complete');
            }),
            this._timer.connect('tick', () => {
                const {state, remainingSeconds} = this._timer;
                if ((state === State.WORK || state === State.BREAK) && remainingSeconds === 1)
                    this._playSound('silence.oga', 'Audio warmup');
            }),
            this._timer.connect('state-changed', (_timer, state) => {
                if (state !== State.WAITING_BREAK && state !== State.WAITING_WORK)
                    this._floatingNotice.hide();
            }),
        ];
    }

    _playSound(filename, description) {
        if (!this._settings.get_boolean('sound-enabled'))
            return;

        try {
            const soundFile = this._extensionDir.get_child('assets').get_child(filename);
            if (soundFile.query_exists(null))
                global.display.get_sound_player().play_from_file(soundFile, description, null);
        } catch (e) {
            console.warn(`SimpleBreakReminder: Failed to play sound ${filename}: ${e.message}`);
        }
    }

    _showReminderUI() {
        const fullscreenMonitor = getFullscreenMonitor();
        if (fullscreenMonitor) {
            if (this._island.isOpen)
                this._island.close();
            this._floatingNotice.show(fullscreenMonitor);
        } else {
            this._floatingNotice.hide();
            this._island.open({dismissOnOutsideClick: false});
        }
    }

    _onReminder(soundFilename, soundDescription) {
        this._playSound(soundFilename, soundDescription);
        this._showReminderUI();
    }

    hideFloatingNotice() {
        this._floatingNotice.hide();
    }

    syncPendingReminder() {
        const {state} = this._timer;
        if (state === State.WAITING_BREAK || state === State.WAITING_WORK)
            this._showReminderUI();
    }

    destroy() {
        if (this._timer) {
            for (const id of this._timerHandlerIds)
                this._timer.disconnect(id);
        }
        this._timerHandlerIds = [];

        this._floatingNotice.destroy();
        this._floatingNotice = null;
        this._island = null;
        this._timer = null;
        this._settings = null;
        this._extensionDir = null;
    }
}
