import test from 'node:test';
import assert from 'node:assert/strict';
import { CHARACTERS } from '../characters';
import { animationFor } from '../sprites/spriteMetadata';
import { getFighterHurtbox } from './combatHelpers';
import { createMatchState, stepMatch } from './simulation';
import { createEmptyInput } from './inputs';

function makeFightingFixture(facing: 1 | -1, distance: number) {
  const state = createMatchState('lorena', 'damian', 'medium');
  state.phase = 'FIGHTING';
  state.fighters.forEach((f) => {
    f.state = 'IDLE';
    f.animId = 'idle';
    f.invulnFrames = 0;
  });
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * distance;
  return { state, lorena, opp };
}

test('Lorena crouchAttack1 and crouchAttack2L sprite metadata use 3 painted 224x200 frames', () => {
  for (const animId of ['crouchAttack1', 'crouchAttack2L'] as const) {
    const meta = animationFor('lorena', animId);
    assert.equal(meta.frameCount, 3);
    assert.equal(meta.frameWidth, 224);
    assert.equal(meta.frameHeight, 200);
    assert.equal(meta.footPivotX, 96);
    assert.equal(meta.footPivotY, 184);
  }
});

test('Lorena Crouch Punch (S + J/K/L) syncs [4, 4, 8] and keeps crouching hurtbox in both facings', () => {
  const move = CHARACTERS.lorena.moves.crouchA1;
  const totalTicks = move.startup + move.active + move.recovery;
  assert.equal(move.startup, 4);
  assert.equal(move.active, 4);
  assert.equal(move.recovery, 8);
  assert.equal(move.hitLevel, 'mid');
  const crouchHeight = Math.round(CHARACTERS.lorena.pushHeight * 0.68);

  for (const facing of [1, -1] as const) {
    for (const button of ['a1L', 'a1M', 'a1H'] as const) {
      const { state, lorena } = makeFightingFixture(facing, 320);
      const empty = createEmptyInput();
      stepMatch(state, { ...empty, down: true }, empty);

      const counts = [0, 0, 0];
      for (let t = 0; t < totalTicks; t++) {
        stepMatch(state, t === 0 ? { ...empty, down: true, [button]: true } : { ...empty, down: true }, empty);
        assert.equal(lorena.state, 'ATTACK');
        assert.equal(lorena.animId, 'crouchAttack1');
        const hb = getFighterHurtbox(lorena);
        assert.equal(hb.bottom - hb.top, crouchHeight);
        const sf = lorena.stateFrame;
        const expected: number = sf < move.startup ? 0 : sf < move.startup + move.active ? 1 : 2;
        assert.equal(lorena.animFrame, expected);
        counts[lorena.animFrame]++;
      }
      assert.deepEqual(counts, [4, 4, 8]);

      stepMatch(state, { ...empty, down: true }, empty);
      assert.equal(lorena.state, 'CROUCH');
      assert.equal(lorena.animId, 'crouchIdle');
    }
  }
});

test('Lorena Crouch L. Kick (S + U) triggers crouchAttack2L [4, 4, 8] while S + I/O keep crouchAttack2 sweep', () => {
  const crouchHeight = Math.round(CHARACTERS.lorena.pushHeight * 0.68);
  const empty = createEmptyInput();

  for (const facing of [1, -1] as const) {
    const { state, lorena } = makeFightingFixture(facing, 320);
    stepMatch(state, { ...empty, down: true }, empty);

    const counts = [0, 0, 0];
    for (let t = 0; t < 16; t++) {
      stepMatch(state, t === 0 ? { ...empty, down: true, a2L: true } : { ...empty, down: true }, empty);
      assert.equal(lorena.state, 'ATTACK');
      assert.equal(lorena.animId, 'crouchAttack2L');
      const hb = getFighterHurtbox(lorena);
      assert.equal(hb.bottom - hb.top, crouchHeight);
      const expected: number = lorena.stateFrame < 4 ? 0 : lorena.stateFrame < 8 ? 1 : 2;
      assert.equal(lorena.animFrame, expected);
      counts[lorena.animFrame]++;
    }
    assert.deepEqual(counts, [4, 4, 8]);

    stepMatch(state, { ...empty, down: true }, empty);
    assert.equal(lorena.state, 'CROUCH');
    assert.equal(lorena.animId, 'crouchIdle');

    for (const sweepBtn of ['a2M', 'a2H'] as const) {
      const sweepFix = makeFightingFixture(facing, 320);
      stepMatch(sweepFix.state, { ...empty, down: true }, empty);
      stepMatch(sweepFix.state, { ...empty, down: true, [sweepBtn]: true }, empty);
      assert.equal(sweepFix.lorena.animId, 'crouchAttack2');
    }
  }
});

