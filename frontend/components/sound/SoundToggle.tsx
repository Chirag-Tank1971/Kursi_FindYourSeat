'use client';

import { useEffect, useState } from 'react';
import { onSoundChange, play, setSound, soundOn } from './sound';

/** The one sound switch, in the top bar. */
export function SoundToggle() {
  // Starts as "on" on the server and first render; the real setting arrives after hydration.
  const [on, setOn] = useState(true);
  useEffect(() => {
    setOn(soundOn());
    return onSoundChange(setOn);
  }, []);
  return (
    <button
      type="button"
      className="sound-toggle"
      aria-pressed={on}
      aria-label="Sound"
      title={on ? 'Sound on' : 'Sound off'}
      onClick={() => { setSound(!on); if (!on) window.setTimeout(() => play('tick'), 60); }}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path className="sound-cone" d="M3 8h3l4-3.5v11L6 12H3z" />
        <path className="sound-wave sound-wave-1" d="M13 7.5a3.5 3.5 0 0 1 0 5" />
        <path className="sound-wave sound-wave-2" d="M15.5 5a7 7 0 0 1 0 10" />
        <path className="sound-off" d="M13.5 7.5l5 5m0-5l-5 5" />
      </svg>
    </button>
  );
}
