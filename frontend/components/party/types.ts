/** Someone else in your booking party, as the seat map shows them. */
export interface PartyMember {
  id: string;
  name: string;
  /** Their colour in this party (seat rings, name tags, cursor). */
  color: string;
  /** Seats they have picked but not yet held. */
  picks: string[];
  /** The seat they are looking at right now (hover, focus or seat view), if any. */
  looking: string | null;
}

/** Initials for a small badge: "Priya Shah" -> "PS", "alex" -> "A". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts[parts.length - 1]![0]! : parts[0]?.[0] ?? '?').toUpperCase();
}
