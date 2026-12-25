import { verifyReveal } from "@baditaflorin/mesh-common";

export type Throw = "rock" | "paper" | "scissors";
export type Match = {
  p1: string;
  p2: string;
  p1Commit?: string;
  p2Commit?: string;
  p1Reveal?: { throw: Throw; salt: string };
  p2Reveal?: { throw: Throw; salt: string };
  winner?: string | "draw";
  ts: number;
};
export type Verdict = {
  winner: string | "draw" | null;
  /** The players whose throw is not the one they locked. */
  broken: string[];
};

const BEATS: Record<Throw, Throw> = { rock: "scissors", paper: "rock", scissors: "paper" };

/**
 * The result of a match, worked out from the two locks and the two throws and
 * never from the `winner` that a phone wrote down. Null until both are open.
 */
export async function judge(m: Match): Promise<Verdict | null> {
  if (!m.p1Reveal || !m.p2Reveal) return null;
  const honest = async (lock?: string, open?: { throw: Throw; salt: string }) =>
    !!lock &&
    !!open &&
    Object.hasOwn(BEATS, open.throw) &&
    (await verifyReveal(lock, { salt: open.salt, payload: open.throw }));
  const broken: string[] = [];
  if (!(await honest(m.p1Commit, m.p1Reveal))) broken.push(m.p1);
  if (!(await honest(m.p2Commit, m.p2Reveal))) broken.push(m.p2);
  if (broken.length) return { winner: null, broken };
  const a = m.p1Reveal.throw;
  const b = m.p2Reveal.throw;
  return { winner: a === b ? "draw" : BEATS[a] === b ? m.p1 : m.p2, broken };
}
