import assert from 'node:assert/strict';
import test from 'node:test';
import { RISK_POLICY_VERSION, actionsForClasses, assessRisk, severityForScore } from '../risk.js';

test('severity bands follow the documented rubric boundaries', () => {
  assert.equal(severityForScore(0), 'low');
  assert.equal(severityForScore(29), 'low');
  assert.equal(severityForScore(30), 'medium');
  assert.equal(severityForScore(59), 'medium');
  assert.equal(severityForScore(60), 'high');
  assert.equal(severityForScore(79), 'high');
  assert.equal(severityForScore(80), 'critical');
  assert.equal(severityForScore(100), 'critical');
  assert.equal(severityForScore(null), 'unassessed');
});

test('single data classes score deterministically', () => {
  assert.equal(assessRisk({ dataClasses: ['name'] }).score, 15);
  assert.equal(assessRisk({ dataClasses: ['email'] }).severity, 'medium');
  assert.equal(assessRisk({ dataClasses: ['phone'] }).severity, 'medium');
  assert.equal(assessRisk({ dataClasses: ['address'] }).score, 65);
  assert.equal(assessRisk({ dataClasses: ['credentials'] }).severity, 'critical');
  assert.equal(assessRisk({ dataClasses: ['financial'] }).severity, 'critical');
});

test('combinations add bounded increments and never exceed 100', () => {
  const combined = assessRisk({ dataClasses: ['email', 'name'] });
  assert.equal(combined.score, 50);
  assert.ok(combined.rationale.some((entry) => entry.code === 'MULTIPLE_CLASSES'));

  const identityCombination = assessRisk({ dataClasses: ['address', 'phone'] });
  assert.equal(identityCombination.score, 85);
  assert.ok(identityCombination.rationale.some((entry) => entry.code === 'IDENTITY_COMBINATION'));

  const capped = assessRisk({
    dataClasses: ['credentials', 'financial', 'address', 'phone'],
    activeMisuseEvidence: true,
  });
  assert.equal(capped.score, 100);
  assert.equal(capped.severity, 'critical');
  assert.equal(capped.policyVersion, RISK_POLICY_VERSION);
});

test('unknown data classes are unassessed rather than fabricated as low', () => {
  const result = assessRisk({ dataClasses: ['mystery'] });
  assert.equal(result.score, null);
  assert.equal(result.severity, 'unassessed');
  assert.ok(result.rationale.some((entry) => entry.code === 'UNKNOWN_DATA_CLASS'));
});

test('protective actions map to data classes and are ordered by priority', () => {
  const actions = actionsForClasses(['credentials']);
  const ids = actions.map((action) => action.id);
  assert.ok(ids.includes('CHANGE_AFFECTED_PASSWORD'));
  assert.ok(ids.includes('ENABLE_MFA'));
  assert.equal(actions[0].priority, 'high');

  const phoneActions = actionsForClasses(['phone']).map((action) => action.id);
  assert.ok(phoneActions.includes('CONTACT_CARRIER'));
  assert.ok(!phoneActions.includes('CHANGE_AFFECTED_PASSWORD'));

  assert.ok(actionsForClasses([]).length > 0);
});
