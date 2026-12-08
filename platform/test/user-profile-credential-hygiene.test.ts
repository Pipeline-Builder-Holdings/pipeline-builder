// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Self-service credential hygiene in `userProfileService`:
 *   - an EMAIL change voids every outstanding forgot-password link — each was
 *     mailed to the OLD address, and must not let whoever reads that mailbox
 *     set a password on an account that no longer signs in with it;
 *   - a PASSWORD change publishes the access version the rotation's bump
 *     PRODUCED, not a re-read that a concurrent bump could have moved.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockResetTokenDeleteMany = jest.fn<AnyFn>();
const mockPublishUserRevocation = jest.fn<AnyFn>();
const mockReplacePassword = jest.fn<AnyFn>();
const mockFindByIdAndUpdate = jest.fn<AnyFn>();
const USER_ID = '507f1f77bcf86cd799439011';

/** `User.findById(id).select(...)` — awaitable (changePassword) and `.lean()`-able (updateProfile). */
const userDoc = { _id: USER_ID, email: 'alice@old.example', password: 'h', comparePassword: async () => true };
const selectResult = () => Object.assign(Promise.resolve(userDoc), { lean: async () => userDoc });

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('../src/services/cascade-outbox.js', () => ({ enqueueCascade: jest.fn(async () => []) }));
jest.unstable_mockModule('../src/helpers/sso-enforcement.js', () => ({ findSsoEnforcementForEmail: async () => null }));
jest.unstable_mockModule('../src/models/index.js', () => ({
  PasswordResetToken: { deleteMany: (...a: unknown[]) => mockResetTokenDeleteMany(...a) },
  Role: {},
  RoleAssignment: {},
  User: {
    findById: () => ({ select: selectResult }),
    findOne: async () => null,
    findByIdAndUpdate: (...a: unknown[]) => ({ lean: async () => mockFindByIdAndUpdate(...a) }),
  },
  UserOrganization: {},
  Organization: {},
  UserPreferences: {},
}));
jest.unstable_mockModule('../src/services/password-rotation.js', () => ({
  replacePasswordAndEndSessions: (...a: unknown[]) => mockReplacePassword(...a),
}));
jest.unstable_mockModule('../src/helpers/session-revocation.js', () => ({
  publishUserRevocation: (...a: unknown[]) => mockPublishUserRevocation(...a),
  publishUserDeletionRevocation: jest.fn(),
}));
jest.unstable_mockModule('../src/services/api-key-service.js', () => ({ apiKeyService: { revokeAllForUser: async () => 2 } }));
jest.unstable_mockModule('../src/services/auth-service.js', () => ({ authService: {} }));
jest.unstable_mockModule('../src/services/user-cascade.js', () => ({ deleteUserCascade: jest.fn() }));
jest.unstable_mockModule('../src/helpers/active-org-info.js', () => ({
  loadActiveOrgInfo: jest.fn(async () => ({ organizationName: 'Org', activeOrgRole: 'member' })),
}));
jest.unstable_mockModule('../src/helpers/password-policy.js', () => ({ assertNewPasswordAcceptable: jest.fn() }));
jest.unstable_mockModule('../src/utils/mongo-tx.js', () => ({ withMongoTransaction: jest.fn() }));

const { userProfileService } = await import('../src/services/user-profile-service.js');

beforeEach(() => {
  mockResetTokenDeleteMany.mockReset().mockResolvedValue({ deletedCount: 1 });
  mockPublishUserRevocation.mockReset().mockResolvedValue(undefined);
  mockReplacePassword.mockReset().mockResolvedValue(42);
  mockFindByIdAndUpdate.mockReset().mockResolvedValue({ _id: USER_ID, email: 'alice@new.example' });
});

describe('updateProfile — an email change voids forgot-password links', () => {
  it('deletes every outstanding reset token when the address changes', async () => {
    await userProfileService.updateProfile(USER_ID, { email: 'alice@new.example' });
    expect(mockResetTokenDeleteMany).toHaveBeenCalledWith({ userId: USER_ID });
  });

  it('leaves them alone when the address did not change', async () => {
    await userProfileService.updateProfile(USER_ID, { email: 'Alice@Old.example' });
    expect(mockResetTokenDeleteMany).not.toHaveBeenCalled();
  });
});

describe('changePassword — publishes the version the rotation produced', () => {
  it('passes replacePasswordAndEndSessions\'s returned access version to publishUserRevocation', async () => {
    await userProfileService.changePassword(USER_ID, 'old', 'NewPassw0rd!');
    expect(mockPublishUserRevocation).toHaveBeenCalledWith(USER_ID, 42);
  });
});
