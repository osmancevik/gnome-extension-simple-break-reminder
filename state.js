export const State = Object.freeze({
    WORK: 'work',
    WAITING_BREAK: 'waiting-break',
    BREAK: 'break',
    WAITING_WORK: 'waiting-work',
    IDLE: 'idle',
});

export const IndicatorTone = Object.freeze({
    BLUE: 'blue',
    ORANGE: 'orange',
    RED: 'red',
    GREEN: 'green',
    IDLE: 'idle',
});

export const TONE_CLASSES = Object.freeze([
    `sbr-tone-${IndicatorTone.BLUE}`,
    `sbr-tone-${IndicatorTone.ORANGE}`,
    `sbr-tone-${IndicatorTone.RED}`,
    `sbr-tone-${IndicatorTone.GREEN}`,
    `sbr-tone-${IndicatorTone.IDLE}`,
]);

export function getWorkStatusLabel(postponeCount) {
    if (postponeCount >= 3)
        return 'Posture Failure';
    if (postponeCount === 2)
        return 'Overtime';
    if (postponeCount === 1)
        return 'Working Extended';
    return 'Working';
}

export const POSTPONE_SECONDS = 5 * 60;
export const EXTEND_BREAK_SECONDS = 10 * 60;
export const TEST_DURATION_SECONDS = 10;
export const MAX_POSTPONES = 3;
export const AUTO_RESET_THRESHOLD_SECONDS = 5 * 60;

export function formatDuration(seconds) {
    const clamped = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(clamped / 60);
    const secs = clamped % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
