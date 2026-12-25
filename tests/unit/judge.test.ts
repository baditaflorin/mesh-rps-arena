import { describe, expect, it } from "vitest";
import { commit } from "@baditaflorin/mesh-common";
import { judge, type Match, type Throw } from "../../src/judge";

const match = async (a: Throw, b: Throw): Promise<Match> => ({
  p1: "ana",
  p2: "ben",
  p1Commit: (await commit(a, "s1")).hash,
  p2Commit: (await commit(b, "s2")).hash,
  p1Reveal: { throw: a, salt: "s1" },
  p2Reveal: { throw: b, salt: "s2" },
  ts: 0,
});

describe("the judge", () => {
  it("knows the rules", async () => {
    expect((await judge(await match("rock", "scissors")))?.winner).toBe("ana");
    expect((await judge(await match("rock", "paper")))?.winner).toBe("ben");
    expect((await judge(await match("scissors", "paper")))?.winner).toBe("ana");
    expect((await judge(await match("paper", "paper")))?.winner).toBe("draw");
  });

  it("waits until both throws are open", async () => {
    expect(await judge({ ...(await match("rock", "paper")), p2Reveal: undefined })).toBeNull();
  });

  it("refuses a throw that was changed after it was locked", async () => {
    const m = await match("rock", "scissors");
    const cheat: Match = { ...m, p2Reveal: { throw: "paper", salt: "s2" }, winner: "ben" };
    expect(await judge(cheat)).toEqual({ winner: null, broken: ["ben"] });
    expect(await judge({ ...m, p1Commit: undefined })).toEqual({ winner: null, broken: ["ana"] });
  });
});
