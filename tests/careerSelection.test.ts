import assert from 'node:assert/strict';
import test from 'node:test';
import { clubNames } from '../src/data/names';
import { useGame } from '../src/store/gameStore';

test('new career uses the exact club selected in the club rail', () => {
  for (const [index, club] of clubNames.entries()) {
    useGame.getState().newCareer(index);
    assert.equal(useGame.getState().userTeam?.short, club.short);
    assert.equal(useGame.getState().teams.length, clubNames.length);
  }
});
