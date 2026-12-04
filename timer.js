import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {
    State,
    IndicatorTone,
    POSTPONE_SECONDS,
    EXTEND_BREAK_SECONDS,
    TEST_DURATION_SECONDS,
    MAX_POSTPONES,
} from './state.js';

export const BreakTimer = GObject.registerClass({
    Signals: {
        'state-changed': {param_types: [GObject.TYPE_STRING]},
        'tick': {},
        'work-finished': {},
        'break-finished': {},
    },
}, class BreakTimer extends GObject.Object {
    _init(settings) {
        super._init();

        this._settings = settings;
        this._state = State.IDLE;
        this._remainingSeconds = 0;
        this._totalSeconds = 0;
        this._postponeCount = 0;
        this._isBreakExtended = false;
        this._pausedSnapshot = null;
        this._timerId = 0;

        this._settingsHandlerIds = [
            this._settings.connect('changed::work-duration', () => this._onWorkDurationChanged()),
            this._settings.connect('changed::break-duration', () => this._onBreakDurationChanged()),
        ];
    }

    get state() {
        return this._state;
    }

    get remainingSeconds() {
        return this._remainingSeconds;
    }

    get totalSeconds() {
        return this._totalSeconds;
    }

    get postponeCount() {
        return this._postponeCount;
    }

    get canPostpone() {
        return this._state === State.WAITING_BREAK && this._postponeCount < MAX_POSTPONES;
    }

    get isBreakExtended() {
        return this._isBreakExtended;
    }

    get isWorkTestMode() {
        return this._settings?.get_int('work-duration') === 0;
    }

    get isBreakTestMode() {
        return this._settings?.get_int('break-duration') === 0;
    }

    get indicatorTone() {
        if (this._state === State.IDLE)
            return IndicatorTone.IDLE;

        if (this._state === State.BREAK || this._state === State.WAITING_WORK)
            return IndicatorTone.GREEN;

        if (this._postponeCount >= 2)
            return IndicatorTone.RED;

        return IndicatorTone.BLUE;
    }

    _getWorkSeconds() {
        const minutes = this._settings.get_int('work-duration');
        return minutes === 0 ? TEST_DURATION_SECONDS : minutes * 60;
    }

    _getBreakSeconds() {
        const minutes = this._settings.get_int('break-duration');
        return minutes === 0 ? TEST_DURATION_SECONDS : minutes * 60;
    }

    _getPostponeSeconds() {
        return this.isWorkTestMode ? TEST_DURATION_SECONDS : POSTPONE_SECONDS;
    }

    _getExtendBreakSeconds() {
        return this.isBreakTestMode ? TEST_DURATION_SECONDS : EXTEND_BREAK_SECONDS;
    }

    _onWorkDurationChanged() {
        // Keep active postpone countdowns fixed.
        if (this._state !== State.WORK || this._postponeCount > 0)
            return;

        const newTotal = this._getWorkSeconds();
        const delta = newTotal - this._totalSeconds;
        this._totalSeconds = newTotal;
        this._remainingSeconds = newTotal === TEST_DURATION_SECONDS
            ? TEST_DURATION_SECONDS
            : Math.max(1, Math.min(newTotal, this._remainingSeconds + delta));
        this.emit('tick');
    }

    _onBreakDurationChanged() {
        // Keep active extended breaks fixed.
        if (this._state !== State.BREAK || this._isBreakExtended)
            return;

        const newTotal = this._getBreakSeconds();
        const delta = newTotal - this._totalSeconds;
        this._totalSeconds = newTotal;
        this._remainingSeconds = newTotal === TEST_DURATION_SECONDS
            ? TEST_DURATION_SECONDS
            : Math.max(1, Math.min(newTotal, this._remainingSeconds + delta));
        this.emit('tick');
    }

    _setState(newState) {
        this._state = newState;
        this.emit('state-changed', newState);
    }

    _beginFreshWork() {
        this._stopCountdown();
        this._pausedSnapshot = null;
        this._postponeCount = 0;
        this._isBreakExtended = false;
        this._totalSeconds = this._getWorkSeconds();
        this._remainingSeconds = this._totalSeconds;
        this._setState(State.WORK);
        this.emit('tick');
        this._startCountdown();
    }

    _startCountdown() {
        this._stopCountdown();
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => this._onTick());
    }

    _stopCountdown() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
    }

    _onTick() {
        if (this._state !== State.WORK && this._state !== State.BREAK) {
            this._timerId = 0;
            return GLib.SOURCE_REMOVE;
        }

        this._remainingSeconds = Math.max(0, this._remainingSeconds - 1);
        this.emit('tick');

        if (this._remainingSeconds > 0)
            return GLib.SOURCE_CONTINUE;

        this._timerId = 0;
        if (this._state === State.WORK) {
            this._setState(State.WAITING_BREAK);
            this.emit('work-finished');
        } else {
            this._setState(State.WAITING_WORK);
            this.emit('break-finished');
        }

        return GLib.SOURCE_REMOVE;
    }

    start() {
        this._beginFreshWork();
    }

    startBreak() {
        if (this._state === State.IDLE)
            return false;

        this._stopCountdown();
        this._pausedSnapshot = null;
        this._postponeCount = 0;
        this._isBreakExtended = false;
        this._totalSeconds = this._getBreakSeconds();
        this._remainingSeconds = this._totalSeconds;
        this._setState(State.BREAK);
        this.emit('tick');
        this._startCountdown();
        return true;
    }

    postponeBreak() {
        if (!this.canPostpone)
            return false;

        this._stopCountdown();
        this._postponeCount += 1;
        this._isBreakExtended = false;
        const duration = this._getPostponeSeconds();
        this._totalSeconds = duration;
        this._remainingSeconds = duration;
        this._setState(State.WORK);
        this.emit('tick');
        this._startCountdown();
        return true;
    }

    skipBreak() {
        if (this._state !== State.WAITING_BREAK)
            return false;

        this._beginFreshWork();
        return true;
    }

    endBreakEarly() {
        if (this._state !== State.BREAK && this._state !== State.WAITING_WORK)
            return false;

        this._beginFreshWork();
        return true;
    }

    resumeWork() {
        if (this._state !== State.WAITING_WORK && this._state !== State.BREAK)
            return false;

        this._beginFreshWork();
        return true;
    }

    extendBreak() {
        if (this._state !== State.WAITING_WORK)
            return false;

        this._stopCountdown();
        this._isBreakExtended = true;
        const duration = this._getExtendBreakSeconds();
        this._totalSeconds = duration;
        this._remainingSeconds = duration;
        this._setState(State.BREAK);
        this.emit('tick');
        this._startCountdown();
        return true;
    }

    resetWorkTimer() {
        if (this._state !== State.WORK && this._state !== State.WAITING_BREAK)
            return false;

        this._beginFreshWork();
        return true;
    }

    setIdle(idle) {
        if (idle) {
            if (this._state === State.IDLE)
                return;

            this._pausedSnapshot = {
                state: this._state,
                remainingSeconds: this._remainingSeconds,
                totalSeconds: this._totalSeconds,
                postponeCount: this._postponeCount,
                isBreakExtended: this._isBreakExtended,
            };
            this._stopCountdown();
            this._setState(State.IDLE);
            this.emit('tick');
            return;
        }

        if (this._state !== State.IDLE)
            return;

        const paused = this._pausedSnapshot;
        this._pausedSnapshot = null;

        if (paused && paused.state !== State.IDLE)
            this.restoreSnapshot(paused);
        else
            this._beginFreshWork();
    }

    getSnapshot() {
        return {
            state: this._state,
            remainingSeconds: this._remainingSeconds,
            totalSeconds: this._totalSeconds,
            postponeCount: this._postponeCount,
            isBreakExtended: this._isBreakExtended,
            pausedSnapshot: this._pausedSnapshot ? {...this._pausedSnapshot} : null,
        };
    }

    restoreSnapshot(snapshot) {
        this._stopCountdown();
        this._state = snapshot.state;
        this._remainingSeconds = Math.max(0, snapshot.remainingSeconds);
        this._totalSeconds = snapshot.totalSeconds;
        this._postponeCount = snapshot.postponeCount;
        this._isBreakExtended = snapshot.isBreakExtended;
        this._pausedSnapshot = this._state === State.IDLE && snapshot.pausedSnapshot
            ? {...snapshot.pausedSnapshot}
            : null;

        this.emit('state-changed', this._state);
        this.emit('tick');

        if (this._state !== State.WORK && this._state !== State.BREAK)
            return;

        if (this._remainingSeconds > 0) {
            this._startCountdown();
        } else if (this._state === State.WORK) {
            this._setState(State.WAITING_BREAK);
            this.emit('work-finished');
        } else {
            this._setState(State.WAITING_WORK);
            this.emit('break-finished');
        }
    }

    destroy() {
        this._stopCountdown();
        this._pausedSnapshot = null;

        if (this._settings) {
            for (const id of this._settingsHandlerIds)
                this._settings.disconnect(id);
        }
        this._settingsHandlerIds = [];
        this._settings = null;
    }
});
