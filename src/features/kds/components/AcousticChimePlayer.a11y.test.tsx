import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AcousticChimePlayer } from './AcousticChimePlayer';

/**
 * Lane 2 (1): the mute toggle was icon + colour only — no accessible name and
 * no pressed state. AT users could not tell whether the KDS alarm was muted.
 *
 * Review fix: the accessible name is now STABLE ("KDS audio alarm") — the old
 * flip-flopping label ("Mute…"/"Unmute…") announced a contradictory state on
 * some readers. The state lives in `aria-pressed`; the action wording moved
 * to `title`.
 */
describe('AcousticChimePlayer mute button accessible name', () => {
  const render = (isMuted: boolean) =>
    renderToStaticMarkup(
      <AcousticChimePlayer
        isMuted={isMuted}
        audioUnlocked
        onToggleMute={() => {}}
        onUnlockAudio={() => {}}
      />
    );

  it('keeps a stable accessible name in both states', () => {
    expect(render(false)).toContain('aria-label="KDS audio alarm"');
    expect(render(true)).toContain('aria-label="KDS audio alarm"');
  });

  it('exposes unpressed state when unmuted', () => {
    expect(render(false)).toContain('aria-pressed="false"');
  });

  it('exposes pressed state when muted', () => {
    expect(render(true)).toContain('aria-pressed="true"');
  });

  it('moves the action wording to title, not the accessible name', () => {
    expect(render(false)).toContain('title="Mute KDS audio alarm"');
    expect(render(true)).toContain('title="Unmute KDS audio alarm"');
  });
});
