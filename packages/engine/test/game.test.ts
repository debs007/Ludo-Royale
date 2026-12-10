import { describe, expect, it } from 'vitest';
import {
  BASE,
  FINISH,
  GameRuleError,
  absoluteCell,
  applyMove,
  applyRoll,
  createGame,
  forfeitPlayer,
  getLegalMoves,
  skipTurn,
  type GameState,
} from '../src';

function game2(tokens0: number[], tokens1: number[], rules = {}): GameState {
  const g = createGame(['red', 'yellow'], rules);
  g.players[0].tokens = tokens0;
  g.players[1].tokens = tokens1;
  return g;
}

describe('dice and release', () => {
  it('rejects invalid dice values', () => {
    const g = createGame(['red', 'yellow']);
    expect(() => applyRoll(g, 0, 7)).toThrow(GameRuleError);
    expect(() => applyRoll(g, 0, 0)).toThrow(GameRuleError);
    expect(() => applyRoll(g, 0, 2.5)).toThrow(GameRuleError);
  });

  it('rejects rolls out of turn', () => {
    const g = createGame(['red', 'yellow']);
    expect(() => applyRoll(g, 1, 3)).toThrow(/NOT_YOUR_TURN|turn/);
  });

  it('passes the turn when all tokens are in base and the roll is not a release value', () => {
    const t = applyRoll(createGame(['red', 'yellow']), 0, 4);
    expect(t.state.currentSeat).toBe(1);
    expect(t.state.phase).toBe('awaiting_roll');
    expect(t.events.map((e) => e.type)).toEqual(['dice_rolled', 'no_moves', 'turn_changed']);
  });

  it('releases a token to the start cell on a six and grants an extra turn', () => {
    const r = applyRoll(createGame(['red', 'yellow']), 0, 6);
    expect(r.state.phase).toBe('awaiting_move');
    expect(getLegalMoves(r.state).every((m) => m.isRelease && m.to === 0)).toBe(true);
    const m = applyMove(r.state, 0, 2);
    expect(m.state.players[0].tokens).toEqual([BASE, BASE, 0, BASE]);
    expect(m.state.currentSeat).toBe(0);
    expect(m.events.some((e) => e.type === 'extra_turn' && e.reason === 'six')).toBe(true);
  });

  it('supports configurable release values', () => {
    const r = applyRoll(createGame(['red', 'yellow'], { releaseValues: [1, 6] }), 0, 1);
    expect(getLegalMoves(r.state)).toHaveLength(4);
  });

  it('increments state version on every transition', () => {
    const g = createGame(['red', 'yellow']);
    const r = applyRoll(g, 0, 6);
    const m = applyMove(r.state, 0, 0);
    expect([g.version, r.state.version, m.state.version]).toEqual([0, 1, 2]);
  });
});

