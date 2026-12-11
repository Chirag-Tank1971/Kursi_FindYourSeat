'use client';

import { useState, type CSSProperties } from 'react';
import { initials, type PartyMember } from './types';
import type { PartyStatus } from './useParty';

/**
 * "Book together": start a party, copy its invite link, see who is here.
 * Each person still holds and pays for their own seats; the party shows
 * everyone's picks live so the group can sit together.
 */
export function PartyBar({ active, status, members, selfId, onStart, onLeave, link }: {
  active: boolean;
  status: PartyStatus;
  members: PartyMember[];
  selfId: string | null;
  onStart: () => void;
  onLeave: () => void;
  link: string | null;
}) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    if (!link) return;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Choose seats with me on Kursi', url: link });
      else await navigator.clipboard.writeText(link);
      setCopied('copied');
    } catch { setCopied('failed'); }
    window.setTimeout(() => setCopied('idle'), 2400);
  };

  if (!active) {
    return (
      <div className="party-bar">
        <div className="party-intro">
          <strong>Going with friends?</strong>
          <span>Pick seats together. Everyone sees each other&apos;s choices live, then each person holds their own.</span>
        </div>
        <button type="button" className="btn btn-outline party-start" onClick={onStart}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2" /><circle cx="17" cy="9.5" r="2.6" /><path d="M3.5 19c.6-3.3 2.9-5 5.5-5s4.9 1.7 5.5 5M14.5 14.6c.8-.4 1.6-.6 2.5-.6 2.2 0 4 1.4 4.5 4.4" /></svg>
          Book together
        </button>
      </div>
    );
  }

  const others = members.filter(member => member.id !== selfId).length;
  return (
    <div className="party-bar is-active" data-status={status}>
      <ul className="party-members" aria-label="People in this party">
        {members.map(member => (
          <li key={member.id} style={{ '--party': member.color } as CSSProperties} title={member.name}>
            <span className="party-avatar" aria-hidden="true">{initials(member.name)}</span>
            <span className="party-name">{member.id === selfId ? `${member.name} (you)` : member.name}</span>
            {member.picks.length > 0 && <span className="party-count">{member.picks.length} {member.picks.length === 1 ? 'seat' : 'seats'}</span>}
          </li>
        ))}
      </ul>
      <p className="party-status" role="status">
        {status === 'reconnecting' ? 'Reconnecting to your party…'
          : status === 'connecting' ? 'Joining the party…'
          : others === 0 ? 'Send the link to your friends. They will appear here when they open it.'
          : `${others} ${others === 1 ? 'friend is' : 'friends are'} choosing with you.`}
      </p>
      <div className="party-actions">
        <button type="button" className="btn btn-brass" onClick={copy}>{copied === 'copied' ? 'Link copied' : copied === 'failed' ? 'Copy failed' : 'Copy invite link'}</button>
        <button type="button" className="text-button" onClick={onLeave}>Leave party</button>
      </div>
    </div>
  );
}
