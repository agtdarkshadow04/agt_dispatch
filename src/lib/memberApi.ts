/** The member UI's API calls (#6, MEM-6, IAM-6, MEM-11), all through `apiRequest()` (FE-2). */
import type { MemberSession } from './api';
import { ApiError, apiRequest } from './client';

/** The signed-in member, or null when no member session is valid. */
export async function getMemberSession(signal?: AbortSignal): Promise<MemberSession | null> {
  try {
    return await apiRequest<MemberSession>('/api/member/session', { signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export const memberSignIn = (username: string, password: string, rememberMe: boolean) =>
  apiRequest<MemberSession>('/api/member/login', { method: 'POST', json: { username, password, rememberMe } });

/** The Traveller Name and password go to AGT IAM unchanged (IAM-6): never trimmed. */
export const memberIamSignIn = (travellerName: string, password: string, rememberMe: boolean) =>
  apiRequest<MemberSession>('/api/member/iam/login', { method: 'POST', json: { travellerName, password, rememberMe } });

/** Ends this session, or with `allDevices` every session of the member (MEM-11). */
/**
 * Signs the member out (MEM-11: every session with `allDevices`). A `401` means this session had already ended (it
 * expired, or the Admin, a role change or `iam.enabled` ended it): this device is signed out all the same, so a
 * single-device sign-out succeeds. With `allDevices` the `401` is thrown, because the server ended none of the
 * member's other sessions; the caller says so.
 */
export async function memberSignOut(allDevices = false): Promise<void> {
  try {
    await apiRequest<null>('/api/member/logout', { method: 'POST', ...(allDevices ? { json: { allDevices: true } } : {}) });
  } catch (error) {
    if (allDevices || !(error instanceof ApiError && error.status === 401)) throw error;
  }
}

export const changeMemberPassword = (currentPassword: string, password: string) =>
  apiRequest<MemberSession>('/api/member/password', { method: 'POST', json: { currentPassword, password } });
