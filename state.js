export const State = Object.freeze({
    WORK: 'work',
    WAITING_BREAK: 'waiting-break',
    BREAK: 'break',
    WAITING_WORK: 'waiting-work',
    IDLE: 'idle',
});

export const IndicatorTone = Object.freeze({
    BLUE: 'blue',
    RED: 'red',
    GREEN: 'green',
    IDLE: 'idle',
});

export const POSTPONE_SECONDS = 5 * 60;
export const EXTEND_BREAK_SECONDS = 10 * 60;
export const TEST_DURATION_SECONDS = 10;
export const MAX_POSTPONES = 3;
export const AUTO_RESET_THRESHOLD_SECONDS = 5 * 60;