test('Lorena Crouch Punch hits crouching targets cleanly and Crouch L. Kick hits low beating stand block', () => {
  const empty = createEmptyInput();

  for (const facing of [1, -1] as const) {
    // Crouch Punch connects on active frame 1 against crouching Damian
    const cpFix = makeFightingFixture(facing, 110);
    const oppCrouch = { ...empty, down: true };
    const startHpCp = cpFix.opp.health;
    let cpHitFrame = -1;
    for (let t = 0; t < 16; t++) {
      stepMatch(cpFix.state, t === 0 ? { ...empty, down: true, a1L: true } : { ...empty, down: true }, oppCrouch);
      if (cpFix.opp.health < startHpCp && cpHitFrame < 0) {
        cpHitFrame = cpFix.lorena.animFrame;
        break;
      }
    }
    assert.equal(startHpCp - cpFix.opp.health, CHARACTERS.lorena.moves.crouchA1.damage);
    assert.equal(cpHitFrame, 1);

    // Crouch L. Kick hits low through standing guard
    const clkStand = makeFightingFixture(facing, 112);
    const standGuard = facing === 1 ? { ...empty, right: true } : { ...empty, left: true };
    const startHpLow = clkStand.opp.health;
    let clkHitFrame = -1;
    for (let t = 0; t < 16; t++) {
      stepMatch(
        clkStand.state,
        t === 0 ? { ...empty, down: true, a2L: true } : { ...empty, down: true },
        standGuard
      );
      if (clkStand.opp.health < startHpLow && clkHitFrame < 0) {
        clkHitFrame = clkStand.lorena.animFrame;
        break;
      }
    }
    assert.equal(startHpLow - clkStand.opp.health, 42);
    assert.equal(clkHitFrame, 1);
    assert.equal(clkStand.opp.state, 'HITSTUN');

    // Crouch L. Kick is blocked by crouch guard
    const clkCrouchGuard = makeFightingFixture(facing, 112);
    const crouchGuard = facing === 1 ? { ...empty, down: true, right: true } : { ...empty, down: true, left: true };
    const startHpGuard = clkCrouchGuard.opp.health;
    for (let t = 0; t < 16; t++) {
      stepMatch(
        clkCrouchGuard.state,
        t === 0 ? { ...empty, down: true, a2L: true } : { ...empty, down: true },
        crouchGuard
      );
    }
    assert.equal(clkCrouchGuard.opp.health, startHpGuard);
    assert.equal(clkCrouchGuard.opp.state, 'BLOCK_CROUCH');
  }
});

test('Lorena Crouch Punch and Crouch L. Kick chain cleanly into Low Sweep (crouchA2)', () => {
  const empty = createEmptyInput();
  for (const starter of ['a1L', 'a2L'] as const) {
    const { state, lorena, opp } = makeFightingFixture(1, 95);
    const startHp = opp.health;
    stepMatch(state, { ...empty, down: true }, empty);
    for (let t = 0; t < 10; t++) {
      stepMatch(state, t === 0 ? { ...empty, down: true, [starter]: true } : { ...empty, down: true }, empty);
      if (opp.health < startHp) break;
    }
    assert.equal(lorena.moveHasHit, true);

    let canceledToSweep = false;
    for (let t = 0; t < 10; t++) {
      stepMatch(state, t === 0 ? { ...empty, down: true, a2H: true } : { ...empty, down: true }, empty);
      if (lorena.animId === 'crouchAttack2') {
        canceledToSweep = true;
        break;
      }
    }
    assert.equal(canceledToSweep, true, `${starter} should chain into crouchAttack2 sweep`);
  }
});
