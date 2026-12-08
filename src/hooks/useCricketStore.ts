import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { Team, Player, Match, Fixture, MatchHistory, Tournament, TradeProposal } from '@/types/cricket';
import { PLAYER_DATABASE } from '@/data/playerDatabase';
import { IPL_TEAMS_2025 } from '@/data/iplSquads';
import { getRandomVenue, IPL_VENUES } from '@/data/venues';
import { getPlayerCountry } from '@/data/playerCountries';
import { buildRandomTeams } from '@/lib/randomTeams';
import { mergeTeamRecordHistory, TeamRecordMatch } from '@/lib/recordBook';


interface CricketStore {
  teams: Team[];
  fixtures: Fixture[];
  currentMatch: Match | null;
  matchHistory: MatchHistory[];
  teamRecordHistory: TeamRecordMatch[];
  tournament: Tournament | null;
  tradeProposals: TradeProposal[];

  // Team actions
  addTeam: (team: Omit<Team, 'id' | 'playingXI' | 'impactOptions' | 'subUsed'>) => void;
  updateTeam: (id: string, updates: Partial<Team>) => void;
  removeTeam: (id: string) => void;
  resetTeams: () => void;

  // Player actions
  addPlayerToTeam: (teamId: string, player: Omit<Player, 'id' | 'position'>) => void;
  updatePlayer: (teamId: string, playerId: string, updates: Partial<Player>) => void;
  removePlayerFromTeam: (teamId: string, playerId: string) => void;
  tradePlayers: (team1Id: string, team1PlayerIds: string[], team2Id: string, team2PlayerIds: string[]) => void;

  // Trade Proposal actions
  createTradeProposal: (fromTeamId: string, fromTeamPlayerIds: string[], toTeamId: string, toTeamPlayerIds: string[]) => void;
  acceptTradeProposal: (proposalId: string) => void;
  rejectTradeProposal: (proposalId: string) => void;
  getTeamProposals: (teamId: string) => { sent: TradeProposal[]; received: TradeProposal[] };

  // Fixture actions
  generateFixtures: (format?: 'single' | 'double') => void;
  resetFixtures: () => void;
  regenerateFixture: (fixtureId: string) => void;
  
  // Tournament actions
  initializeTournament: (format: 'single' | 'double') => void;
  startPlayoffs: () => void;
  regeneratePlayoffs: () => void;
  updateTournamentStats: () => void;
  resetTournament: () => void;

  // Match actions
  createMatch: (team1Id: string, team2Id: string, team1Setup?: Match['team1Setup'], team2Setup?: Match['team2Setup'], fixtureId?: string) => Match;
  setCurrentMatch: (match: Match | null) => void;
  updateMatch: (updates: Partial<Match>) => void;
  completeMatch: (match: Match) => void;

  // History actions
  getMatchHistory: () => MatchHistory[];

  // Auto-generate sample data
  generateSampleTeams: (count: number) => void;
  generateRandomTeams: (count: number) => { ok: boolean; error?: string };

  // Playing XI and Impact Players
  setPlayingXI: (teamId: string, playerIds: string[]) => void;
  setImpactPlayers: (teamId: string, playerIds: string[]) => void;
}

// IndexedDB avoids localStorage's small quota for full ball-by-ball tournament history.
// Existing v4 localStorage data is migrated lazily on the first read without discarding it
// until the IndexedDB write succeeds.
const createIndexedDBStorage = () => {
  const databaseName = 't20-over-limits-storage';
  const storeName = 'zustand';
  let databasePromise: Promise<IDBDatabase> | null = null;

  const openDatabase = (): Promise<IDBDatabase> => {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is unavailable in this browser'));
    }
    if (!databasePromise) {
      databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(storeName)) {
            request.result.createObjectStore(storeName);
          }
        };
        request.onsuccess = () => {
          // Ask the browser to protect this database from automatic storage eviction.
          // This is best-effort; users can still clear site data themselves.
          if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
            void navigator.storage.persist().catch(() => undefined);
          }
          resolve(request.result);
        };
        request.onerror = () => reject(request.error || new Error('Unable to open IndexedDB'));
        request.onblocked = () => reject(new Error('IndexedDB upgrade is blocked by another tab'));
      });
    }
    return databasePromise;
  };

  const writeToDatabase = (db: IDBDatabase, name: string, value: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).put(value, name);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('Unable to save cricket data'));
      transaction.onabort = () => reject(transaction.error || new Error('Cricket data save was aborted'));
    });

  const read = async (name: string): Promise<string | null> => {
    let db: IDBDatabase;
    try {
      db = await openDatabase();
    } catch (error) {
      // Older/private browser contexts may not expose IndexedDB.
      if (typeof localStorage !== 'undefined') return localStorage.getItem(name);
      throw error;
    }

    const value = await new Promise<string | undefined>((resolve, reject) => {
      const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(name);
      request.onsuccess = () => resolve(request.result as string | undefined);
      request.onerror = () => reject(request.error || new Error('Unable to read saved cricket data'));
    });
    if (value !== undefined) return value;

    // One-time migration from the previous localStorage-backed store.
    const legacyValue = localStorage.getItem(name);
    if (legacyValue !== null) {
      await writeToDatabase(db, name, legacyValue);
      localStorage.removeItem(name);
    }
    return legacyValue;
  };

  return {
    getItem: read,
    setItem: async (name: string, value: string): Promise<void> => {
      let db: IDBDatabase;
      try {
        db = await openDatabase();
      } catch (error) {
        if (typeof localStorage !== 'undefined') {
          // Fallback only when IndexedDB itself is unavailable. Quota errors surface.
          localStorage.setItem(name, value);
          return;
        }
        throw error;
      }
      // Do not mask transaction/quota failures by pretending the IndexedDB write succeeded.
      await writeToDatabase(db, name, value);
    },
    removeItem: async (name: string): Promise<void> => {
      try {
        const db = await openDatabase();
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(storeName, 'readwrite');
          transaction.objectStore(storeName).delete(name);
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error || new Error('Unable to remove saved cricket data'));
          transaction.onabort = () => reject(transaction.error || new Error('Cricket data removal was aborted'));
        });
      } catch (error) {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(name);
          return;
        }
        throw error;
      }
    },
  };
};

