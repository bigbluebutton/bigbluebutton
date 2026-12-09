/**
 * The classification of one ack of the server (DESIGN.md 6.3): per result, what the component does
 * with it before anything touches the scene. The scene transform itself is scene-updates.ts ackOp.
 *
 * Pure: the inflight snapshots and the highlight ids are reached through the given functions, so the
 * rules are tested without a browser (bbb-whiteboard-server/test/ack-classify.test.ts).
 */

/** One result of a commit, as the server answers it. */
export interface AckResultIn<W> {
  id: string;
  status: 'accepted' | 'merged' | 'rejected';
  reason?: string;
  element?: W;
}

export interface AckClassification<W> {
  /** Server copies of accepted results with the snapshot this client sent, if any. */
  accepted: { id: string; element: W; sent?: W }[];
  /** Server copies of rejected results, to be put in place whatever the local version. */
  toForce: W[];
  /** Rejected results without a server copy: the element goes. */
  toRemove: string[];
  refused: boolean;
  full: boolean;
  retry: boolean;
}

/**
 * For each result in order: `takeSent(id)` (the inflight snapshot, removed) and `forget(id)` (the
 * highlight id removed), then the classification.
 */
export function classifyAck<W>(
  results: readonly AckResultIn<W>[],
  takeSent: (id: string) => W | undefined,
  forget: (id: string) => void,
): AckClassification<W> {
  const accepted: { id: string; element: W; sent?: W }[] = [];
  const toForce: W[] = [];
  const toRemove: string[] = [];
  let refused = false;
  let full = false;
  let retry = false;
  results.forEach((r) => {
    const sent = takeSent(r.id);
    forget(r.id);
    if (r.status === 'rejected' && r.reason === 'rate-limited') {
      retry = true;
      return;
    }
    if (r.status === 'rejected') {
      if (r.reason === 'page-full') full = true;
      else if (r.reason === 'forbidden' || r.reason === 'type-not-allowed' || r.reason === 'too-large') refused = true;
      if (r.element) toForce.push(r.element);
      else toRemove.push(r.id);
      return;
    }
    if (!r.element) return;
    // The local copy is read when the ack is applied, from the live scene (ackOp): not a change of
    // this client (a clear) or gone locally, the server copy as any remote one; otherwise the server
    // copy replaces what was sent, and what this user changed since is kept on top.
    accepted.push({ id: r.id, element: r.element, sent });
  });
  return {
    accepted, toForce, toRemove, refused, full, retry,
  };
}
