'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PartyMember } from './types';

/** A new party id: 128 random bits, base64url (what the API expects). */
export function newPartyId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The link that brings a friend into this party, on this show. */
export function partyLink(eventId: string, partyId: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('show', eventId);
  url.searchParams.set('party', partyId);
  return url.toString();
}

const HEARTBEAT_MS = 10_000;
/** Pointer moves over seats are frequent; send at most this often. */
const LOOK_EVERY_MS = 350;

export type PartyStatus = 'off' | 'connecting' | 'live' | 'reconnecting';

/**
 * Live presence for a booking party (backend: routes/party.ts).
 *
 * - Listens to the party's Server-Sent Events stream. Every message is the
 *   whole party, so there is nothing to merge and nothing to drift.
 * - Tells the party what you pick straight away, and what you are looking at
 *   at most every 350 ms (only the latest is sent; nothing queues up).
 * - A heartbeat keeps you present; leaving the page says goodbye, and the
 *   server forgets anyone it has not heard from in ~35 s anyway.
 * - While the stream is down, the members you last saw stay on screen and the
 *   status says reconnecting; EventSource reconnects by itself.
 */
export function useParty({ eventId, partyId, token, picks, looking }: {
  eventId: string | null;
  partyId: string | null;
  token: string;
  picks: string[];
  looking: string | null;
}) {
  const [members, setMembers] = useState<PartyMember[]>([]);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [status, setStatus] = useState<PartyStatus>('off');
  const base = eventId && partyId && token ? `/api/events/${eventId}/parties/${partyId}` : '';

  useEffect(() => {
    if (!base) { setMembers([]); setStatus('off'); return; }
    setStatus('connecting');
    const stream = new EventSource(`${base}/stream`);
    stream.addEventListener('party', (message) => {
      try { setMembers(JSON.parse((message as MessageEvent<string>).data) as PartyMember[]); setStatus('live'); }
      catch { /* ignore one bad message; the next snapshot replaces it */ }
    });
    stream.onerror = () => setStatus('reconnecting');
    return () => stream.close();
  }, [base]);

  const latest = useRef({ picks, looking });
  latest.current = { picks, looking };
  const sent = useRef({ body: '', at: 0 });
  const timer = useRef<number | undefined>(undefined);
  const sendRef = useRef<((force?: boolean) => void) | null>(null);

  useEffect(() => {
    if (!base) return;
    const send = (force = false) => {
      window.clearTimeout(timer.current);
      const body = JSON.stringify(latest.current);
      if (!force && body === sent.current.body) return;
      sent.current = { body, at: Date.now() };
      void fetch(`${base}/presence`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body,
      })
        .then(response => (response.ok ? response.json() : null))
        // Each reply is the whole party too: if the stream is down but these
        // get through, the party is still current (if less instant).
        .then((data: { you: string; members: PartyMember[] } | null) => { if (data) { setSelfId(data.you); setMembers(data.members); setStatus('live'); } })
        .catch(() => {});
    };
    sendRef.current = send;
    send(true);
    const beat = window.setInterval(() => send(true), HEARTBEAT_MS);
    const goodbye = () => {
      void fetch(`${base}/presence`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', goodbye);
    return () => {
      window.clearInterval(beat);
      window.clearTimeout(timer.current);
      window.removeEventListener('pagehide', goodbye);
      sendRef.current = null;
      goodbye();
    };
  }, [base, token]);

  // Picks go straight out; looking is throttled.
  const picksKey = picks.join();
  useEffect(() => { sendRef.current?.(); }, [picksKey]);
  useEffect(() => {
    if (!sendRef.current) return;
    const wait = LOOK_EVERY_MS - (Date.now() - sent.current.at);
    window.clearTimeout(timer.current);
    if (wait <= 0) sendRef.current();
    else timer.current = window.setTimeout(() => sendRef.current?.(), wait);
  }, [looking]);

  const self = useMemo(() => members.find(member => member.id === selfId) ?? null, [members, selfId]);
  const others = useMemo(() => members.filter(member => member.id !== selfId), [members, selfId]);
  return { active: !!base, status, members, others, self };
}
