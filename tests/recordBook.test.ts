import { test, expect } from "bun:test";
import { playerRecords, historyRecords, mergeTeamRecordHistory, parseWinner, rank, THRESHOLDS } from "../src/lib/recordBook";

const row = (name: string, o: any = {}) => ({ player_name: name, matches_batted: 0, total_runs: 0, balls_faced: 0, highest_score: 0, fifties: 0, hundreds: 0, fours: 0, sixes: 0, not_outs: 0, matches_bowled: 0, total_wickets: 0, balls_bowled: 0, runs_conceded: 0, best_bowling_wickets: 0, best_bowling_runs: 0, maidens: 0, ...o });

test("empty datasets", () => {
  const p = playerRecords([]);
  [...p.batting, ...p.bowling].forEach(r => expect(r.entries).toEqual([]));
  const h = historyRecords([]);
  expect(h.matchCount).toBe(0);
  h.team.forEach(r => expect(r.unavailable).toBeTruthy());
});

test("thresholds and calculations", () => {
  const rows = [
    row("A", { matches_batted: 10, not_outs: 2, total_runs: 400, balls_faced: 300 }),
    row("B", { matches_batted: 3, not_outs: 0, total_runs: 300, balls_faced: 90 }), // below both thresholds
    row("C", { matches_bowled: 10, balls_bowled: 120, runs_conceded: 150, total_wickets: 10, best_bowling_wickets: 4, best_bowling_runs: 20 }),
    row("D", { matches_bowled: 2, balls_bowled: 30, runs_conceded: 20, total_wickets: 4, best_bowling_wickets: 4, best_bowling_runs: 12 }),
  ];
  const p = playerRecords(rows);
  const get = (id: string) => [...p.batting, ...p.bowling].find(r => r.id === id)!;
  expect(get("avg").entries.map(e => e.name)).toEqual(["A"]);
  expect(get("avg").entries[0].display).toBe("50.00");
  expect(get("sr").entries[0].display).toBe("133.33");
  expect(get("runs").entries.map(e => e.name)).toEqual(["A", "B"]);
  expect(get("econ").entries.map(e => e.name)).toEqual(["C"]);
  expect(get("econ").entries[0].display).toBe("7.50");
  expect(get("bbi").entries.map(e => e.display)).toEqual(["4/12", "4/20"]);
  expect(THRESHOLDS.bowlBalls).toBe(120);
});

test("ties at the cutoff are all kept", () => {
  const items = [5, 4, 3, 3, 3, 3, 1].map((v, i) => ({ v, i }));
  const out = rank(items, x => x.v, x => ({ name: String(x.i), value: x.v, display: "" }), { limit: 3 });
  expect(out.map(e => e.value)).toEqual([5, 4, 3, 3, 3, 3]);
});

const m = (t1: string, t2: string, result: string | null, d: number, extra: any = {}) => ({
  id: `${t1}-${t2}-${d}`, isCompleted: true, result, completedAt: new Date(2026, 0, d).toISOString(),
  team1: { name: t1 }, team2: { name: t2 },
  team1Setup: { playingXI: [{ name: t1 + "1" }] }, team2Setup: { playingXI: [{ name: t2 + "1" }] },
  firstInnings: { battingTeam: t1, totalRuns: 180, wickets: 5 }, secondInnings: { battingTeam: t2, totalRuns: 150, wickets: 9 }, ...extra,
});

test("history: team scores, win margins, and older formats", () => {
  expect(parseWinner(m("X", "Y", "Z won by 3 runs", 1) as any)).toBeNull();
  expect(parseWinner(m("X", "Y", "Match Tied - Super Over!", 1) as any)).toBeNull();
  const hist = [
    m("X", "Y", "X won by 30 runs", 1, { manOfTheMatch: { name: "X1" } }),
    m("X", "Y", "X won by 5 wickets", 2),
    m("Y", "X", "Y won by 2 runs", 3),
    m("X", "Y", "Match Tied - Super Over!", 4),
    { result: null, team1: { name: "X" } } as any, // incomplete/old entry ignored
  ];
  const h = historyRecords(hist as any);
  expect(h.matchCount).toBe(4);
  const t = (id: string) => h.team.find(r => r.id === id)!;
  expect(h.team.map(r => r.id)).toEqual(["ht", "lt", "bwr", "bww"]);
  expect(t("ht").entries[0]).toMatchObject({ name: "X", value: 180, display: "180/5" });
  expect(t("lt").entries[0]).toMatchObject({ name: "Y", value: 150, display: "150/9" });
  expect(t("bwr").entries[0].display).toBe("30 runs");
  expect(t("bww").entries[0].display).toBe("5 wkts");
});

test("team records accumulate across tournament resets without saving full match data", () => {
  const previous = m("Old XI", "Opposition", "Old XI won by 12 runs", 1, {
    team1Setup: { playingXI: [{ name: "Player One" }] },
    firstInnings: { battingTeam: "Old XI", totalRuns: 210, wickets: 3 },
    secondInnings: { battingTeam: "Opposition", totalRuns: 198, wickets: 8 },
  });
  const nextTournament = m("New XI", "Rivals", "New XI won by 6 wickets", 2, {
    team1Setup: { playingXI: [{ name: "Player Two" }] },
    firstInnings: { battingTeam: "Rivals", totalRuns: 72, wickets: 10 },
    secondInnings: { battingTeam: "New XI", totalRuns: 73, wickets: 4 },
  });

  const savedBeforeReset = mergeTeamRecordHistory([], [previous]);
  const savedAfterReset = mergeTeamRecordHistory(savedBeforeReset, [nextTournament, previous]);
  const records = historyRecords(savedAfterReset);
  const get = (id: string) => records.team.find(r => r.id === id);

  expect(savedAfterReset).toHaveLength(2);
  expect(savedAfterReset[0]).not.toHaveProperty("team1Setup");
  expect(savedAfterReset[0]).toMatchObject({ id: "Old XI-Opposition-1", result: "Old XI won by 12 runs" });
  expect(get("ht")?.entries[0]).toMatchObject({ name: "Old XI", value: 210 });
  expect(get("lt")?.entries[0]).toMatchObject({ name: "Rivals", value: 72 });
  expect(get("bwr")?.entries[0]).toMatchObject({ name: "Old XI", value: 12 });
  expect(get("bww")?.entries[0]).toMatchObject({ name: "New XI", value: 6 });
});

test("team record archive skips incomplete matches", () => {
  const completed = m("X", "Y", "X won by 3 runs", 1);
  expect(mergeTeamRecordHistory([], [
    { ...completed, isCompleted: false },
    { ...completed, result: null },
  ])).toEqual([]);
});
