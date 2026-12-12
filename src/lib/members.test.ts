import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MEMBER_ROLES, isMemberRole, isSecurityLevel, roleAtLeast } from './api';
import { displayNameError, iamCredentialError, memberUsernameError, nameKey, newPasswordError, normalizeMemberUsername } from './validation';

describe('member roles and rules (#6, MEM-1, MEM-3, IAM-6)', () => {
  it('orders the roles Reader < Reporter < Editor < Chief Editor', () => {
    assert.deepEqual([...MEMBER_ROLES], ['Reader', 'Reporter', 'Editor', 'Chief Editor']);
    assert.equal(roleAtLeast('Chief Editor', 'Reader'), true);
    assert.equal(roleAtLeast('Editor', 'Editor'), true);
    assert.equal(roleAtLeast('Reporter', 'Editor'), false);
    assert.equal(roleAtLeast('Reader', 'Reporter'), false);
    assert.equal(isMemberRole('Admin'), false);
    assert.equal(isMemberRole('Chief Editor'), true);
  });

  it('knows the security levels 0–5 (MEM-2)', () => {
    assert.equal(isSecurityLevel(0), true);
    assert.equal(isSecurityLevel(5), true);
    assert.equal(isSecurityLevel(6), false);
    assert.equal(isSecurityLevel('1'), false);
  });

  it('checks local usernames after trimming and lowercasing', () => {
    assert.equal(normalizeMemberUsername('  Igor.Gravemind '), 'igor.gravemind');
    assert.equal(memberUsernameError(' Valid_Name-1.x '), null);
    assert.equal(memberUsernameError('ab')?.code, 'too_short');
    assert.equal(memberUsernameError('a'.repeat(65))?.code, 'too_long');
    assert.equal(memberUsernameError('has space')?.code, 'invalid_format');
    assert.equal(memberUsernameError('')?.code, 'required');
  });

  it('checks passwords and display names', () => {
    assert.equal(newPasswordError('x'.repeat(11))?.code, 'too_short');
    assert.equal(newPasswordError('x'.repeat(12)), null);
    assert.equal(newPasswordError('x'.repeat(1025))?.code, 'too_long');
    assert.equal(displayNameError(' AGTDarkShadow04 '), null);
    assert.equal(displayNameError('x'.repeat(42)), null);
    assert.equal(displayNameError('x'.repeat(43))?.code, 'too_long');
    assert.equal(displayNameError('a\u0007b')?.code, 'invalid_format');
    assert.equal(displayNameError('  ')?.code, 'required');
  });

  it('compares names ignoring case, in NFC (plan §3)', () => {
    assert.equal(nameKey(' Ana '), nameKey('ANA'));
    assert.equal(nameKey('Cafe\u0301'), nameKey('CAFÉ'));
    assert.notEqual(nameKey('Ana'), nameKey('Anna'));
  });

  it('accepts any AGT credential of 1–42 code points without control characters, untrimmed', () => {
    assert.equal(iamCredentialError(' q"uo,te+s\\ok ', 'password'), null);
    assert.equal(iamCredentialError('🚀'.repeat(42), 'travellerName'), null);
    assert.equal(iamCredentialError('🚀'.repeat(43), 'travellerName')?.code, 'too_long');
    assert.equal(iamCredentialError('a\rb', 'travellerName')?.code, 'invalid_format');
    assert.equal(iamCredentialError('', 'password')?.code, 'required');
  });
});
