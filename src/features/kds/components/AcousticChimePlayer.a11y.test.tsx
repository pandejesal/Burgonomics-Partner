import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AcousticChimePlayer } from './AcousticChimePlayer';

/**
 * Lane 2 (1): the mute toggle was icon + colour only — no accessible name and
 * no pressed state. AT users could not tell whether the KDS alarm was muted.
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

  it('names the mute action and exposes unpressed state when unmuted', () => {
    const html = render(false);
    expect(html).toContain('aria-label="Mute KDS audio alarm"');
    expect(html).toContain('aria-pressed="false"');
  });

  it('flips the name and pressed state when muted', () => {
    const html = render(true);
    expect(html).toContain('aria-label="Unmute KDS audio alarm"');
    expect(html).toContain('aria-pressed="true"');
  });
});