describe('movement and captures', () => {
  it('moves along the track by the dice value', () => {
    let g = game2([5, BASE, BASE, BASE], [BASE, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 3).state;
    const t = applyMove(g, 0, 0);
    expect(t.state.players[0].tokens[0]).toBe(8);
    expect(t.events[0]).toMatchObject({ type: 'token_moved', from: 5, to: 8, path: [6, 7, 8] });
  });

  it('rejects moving a token in base without a release value', () => {
    let g = game2([5, BASE, BASE, BASE], [BASE, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 3).state;
    expect(() => applyMove(g, 0, 1)).toThrow(/cannot move/);
  });

  it('captures an opponent on a normal cell, sends it to base, grants extra turn', () => {
    // red progress 10 => abs 10. yellow start offset 26: abs 13 => yellow progress (13-26+52)%52 = 39
    let g = game2([10, BASE, BASE, BASE], [39, BASE, BASE, BASE]);
    expect(absoluteCell('yellow', 39)).toBe(13);
    // abs 13 is green's start (safe). Use abs 12 instead → yellow progress 38.
    g = game2([10, BASE, BASE, BASE], [38, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 2).state;
    const t = applyMove(g, 0, 0);
    expect(t.state.players[1].tokens[0]).toBe(BASE);
    expect(t.state.players[0].hasCaptured).toBe(true);
    expect(t.state.currentSeat).toBe(0);
    expect(t.events.find((e) => e.type === 'extra_turn')).toMatchObject({ reason: 'capture' });
  });

  it('does not capture on safe cells (start and star cells)', () => {
    // red to abs 8 (star). yellow at abs 8 => progress (8-26+52)%52 = 34
    let g = game2([5, BASE, BASE, BASE], [34, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 3).state;
    const t = applyMove(g, 0, 0);
    expect(t.state.players[1].tokens[0]).toBe(34);
    expect(t.events.some((e) => e.type === 'token_captured')).toBe(false);
  });

  it('captures on star cells when star safety is disabled', () => {
    let g = game2([5, BASE, BASE, BASE], [34, BASE, BASE, BASE], { starCellsSafe: false });
    g = applyRoll(g, 0, 3).state;
    expect(applyMove(g, 0, 0).state.players[1].tokens[0]).toBe(BASE);
  });

  it('enforces blockades when enabled', () => {
    // yellow blockade at abs 12 (progress 38), red at 10 cannot pass with 4
    let g = game2([10, BASE, BASE, BASE], [38, 38, BASE, BASE], { blockadesEnabled: true });
    g = applyRoll(g, 0, 4).state;
    // no legal moves → turn passes
    expect(g.currentSeat).toBe(1);
  });
});

describe('home column and finishing', () => {
  it('enters the home column after progress 50', () => {
    let g = game2([48, BASE, BASE, BASE], [BASE, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 5).state;
    const t = applyMove(g, 0, 0);
    expect(t.state.players[0].tokens[0]).toBe(53);
  });

  it('requires an exact roll to finish', () => {
    let g = game2([54, BASE, BASE, BASE], [BASE, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 3).state; // 57 > 56: illegal → no moves
    expect(g.currentSeat).toBe(1);
  });

  it('allows overshoot when exact roll is disabled', () => {
    let g = game2([54, BASE, BASE, BASE], [BASE, BASE, BASE, BASE], { exactRollToFinish: false });
    g = applyRoll(g, 0, 5).state;
    expect(applyMove(g, 0, 0).state.players[0].tokens[0]).toBe(FINISH);
  });

  it('declares the winner when all tokens finish', () => {
    let g = game2([FINISH, FINISH, FINISH, 53], [10, BASE, BASE, BASE]);
    g = applyRoll(g, 0, 3).state;
    const t = applyMove(g, 0, 3);
    expect(t.state.phase).toBe('finished');
    expect(t.state.winnerSeat).toBe(0);
    expect(t.state.rankings).toEqual([0, 1]);
    expect(() => applyRoll(t.state, 1, 3)).toThrow(/finished/);
  });

  it('continues for places in all_but_one mode', () => {
    const g0 = createGame(['red', 'green', 'yellow'], { endCondition: 'all_but_one' });
    g0.players[0].tokens = [FINISH, FINISH, FINISH, 55];
    g0.players[1].tokens = [20, BASE, BASE, BASE];
    g0.players[2].tokens = [5, BASE, BASE, BASE];
    const g = applyRoll(g0, 0, 1).state;
    const t = applyMove(g, 0, 3);
    expect(t.state.phase).toBe('awaiting_roll');
    expect(t.state.players[0].finishedRank).toBe(1);
    expect(t.state.currentSeat).toBe(1);
  });
});

describe('turn rules', () => {
  it('forfeits the turn after three consecutive sixes', () => {
    let g = game2([10, BASE, BASE, BASE], [BASE, BASE, BASE, BASE]);
    g = applyMove(applyRoll(g, 0, 6).state, 0, 0).state;
    g = applyMove(applyRoll(g, 0, 6).state, 0, 0).state;
    const t = applyRoll(g, 0, 6);
    expect(t.events.some((e) => e.type === 'turn_forfeited')).toBe(true);
    expect(t.state.currentSeat).toBe(1);
  });

  it('skips a turn on timeout', () => {
    const t = skipTurn(createGame(['red', 'yellow']), 0, 'timeout');
    expect(t.state.currentSeat).toBe(1);
  });

  it('ends a 2-player game when one player forfeits', () => {
    const t = forfeitPlayer(createGame(['red', 'yellow']), 0, 'abandoned');
    expect(t.state.phase).toBe('finished');
    expect(t.state.winnerSeat).toBe(1);
  });

  it('continues a 4-player game after a forfeit and skips that seat', () => {
    const g = createGame(['red', 'green', 'yellow', 'blue']);
    const t = forfeitPlayer(g, 1, 'abandoned');
    expect(t.state.phase).toBe('awaiting_roll');
    const afterRed = applyRoll(t.state, 0, 2).state;
    expect(afterRed.currentSeat).toBe(2);
  });
});