const generateId = () => Math.random().toString(36).substring(2, 11);

const createSamplePlayer = (name: string, isOverseas: boolean = false): Omit<Player, 'id'> => ({
  name,
  isOverseas,
  batSkill: Math.floor(Math.random() * 40) + (isOverseas ? 50 : 30),
  bowlSkill: Math.floor(Math.random() * 40) + (isOverseas ? 30 : 20),
  runs: 0,
  balls: 0,
  fours: 0,
  sixes: 0,
  dismissed: false,
  dismissalInfo: '',
  oversBowled: 0,
  maidens: 0,
  wickets: 0,
  runsConceded: 0,
  isPlaying: false,
  widesConceded: 0,
  noBallsConceded: 0,
  dotBalls: 0,
});

export const useCricketStore = create<CricketStore>()(persist((set, get) => ({
  teams: [],
  fixtures: [],
  currentMatch: null,
  matchHistory: [],
  teamRecordHistory: [],
  tournament: null,
  tradeProposals: [],
  
  addTeam: (teamData) => {
    const team: Team = {
      ...teamData,
      id: generateId(),
      subUsed: false,
    };
    set(state => ({
      teams: [...state.teams, team]
    }));
  },
  
  updateTeam: (id, updates) => {
    set(state => ({
      teams: state.teams.map(team => 
        team.id === id ? { ...team, ...updates } : team
      )
    }));
  },
  
  removeTeam: (id) => {
    set(state => ({
      teams: state.teams.filter(team => team.id !== id)
    }));
  },

  resetTeams: () => {
    set({
      teams: [],
      fixtures: [],
      tournament: null,
      matchHistory: [],
      currentMatch: null,
    });
  },
  
  addPlayerToTeam: (teamId, playerData) => {
    const state = get();

    // Check if player already exists in another team
    const existingPlayer = state.teams
      .flatMap(team => team.squad)
      .find(p => p.name === playerData.name);

    if (existingPlayer && existingPlayer.currentTeamId && existingPlayer.currentTeamId !== teamId) {
      console.error(`Player ${playerData.name} is already in another team`);
      return;
    }

    const player: Player = {
      ...playerData,
      id: generateId(),
      currentTeamId: teamId,
      performanceHistory: {
        last5MatchesRuns: 0,
        last5MatchesWickets: 0,
        totalMatches: 0,
        totalRuns: 0,
        totalWickets: 0,
        averageRuns: 0,
        averageWickets: 0,
        formRating: 50,
      },
    };

    set(state => ({
      teams: state.teams.map(team =>
        team.id === teamId
          ? { ...team, squad: [...team.squad, player] }
          : team
      )
    }));
  },
  
  updatePlayer: (teamId, playerId, updates) => {
    set(state => ({
      teams: state.teams.map(team => 
        team.id === teamId 
          ? {
              ...team,
              squad: team.squad.map(player => 
                player.id === playerId ? { ...player, ...updates } : player
              )
            }
          : team
      )
    }));
  },
  
  removePlayerFromTeam: (teamId, playerId) => {
    set(state => ({
      teams: state.teams.map(team =>
        team.id === teamId
          ? {
              ...team,
              squad: team.squad.filter(player => player.id !== playerId).map(p => ({
                ...p,
                currentTeamId: undefined,
              })),
            }
          : team
      )
    }));
  },

  tradePlayers: (team1Id, team1PlayerIds, team2Id, team2PlayerIds) => {
    set(state => {
      const team1 = state.teams.find(t => t.id === team1Id);
      const team2 = state.teams.find(t => t.id === team2Id);

      if (!team1 || !team2) return state;

      // Get players to trade
      const team1PlayersToTrade = team1.squad.filter(p => team1PlayerIds.includes(p.id));
      const team2PlayersToTrade = team2.squad.filter(p => team2PlayerIds.includes(p.id));

      // Update team IDs for traded players
      const team1PlayersWithNewTeam = team2PlayersToTrade.map(p => ({ ...p, currentTeamId: team1Id }));
      const team2PlayersWithNewTeam = team1PlayersToTrade.map(p => ({ ...p, currentTeamId: team2Id }));

      return {
        teams: state.teams.map(team => {
          if (team.id === team1Id) {
            return {
              ...team,
              squad: [
                ...team.squad.filter(p => !team1PlayerIds.includes(p.id)),
                ...team1PlayersWithNewTeam,
              ],
            };
          }
          if (team.id === team2Id) {
            return {
              ...team,
              squad: [
                ...team.squad.filter(p => !team2PlayerIds.includes(p.id)),
                ...team2PlayersWithNewTeam,
              ],
            };
          }
          return team;
        }),
      };
    });
  },

  createTradeProposal: (fromTeamId, fromTeamPlayerIds, toTeamId, toTeamPlayerIds) => {
    const proposal: TradeProposal = {
      id: generateId(),
      fromTeamId,
      toTeamId,
      fromTeamPlayerIds,
      toTeamPlayerIds,
      status: 'pending',
      createdAt: new Date(),
    };

    set(state => ({
      tradeProposals: [...state.tradeProposals, proposal],
    }));
  },

  acceptTradeProposal: (proposalId) => {
    const state = get();
    const proposal = state.tradeProposals.find(p => p.id === proposalId);

    if (!proposal || proposal.status !== 'pending') return;

    // Execute the trade
    get().tradePlayers(
      proposal.fromTeamId,
      proposal.fromTeamPlayerIds,
      proposal.toTeamId,
      proposal.toTeamPlayerIds
    );

    // Update proposal status
    set(state => ({
      tradeProposals: state.tradeProposals.map(p =>
        p.id === proposalId
          ? { ...p, status: 'accepted' as const, respondedAt: new Date() }
          : p
      ),
    }));
  },

  rejectTradeProposal: (proposalId) => {
    set(state => ({
      tradeProposals: state.tradeProposals.map(p =>
        p.id === proposalId
          ? { ...p, status: 'rejected' as const, respondedAt: new Date() }
          : p
      ),
    }));
  },

  getTeamProposals: (teamId) => {
    const state = get();
    return {
      sent: state.tradeProposals.filter(p => p.fromTeamId === teamId),
      received: state.tradeProposals.filter(p => p.toTeamId === teamId && p.status === 'pending'),
    };
  },
  
  generateFixtures: (format: 'single' | 'double' = 'single') => {
    const { teams } = get();
    const fixtures: Fixture[] = [];
    
    // Generate first round of fixtures
    let venueIndex = 0;
    for (let i = 0; i < teams.length; i++) {
      for (let j = i + 1; j < teams.length; j++) {
        fixtures.push({
          id: generateId(),
          team1: teams[i],
          team2: teams[j],
          played: false,
          stage: 'league',
          venue: IPL_VENUES[venueIndex % IPL_VENUES.length],
        });
        venueIndex++;
      }
    }
    
    // For double round-robin, add reverse fixtures
    if (format === 'double') {
      const reverseFixtures = fixtures.map(f => ({
        id: generateId(),
        team1: f.team2,
        team2: f.team1,
        played: false,
        stage: 'league' as const,
        venue: IPL_VENUES[venueIndex++ % IPL_VENUES.length],
      }));
      fixtures.push(...reverseFixtures);
    }
    
    // Shuffle fixtures
    for (let i = fixtures.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [fixtures[i], fixtures[j]] = [fixtures[j], fixtures[i]];
    }
    
    set({ fixtures });
    get().initializeTournament(format);
  },

  resetFixtures: () => {
    set({
      fixtures: [],
      tournament: null,
      matchHistory: [],
      currentMatch: null,
    });
  },

  regenerateFixture: (fixtureId: string) => {
    set((state) => ({
      fixtures: state.fixtures.map(fixture => {
        if (fixture.id === fixtureId && fixture.played) {
          return { ...fixture, played: false, match: undefined };
        }
        return fixture;
      }),
      matchHistory: state.matchHistory.filter(mh => {
        const fixture = state.fixtures.find(f => f.id === fixtureId);
        if (!fixture || !fixture.match) return true;
        return mh.id !== fixture.match.id;
      }),
    }));
  },

  initializeTournament: (format: 'single' | 'double') => {
    const { fixtures } = get();
    const tournament: Tournament = {
      format,
      leagueMatches: fixtures.filter(f => f.stage === 'league'),
      playoffMatches: {
        qualifier1: null,
        eliminator: null,
        qualifier2: null,
        final: null,
      },
      isLeagueComplete: false,
      isPlayoffStarted: false,
      orangeCapHolder: null,
      purpleCapHolder: null,
    };
    set({ tournament });
  },

  startPlayoffs: () => {
    const { teams, matchHistory, fixtures } = get();
    
    // Only count league-stage matches for standings (same logic as PointsTable)
    const leagueMatchIds = new Set(
      fixtures
        .filter(f => f.stage === 'league' && f.played && f.match)
        .map(f => f.match!.id)
    );

    const leagueMatches = matchHistory.filter(m => leagueMatchIds.has(m.id));

    // Calculate points table to get top 4 teams — mirrors PointsTable logic exactly
    const statsMap = new Map<string, { team: typeof teams[0]; points: number; nrr: number; wins: number; tied: number }>();
    teams.forEach(team => {
      statsMap.set(team.id, { team, points: 0, nrr: 0, wins: 0, tied: 0 });
    });

    leagueMatches.forEach(match => {
      if (!match.isCompleted || !match.result) return;

      // Find stats entries (ID-first, name fallback)
      let s1 = statsMap.get(match.team1.id);
      let s2 = statsMap.get(match.team2.id);
      if (!s1) { for (const [, s] of statsMap) { if (s.team.name === match.team1.name) { s1 = s; break; } } }
      if (!s2) { for (const [, s] of statsMap) { if (s.team.name === match.team2.name) { s2 = s; break; } } }
      if (!s1 || !s2) return;

      if (match.result.includes('Tied')) {
        s1.tied++; s2.tied++;
        s1.points += 1; s2.points += 1;
      } else if (match.result.includes(match.team1.name)) {
        s1.wins++; s1.points += 2;
      } else {
        s2.wins++; s2.points += 2;
      }

      // NRR: use battingTeam field to correctly assign innings, not team1/team2 position
      if (match.firstInnings && match.secondInnings) {
        const fi = match.firstInnings;
        const si = match.secondInnings;
        const maxOvers = 20;
        const fiOvers = fi.ballsBowled > 0 ? Math.min(fi.ballsBowled / 6, maxOvers) : maxOvers;
        const siOvers = si.ballsBowled > 0 ? Math.min(si.ballsBowled / 6, maxOvers) : maxOvers;
        const team1BattedFirst = fi.battingTeam === match.team1.name;
        if (team1BattedFirst) {
          s1.nrr += (fi.totalRuns / fiOvers) - (si.totalRuns / siOvers);
          s2.nrr += (si.totalRuns / siOvers) - (fi.totalRuns / fiOvers);
        } else {
          s2.nrr += (fi.totalRuns / fiOvers) - (si.totalRuns / siOvers);
          s1.nrr += (si.totalRuns / siOvers) - (fi.totalRuns / fiOvers);
        }
      }
    });

    const teamStats = Array.from(statsMap.values());
    
    // Sort by points desc, then NRR desc
    teamStats.sort((a, b) => b.points - a.points || b.nrr - a.nrr);
    
    const top4 = teamStats.slice(0, 4);
    
    // Create playoff fixtures
    const qualifier1: Fixture = {
      id: generateId(),
      team1: top4[0].team,
      team2: top4[1].team,
      played: false,
      stage: 'qualifier1',
      venue: IPL_VENUES.find(v => v.id === 'narendra-modi') || getRandomVenue(),
    };
    
    const eliminator: Fixture = {
      id: generateId(),
      team1: top4[2].team,
      team2: top4[3].team,
      played: false,
      stage: 'eliminator',
      venue: IPL_VENUES.find(v => v.id === 'chepauk') || getRandomVenue(),
    };
    
    set(state => ({
      tournament: state.tournament ? {
        ...state.tournament,
        playoffMatches: {
          ...state.tournament.playoffMatches,
          qualifier1,
          eliminator,
        },
        isLeagueComplete: true,
        isPlayoffStarted: true,
      } : null,
      fixtures: [...state.fixtures, qualifier1, eliminator],
    }));
  },

  regeneratePlayoffs: () => {
    // Remove all playoff fixtures from the fixtures array and reset tournament playoff state
    set(state => ({
      fixtures: state.fixtures.filter(f => f.stage === 'league'),
      tournament: state.tournament ? {
        ...state.tournament,
        playoffMatches: {
          qualifier1: null,
          eliminator: null,
          qualifier2: null,
          final: null,
        },
        isPlayoffStarted: false,
      } : null,
    }));
    // Re-run startPlayoffs to regenerate from current points table
    get().startPlayoffs();
  },

  updateTournamentStats: () => {
    const { fixtures, tournament } = get();
    if (!tournament) return;

    // Only completed fixtures belonging to this tournament count; never use career totals.
    const completedMatches = new Map<string, Match>();
    fixtures.forEach(fixture => {
      const match = fixture.played ? fixture.match : null;
      if (match?.isCompleted && match.id) completedMatches.set(match.id, match);
    });

    const playerTotals = new Map<string, { player: Player; runs: number; wickets: number }>();
    const addPlayer = (player: Player | null | undefined, runs = 0, wickets = 0) => {
      if (!player?.id) return;
      const current = playerTotals.get(player.id) || { player, runs: 0, wickets: 0 };
      current.player = player;
      current.runs += Number.isFinite(runs) ? runs : 0;
      current.wickets += Number.isFinite(wickets) ? wickets : 0;
      playerTotals.set(player.id, current);
    };

    completedMatches.forEach(match => {
      // Batting totals come from each innings' batting card; bowling figures are stored
      // on the players in the match setups. Use IDs to avoid duplicate names merging.
      [match.firstInnings, match.secondInnings].forEach(innings => {
        innings?.battingOrder?.forEach(player => addPlayer(player, player.runs || 0, 0));
      });
      [match.team1Setup, match.team2Setup].forEach(setup => {
        [...(setup?.playingXI || []), ...(setup?.impactPlayers || [])].forEach(player => {
          addPlayer(player, 0, player.wickets || 0);
        });
        if (setup?.substitutedOutPlayer) addPlayer(setup.substitutedOutPlayer, 0, setup.substitutedOutPlayer.wickets || 0);
      });
    });

    let orange: { player: Player; runs: number } | null = null;
    let purple: { player: Player; wickets: number } | null = null;
    playerTotals.forEach(({ player, runs, wickets }) => {
      if (runs > 0 && (!orange || runs > orange.runs)) orange = { player, runs };
      if (wickets > 0 && (!purple || wickets > purple.wickets)) purple = { player, wickets };
    });

    set(state => ({
      tournament: state.tournament ? {
        ...state.tournament,
        orangeCapHolder: orange,
        purpleCapHolder: purple,
      } : null,
    }));
  },

  resetTournament: () => {
    set({
      fixtures: [],
      tournament: null,
      matchHistory: [],
      currentMatch: null,
    });
  },
  
  createMatch: (team1Id, team2Id, team1Setup, team2Setup, fixtureId) => {
    const { teams, fixtures } = get();
    // Prefer the live team; fall back to the fixture's snapshot so an older fixture never crashes
    const fx = fixtureId ? fixtures.find(f => f.id === fixtureId) : undefined;
    const team1 = teams.find(t => t.id === team1Id) || (fx && (fx.team1.id === team1Id ? fx.team1 : fx.team2))!;
    const team2 = teams.find(t => t.id === team2Id) || (fx && (fx.team2.id === team2Id ? fx.team2 : fx.team1))!;

    const match: Match = {
      id: generateId(),
      fixtureId,
      team1,
      team2,
      team1Setup: team1Setup || null,
      team2Setup: team2Setup || null,
      overs: 20,
      tossWinner: null,
      tossChoice: null,
      firstInnings: null,
      secondInnings: null,
      result: null,
      isLive: false,
      isCompleted: false,
      matchDate: new Date(),
      manOfTheMatch: null,
      currentInnings: 1,
    };

    return match;
  },
  
  setCurrentMatch: (match) => {
    set({ currentMatch: match });
  },
  
  updateMatch: (updates) => {
    set(state => ({
      currentMatch: state.currentMatch
        ? { ...state.currentMatch, ...updates }
        : null
    }));
  },

  completeMatch: (match) => {
    const completedMatch: MatchHistory = {
      ...match,
      isCompleted: true,
      completedAt: new Date(),
    };

    // Get all players who played in the match from both team setups
    const team1Players = match.team1Setup?.playingXI || [];
    const team2Players = match.team2Setup?.playingXI || [];
    // The outgoing player is no longer in playingXI after an Impact substitution,
    // but still participated and must retain the stats earned before leaving.
    const allPlayers = [
      ...team1Players,
      ...team2Players,
      ...(match.team1Setup?.substitutedOutPlayer ? [match.team1Setup.substitutedOutPlayer] : []),
      ...(match.team2Setup?.substitutedOutPlayer ? [match.team2Setup.substitutedOutPlayer] : []),
    ];

    console.log('Completing match - players who played:', allPlayers.length);

    // Create a map of player stats from the completed match
    const matchPlayerStats = new Map<string, { runs: number; wickets: number; name: string }>();
    allPlayers.forEach(player => {
      matchPlayerStats.set(player.id, {
        runs: player.runs,
        wickets: player.wickets,
        name: player.name
      });
      console.log(`Player ${player.name}: ${player.runs} runs, ${player.wickets} wickets`);
    });

    // Apply all updates in a single state change
    set(state => ({
      teams: state.teams.map(team => {
        // Check if this team was in the match
        const isTeam1 = team.id === match.team1.id;
        const isTeam2 = team.id === match.team2.id;

        if (!isTeam1 && !isTeam2) return team;

        return {
          ...team,
          squad: team.squad.map(statePlayer => {
            // Check if this player played in the match
            const matchStats = matchPlayerStats.get(statePlayer.id);

            if (!matchStats) return statePlayer;

            console.log(`Updating stats for ${matchStats.name}: +${matchStats.runs} runs, +${matchStats.wickets} wickets`);

            // Update performance history with match stats
            const currentHistory = statePlayer.performanceHistory || {
              last5MatchesRuns: 0,
              last5MatchesWickets: 0,
              totalMatches: 0,
              totalRuns: 0,
              totalWickets: 0,
              averageRuns: 0,
              averageWickets: 0,
              formRating: 50,
            };

            const updatedHistory = {
              last5MatchesRuns: currentHistory.last5MatchesRuns + matchStats.runs,
              last5MatchesWickets: currentHistory.last5MatchesWickets + matchStats.wickets,
              totalMatches: currentHistory.totalMatches + 1,
              totalRuns: currentHistory.totalRuns + matchStats.runs,
              totalWickets: currentHistory.totalWickets + matchStats.wickets,
              averageRuns: (currentHistory.totalRuns + matchStats.runs) / (currentHistory.totalMatches + 1),
              averageWickets: (currentHistory.totalWickets + matchStats.wickets) / (currentHistory.totalMatches + 1),
              formRating: Math.min(100, Math.max(0, 50 + matchStats.runs * 0.1 + matchStats.wickets * 2)),
            };

            console.log(`New totals for ${matchStats.name}: ${updatedHistory.totalRuns} runs, ${updatedHistory.totalWickets} wickets`);

            // Reset match-specific stats for the next game
            return {
              ...statePlayer,
              performanceHistory: updatedHistory,
              runs: 0,
              balls: 0,
              fours: 0,
              sixes: 0,
              wickets: 0,
              runsConceded: 0,
              oversBowled: 0,
              maidens: 0,
              dismissed: false,
              dismissalInfo: '',
              isPlaying: false,
            };
          }),
        };
      }),
      matchHistory: [...state.matchHistory, completedMatch],
      teamRecordHistory: mergeTeamRecordHistory(state.teamRecordHistory || [], [completedMatch]),
      fixtures: (() => {
        // Find the first UNPLAYED fixture between these two teams to mark as played
        // (handles double round-robin where teams meet twice)
        // Exact fixture this match was started from (if known and still unplayed)
        if (match.fixtureId && state.fixtures.some(f => f.id === match.fixtureId && !f.played)) {
          return state.fixtures.map(f => f.id === match.fixtureId ? { ...f, played: true, match: completedMatch } : f);
        }
        let marked = false;
        return state.fixtures.map(fixture => {
          if (marked) return fixture;
          const teamsMatch =
            (fixture.team1.id === match.team1.id && fixture.team2.id === match.team2.id) ||
            (fixture.team1.id === match.team2.id && fixture.team2.id === match.team1.id);
          if (teamsMatch && !fixture.played) {
            marked = true;
            return { ...fixture, played: true, match: completedMatch };
          }
          return fixture;
        });
      })(),
      currentMatch: state.currentMatch ? { ...state.currentMatch, isCompleted: true, result: match.result, manOfTheMatch: match.manOfTheMatch } : null,
    }));
    
    // Update tournament stats after match completion
    get().updateTournamentStats();
    
    // Check if league is complete
    const { fixtures, tournament } = get();
    if (tournament && !tournament.isLeagueComplete) {
      const leagueMatches = fixtures.filter(f => f.stage === 'league');
      const allLeagueComplete = leagueMatches.every(f => f.played);
      
      if (allLeagueComplete) {
        set(state => ({
          tournament: state.tournament ? {
            ...state.tournament,
            isLeagueComplete: true,
          } : null,
        }));
      }
    }

    // Handle playoff progression
    if (tournament?.isPlayoffStarted) {
      const state = get();
      const currentFixtures = state.fixtures;
      const currentTournament = state.tournament;
      
      // Get playoff fixtures
      const qualifier1Fixture = currentFixtures.find(f => f.stage === 'qualifier1');
      const eliminatorFixture = currentFixtures.find(f => f.stage === 'eliminator');
      const qualifier2Fixture = currentFixtures.find(f => f.stage === 'qualifier2');
      
      // Check if both Qualifier 1 and Eliminator are complete, and Qualifier 2 doesn't exist yet
      if (qualifier1Fixture?.played && eliminatorFixture?.played && !qualifier2Fixture) {
        // Get winner of Eliminator and loser of Qualifier 1
        const eliminatorWinner = eliminatorFixture.match?.result?.includes(eliminatorFixture.team1.name) 
          ? eliminatorFixture.team1 
          : eliminatorFixture.team2;
        
        const qualifier1Loser = qualifier1Fixture.match?.result?.includes(qualifier1Fixture.team1.name)
          ? qualifier1Fixture.team2
          : qualifier1Fixture.team1;
        
        // Create Qualifier 2: Loser of Q1 vs Winner of Eliminator
        const qualifier2: Fixture = {
          id: generateId(),
          team1: qualifier1Loser,
          team2: eliminatorWinner,
          played: false,
          stage: 'qualifier2',
          venue: IPL_VENUES.find(v => v.id === 'eden') || getRandomVenue(),
        };
        
        set(state => ({
          tournament: state.tournament ? {
            ...state.tournament,
            playoffMatches: {
              ...state.tournament.playoffMatches,
              qualifier2,
            },
          } : null,
          fixtures: [...state.fixtures, qualifier2],
        }));
      }
      
      // Check if both Qualifier 1 and Qualifier 2 are complete, create Final
      const updatedState = get();
      const updatedQ2 = updatedState.fixtures.find(f => f.stage === 'qualifier2');
      const finalFixture = updatedState.fixtures.find(f => f.stage === 'final');
      
      if (qualifier1Fixture?.played && updatedQ2?.played && !finalFixture) {
        // Get winners
        const qualifier1Winner = qualifier1Fixture.match?.result?.includes(qualifier1Fixture.team1.name)
          ? qualifier1Fixture.team1
          : qualifier1Fixture.team2;
        
        const qualifier2Winner = updatedQ2.match?.result?.includes(updatedQ2.team1.name)
          ? updatedQ2.team1
          : updatedQ2.team2;
        
        // Create Final: Winner of Q1 vs Winner of Q2
        const final: Fixture = {
          id: generateId(),
          team1: qualifier1Winner,
          team2: qualifier2Winner,
          played: false,
          stage: 'final',
          venue: IPL_VENUES.find(v => v.id === 'narendra-modi') || getRandomVenue(),
        };
        
        set(state => ({
          tournament: state.tournament ? {
            ...state.tournament,
            playoffMatches: {
              ...state.tournament.playoffMatches,
              final,
            },
          } : null,
          fixtures: [...state.fixtures, final],
        }));
      }
    }
  },

  getMatchHistory: () => {
    return get().matchHistory.sort((a, b) =>
      new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime()
    );
  },
  
  setPlayingXI: (teamId: string, playerIds: string[]) => {
    set(state => {
      // Update teams with lastMatchSetup
      const updatedTeams = state.teams.map(team => {
        if (team.id === teamId) {
          return {
            ...team,
            lastMatchSetup: {
              ...team.lastMatchSetup,
              playingXI: playerIds,
              impactPlayers: team.lastMatchSetup?.impactPlayers || [],
              openingPair: team.lastMatchSetup?.openingPair || ["", ""]
            }
          };
        }
        return team;
      });

      return {
        teams: updatedTeams,
        currentMatch: state.currentMatch ? {
          ...state.currentMatch,
          team1: updatedTeams.find(t => t.id === state.currentMatch!.team1.id) || state.currentMatch.team1,
          team2: updatedTeams.find(t => t.id === state.currentMatch!.team2.id) || state.currentMatch.team2,
          team1Setup: state.currentMatch.team1.id === teamId && state.currentMatch.team1Setup ? {
            ...state.currentMatch.team1Setup,
            playingXI: updatedTeams.find(t => t.id === teamId)!.squad.filter(p => playerIds.includes(p.id))
          } : state.currentMatch.team1Setup,
          team2Setup: state.currentMatch.team2.id === teamId && state.currentMatch.team2Setup ? {
            ...state.currentMatch.team2Setup,
            playingXI: updatedTeams.find(t => t.id === teamId)!.squad.filter(p => playerIds.includes(p.id))
          } : state.currentMatch.team2Setup,
        } : null
      };
    });
  },
  
  setImpactPlayers: (teamId: string, playerIds: string[]) => {
    set(state => {
      // Update teams with lastMatchSetup
      const updatedTeams = state.teams.map(team => {
        if (team.id === teamId) {
          return {
            ...team,
            lastMatchSetup: {
              ...team.lastMatchSetup!,
              impactPlayers: playerIds,
            }
          };
        }
        return team;
      });

      return {
        teams: updatedTeams,
        currentMatch: state.currentMatch ? {
          ...state.currentMatch,
          team1: updatedTeams.find(t => t.id === state.currentMatch!.team1.id) || state.currentMatch.team1,
          team2: updatedTeams.find(t => t.id === state.currentMatch!.team2.id) || state.currentMatch.team2,
          team1Setup: state.currentMatch.team1.id === teamId && state.currentMatch.team1Setup ? {
            ...state.currentMatch.team1Setup,
            impactPlayers: updatedTeams.find(t => t.id === teamId)!.squad.filter(p => playerIds.includes(p.id))
          } : state.currentMatch.team1Setup,
          team2Setup: state.currentMatch.team2.id === teamId && state.currentMatch.team2Setup ? {
            ...state.currentMatch.team2Setup,
            impactPlayers: updatedTeams.find(t => t.id === teamId)!.squad.filter(p => playerIds.includes(p.id))
          } : state.currentMatch.team2Setup,
        } : null
      };
    });
  },
  
  generateSampleTeams: (count) => {
    // Always spawn the real IPL 2025 franchises (up to 10) with their actual squads
    const teamsToCreate = IPL_TEAMS_2025.slice(0, Math.max(1, Math.min(count, IPL_TEAMS_2025.length)));
    const newTeams: Team[] = [];

    for (const franchise of teamsToCreate) {
      const team: Team = {
        id: generateId(),
        name: franchise.name,
        squad: [],
        subUsed: false,
      };

      for (const playerName of franchise.squad) {
        const dbData = PLAYER_DATABASE.find(p => p.name === playerName);
        // Fallback: spawn the player even if missing from PLAYER_DATABASE,
        // detecting overseas via the country mapping so squads stay complete.
        const country = getPlayerCountry(playerName, false);
        const inferredOverseas = country.code !== 'IND';
        const playerData = dbData ?? {
          name: playerName,
          imageUrl: undefined,
          isOverseas: inferredOverseas,
          batSkill: 55,
          bowlSkill: 55,
        };

        const player: Player = {
          id: generateId(),
          name: playerData.name,
          imageUrl: playerData.imageUrl,
          isOverseas: playerData.isOverseas,
          batSkill: playerData.batSkill,
          bowlSkill: playerData.bowlSkill,
          currentTeamId: team.id,
          performanceHistory: {
            last5MatchesRuns: 0,
            last5MatchesWickets: 0,
            totalMatches: 0,
            totalRuns: 0,
            totalWickets: 0,
            averageRuns: 0,
            averageWickets: 0,
            formRating: 50,
          },
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          dismissed: false,
          dismissalInfo: '',
          oversBowled: 0,
          maidens: 0,
          wickets: 0,
          runsConceded: 0,
          isPlaying: false,
          widesConceded: 0,
          noBallsConceded: 0,
          dotBalls: 0,
        };
        team.squad.push(player);
      }

      newTeams.push(team);
    }

    set(state => ({ teams: [...state.teams, ...newTeams] }));
  },

  generateRandomTeams: (count) => {
    const { teams } = get();
    const taken = teams.flatMap(t => t.squad.map(p => p.name));
    const { teams: specs, error } = buildRandomTeams(count, taken, teams.map(t => t.name));
    if (error) return { ok: false, error };
    const newTeams: Team[] = specs.map(spec => {
      const id = generateId();
      return {
        id,
        name: spec.name,
        subUsed: false,
        squad: spec.players.map(pd => ({
          id: generateId(),
          name: pd.name,
          imageUrl: pd.imageUrl,
          isOverseas: pd.isOverseas,
          batSkill: pd.batSkill,
          bowlSkill: pd.bowlSkill,
          currentTeamId: id,
          performanceHistory: { last5MatchesRuns: 0, last5MatchesWickets: 0, totalMatches: 0, totalRuns: 0, totalWickets: 0, averageRuns: 0, averageWickets: 0, formRating: 50 },
          runs: 0, balls: 0, fours: 0, sixes: 0, dismissed: false, dismissalInfo: '',
          oversBowled: 0, maidens: 0, wickets: 0, runsConceded: 0, isPlaying: false,
          widesConceded: 0, noBallsConceded: 0, dotBalls: 0,
        })),
      };
    });
    set(state => ({ teams: [...state.teams, ...newTeams] }));
    return { ok: true };
  },
}), {
  name: 'cricket-tournament-storage',
  version: 5,
  // Full match histories are stored in IndexedDB; v4 localStorage data migrates on first read.
  storage: createJSONStorage(() => createIndexedDBStorage()),
  // Completed fixtures only store a reference; the full match lives once in matchHistory
  partialize: (state: any) => ({
    ...state,
    fixtures: (state.fixtures || []).map((f: any) => f.match ? { ...f, match: { id: f.match.id, result: f.match.result } } : f),
  }),
  merge: (persisted: any, current: any) => {
    const merged = { ...current, ...(persisted || {}) };
    const history: any[] = merged.matchHistory || [];
    merged.teamRecordHistory = mergeTeamRecordHistory(merged.teamRecordHistory || [], history);
    merged.fixtures = (merged.fixtures || []).map((f: any) => {
      if (!f.match) return f;
      const full = history.find(m => m.id === f.match.id);
      return full ? { ...f, match: full } : f;
    });
    return merged;
  },
  migrate: (persisted: any, version: number) => {
    if (!persisted) return persisted;
    // v2/v3: resync batSkill/bowlSkill on every player from latest PLAYER_DATABASE (form-based)
    if (version < 3) {

      const syncPlayer = (p: any) => {
        if (!p || !p.name) return p;
        const ref = PLAYER_DATABASE.find(d => d.name === p.name);
        if (!ref) return p;
        return { ...p, batSkill: ref.batSkill, bowlSkill: ref.bowlSkill };
      };
      const syncTeam = (t: any) => t ? { ...t, squad: (t.squad || []).map(syncPlayer) } : t;
      persisted.teams = (persisted.teams || []).map(syncTeam);
    }
    return persisted;
  },
}));
