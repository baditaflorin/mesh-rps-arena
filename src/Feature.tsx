import { useEffect, useRef, useState } from "react";
import {
  MeshNameInput,
  QRExchange,
  commit,
  randomSalt,
  verifyReveal,
  makeScanPayload,
  safeJson,
  useStorageNamespace,
  useXP,
  type MeshConfig,
  type YRoom,
} from "@baditaflorin/mesh-common";
import { judge, type Match, type Throw, type Verdict } from "./judge";

type Props = { room: YRoom | null; config: MeshConfig };

const NAME_KEY = "displayName";
const secretKey = (m: string, peerId: string) => `rps:secret:${peerId}:${m}`;
const matchKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function Feature({ room, config }: Props) {
  if (!room) {
    return (
      <div className="viral-screen">
        <h1>rps arena</h1>
        <p className="viral-status">Connecting…</p>
      </div>
    );
  }
  return <Body room={room} config={config} />;
}

function Body({ room, config }: { room: YRoom; config: MeshConfig }) {
  const ns = useStorageNamespace(config.storagePrefix);
  const matches = room.doc.getMap<Match>("matches");
  const names = room.doc.getMap<string>("names");
  const awardTargetRef = useRef<string | null>(null);
  const xp = useXP(room, "rps:xp", {
    // `awardTo` is intentionally closed by default. Only the canonical
    // scorer below opens this one synchronous award for a verified winner.
    canAwardTo: (peerId) => awardTargetRef.current === peerId,
  });
  const [name, setName] = useState(() => ns.get<string>(NAME_KEY) ?? "");
  const [, rerender] = useState(0);

  useEffect(() => {
    if (name) ns.set(NAME_KEY, name);
  }, [name, ns]);

  useEffect(() => {
    const ms = room.doc.getMap<Match>("matches");
    const names = room.doc.getMap<string>("names");
    const cb = () => rerender((n) => n + 1);
    ms.observe(cb);
    names.observe(cb);
    return () => {
      ms.unobserve(cb);
      names.unobserve(cb);
    };
  }, [room]);

  useEffect(() => {
    if (name.trim()) names.set(room.peerId, name.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, room.peerId]);

  const challenge = (otherId: string, otherName?: string) => {
    if (!name.trim() || otherId === room.peerId) return;
    if (otherName) names.set(otherId, otherName);
    const k = matchKey(room.peerId, otherId);
    if (!matches.has(k)) {
      const m: Match = {
        p1: room.peerId < otherId ? room.peerId : otherId,
        p2: room.peerId < otherId ? otherId : room.peerId,
        ts: Date.now(),
      };
      matches.set(k, m);
    }
  };

  const submitThrow = async (k: string, t: Throw) => {
    const m = matches.get(k);
    if (!m) return;
    const isP1 = m.p1 === room.peerId;
    if (!isP1 && m.p2 !== room.peerId) return;
    const salt = randomSalt();
    const c = await commit(t, salt);
    ns.set(secretKey(k, room.peerId), JSON.stringify({ t, salt }));
    const updated: Match = isP1 ? { ...m, p1Commit: c.hash } : { ...m, p2Commit: c.hash };
    matches.set(k, updated);
  };

  const reveal = async (k: string) => {
    const m = matches.get(k);
    if (!m) return;
    const stored = ns.get<string>(secretKey(k, room.peerId));
    if (!stored) return;
    const parsed = safeJson<{ t: Throw; salt: string }>(stored, { maxBytes: 4096, maxDepth: 4 });
    if (!parsed.ok) return;
    const { t, salt } = parsed.value;
    const isP1 = m.p1 === room.peerId;
    if (!isP1 && m.p2 !== room.peerId) return;
    const expected = isP1 ? m.p1Commit : m.p2Commit;
    if (!expected) return;
    const ok = await verifyReveal(expected, { salt, payload: t });
    if (!ok) return;
    // Read again: the other phone may have revealed while this one was checking.
    const now = matches.get(k) ?? m;
    const updated: Match = isP1
      ? { ...now, p1Reveal: { throw: t, salt } }
      : { ...now, p2Reveal: { throw: t, salt } };
    const verdict = await judge(updated);
    if (verdict?.winner) updated.winner = verdict.winner;
    matches.set(k, updated);
  };

  const myPayload = makeScanPayload(room.roomId, room.peerId, name.trim() || "anon");

  // Every phone checks both throws against their locks by itself; nobody has to
  // believe the result that the other phone wrote down.
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  // XP is awarded once per match: p1 is the canonical scorer, so two peers
  // can't double-award.
  const awardedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let gone = false;
    const check = async (m: Match, k: string) => {
      const verdict = await judge(m);
      if (!verdict || gone) return;
      setVerdicts((all) => ({ ...all, [k]: verdict }));
      if (!verdict.winner || verdict.winner === "draw") return;
      if (awardedRef.current.has(k) || m.p1 !== room.peerId) return;
      awardedRef.current.add(k);
      awardTargetRef.current = verdict.winner;
      try {
        xp.awardTo(verdict.winner, 1);
      } finally {
        awardTargetRef.current = null;
      }
    };
    const cb = () => matches.forEach((m, k) => void check(m, k));
    matches.observe(cb);
    cb();
    return () => {
      gone = true;
      matches.unobserve(cb);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.peerId]);

  const board = xp.leaderboard(50);

  const myMatches: Array<Match & { k: string }> = [];
  matches.forEach((m, k) => {
    if (m.p1 === room.peerId || m.p2 === room.peerId) myMatches.push({ ...m, k });
  });
  myMatches.sort((a, b) => b.ts - a.ts);

  // Everyone who has typed a name in this room (the shared `names` map),
  // minus yourself and anyone you already have a match with. Lets two people
  // in the same room challenge each other with one tap — no QR scan needed.
  const challengeable: Array<{ peerId: string; name: string }> = [];
  names.forEach((n, peerId) => {
    if (peerId === room.peerId) return;
    if (matches.has(matchKey(room.peerId, peerId))) return;
    challengeable.push({ peerId, name: n });
  });
  challengeable.sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="viral-screen">
      <header>
        <h1>rps arena</h1>
        <p className="viral-status">
          {matches.size} matches · {room.peerCount + 1} present
        </p>
        <p className="viral-help">
          Rock-paper-scissors with no trust needed: each throw is locked as a hash first, then
          revealed — neither player can peek or change their move. Try it with two browser tabs.
        </p>
      </header>

      <MeshNameInput
        className="viral-name"
        value={name}
        onChange={setName}
        placeholder="your name"
        maxLength={48}
      />

      <section>
        <h2 className="viral-section-title">players here</h2>
        {!name.trim() ? (
          <p className="viral-empty">type your name above so others can challenge you</p>
        ) : challengeable.length === 0 ? (
          <p className="viral-empty">
            no one else yet — open this page in a second tab, or share the QR below
          </p>
        ) : (
          <ul className="rps-list">
            {challengeable.map((p) => (
              <li key={p.peerId} className="viral-card rps-player">
                <strong>{p.name}</strong>
                <button
                  type="button"
                  className="viral-primary"
                  onClick={() => challenge(p.peerId, p.name)}
                >
                  challenge
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <QRExchange
        myPayload={myPayload}
        showLabel="your code"
        scanLabel="scan to challenge"
        persistVisibilityKey={`${config.storagePrefix}:qr:visible`}
        onScan={(parsed) => challenge(parsed.peerId, parsed.extra ?? undefined)}
      />

      <section>
        <h2 className="viral-section-title">your matches</h2>
        {myMatches.length === 0 ? (
          <p className="viral-empty">no challenges yet</p>
        ) : (
          <ul className="rps-list">
            {myMatches.map((m) => {
              const isP1 = m.p1 === room.peerId;
              const opp = isP1 ? m.p2 : m.p1;
              const myCommit = isP1 ? m.p1Commit : m.p2Commit;
              const oppCommit = isP1 ? m.p2Commit : m.p1Commit;
              const myReveal = isP1 ? m.p1Reveal : m.p2Reveal;
              const oppReveal = isP1 ? m.p2Reveal : m.p1Reveal;
              const verdict = verdicts[m.k];
              const phase: string = verdict
                ? "finished"
                : myReveal || oppReveal
                  ? "revealing"
                  : myCommit && oppCommit
                    ? "ready to reveal"
                    : myCommit || oppCommit
                      ? "waiting on opponent commit"
                      : "pick a throw";
              return (
                <li key={m.k} className="viral-card">
                  <strong>
                    vs {names.get(opp) ?? opp.slice(0, 6)} · {phase}
                  </strong>
                  {!myCommit && !verdict && (
                    <div className="rps-throws">
                      {(["rock", "paper", "scissors"] as Throw[]).map((t) => (
                        <button
                          key={t}
                          type="button"
                          className="viral-ghost"
                          onClick={() => submitThrow(m.k, t)}
                        >
                          {t === "rock" ? "🪨" : t === "paper" ? "📄" : "✂️"} {t}
                        </button>
                      ))}
                    </div>
                  )}
                  {myCommit && !myReveal && oppCommit && (
                    <button type="button" className="viral-primary" onClick={() => reveal(m.k)}>
                      reveal my throw
                    </button>
                  )}
                  {verdict?.winner && (
                    <p>
                      result: {m.p1Reveal?.throw} vs {m.p2Reveal?.throw} →{" "}
                      <strong>
                        {verdict.winner === "draw"
                          ? "draw"
                          : verdict.winner === room.peerId
                            ? "you win 🏆"
                            : "you lose"}
                      </strong>
                      <br />
                      Your phone checked both throws: they are the ones that were locked.
                    </p>
                  )}
                  {verdict && !verdict.winner && (
                    <p role="alert">
                      {verdict.broken.includes(room.peerId)
                        ? "Your throw is not the one that was locked."
                        : "The other throw is not the one that was locked."}{" "}
                      This match does not count.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h2 className="viral-section-title">leaderboard</h2>
        {board.length === 0 ? (
          <p className="viral-empty">no wins yet</p>
        ) : (
          <ol className="rps-board">
            {board.map((entry) => (
              <li key={entry.peerId} className={entry.peerId === room.peerId ? "is-me" : ""}>
                <strong>{names.get(entry.peerId) ?? entry.peerId.slice(0, 6)}</strong>{" "}
                <span>+{entry.xp}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
