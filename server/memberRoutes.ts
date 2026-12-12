/**
 * Member routes (#6, MEM-6, IAM-6) and the Admin's Members tab (MEM-7). The one authentication hook
 * (`server/authentication.ts`) decides who may call each route from its path; handlers read `request.member`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { setAudit } from './audit';
import type { AppContext } from './context';
import { setting } from './context';
import { IamClient, iamStatus } from './iam';
import type { IamTraveller } from './iam';
import { AdminMemberService, MemberAuthService } from './members';
import type { MemberSessionResult } from './members';
import { SECURITY, errorResponses } from './openapi';
import {
  AdminMemberSchema, IamLoginSchema, IamStatusSchema, MemberCreateSchema, MemberListQuery, MemberLoginSchema,
  MemberPageSchema, MemberPasswordChangeSchema, MemberPasswordSchema, MemberReplaceSchema, MemberResultSchema,
  MemberLogoutSchema, MemberSessionSchema, NoContent,
} from './schemas';
import { toMemberSession } from './repository';
import { clearMemberCookie, memberTokenHash, setMemberCookie } from './session';

declare module 'fastify' {
  interface FastifyRequest {
    /** What AGT IAM answered, from the route's `prepare` step (IAM-6). */
    iamTraveller?: IamTraveller;
  }
}

const MemberIdParams = Type.Object({ id: Type.String({ maxLength: 64 }) }, { additionalProperties: false });

/** Sets the member cookie and names the member in the audit entry (LOG-10). */
function signedIn(context: AppContext, request: FastifyRequest, reply: FastifyReply, result: MemberSessionResult, rememberMe: boolean) {
  setMemberCookie(context, request, reply, result.token, result.expiresAt);
  setAudit(request, { actorType: 'member', actor: result.member.username });
  // MEM-11, LOG-14: the audit entry may say that Remember me was chosen, never the expiry.
  if (rememberMe) setAudit(request, { details: { rememberMe: true } });
  return result.member;
}

export function registerMemberRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  const login = context.config.rateLimits.login;
  // Each route gets its own counter on rateLimits.login (SEC-7).
  const loginLimit = { rateLimit: { max: login.max, timeWindow: login.windowMinutes * 60_000 } };

  // ------------------------------------------------------------- the member's own routes (MEM-6)

  app.post('/api/member/login', {
    // Only a session row is written: not a data write (MEM-6).
    config: { writesData: false, ...loginLimit },
    schema: {
      operationId: 'memberLogin', tags: ['auth'], summary: 'Signs a local member in and sets the member session cookie.',
      security: SECURITY.csrf,
      body: MemberLoginSchema,
      response: { 200: MemberSessionSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    const rememberMe = request.body.rememberMe === true && setting(context, 'session.rememberMe');
    const result = await new MemberAuthService(context).login(request.body.username, request.body.password, request.log, rememberMe);
    return signedIn(context, request, reply, result, rememberMe);
  });

  app.post('/api/member/iam/login', {
    config: {
      // The first sign-in creates the member; every sign-in refreshes their name, tier and role (IAM-6, IAM-7).
      writesData: true,
      ...loginLimit,
      // AGT IAM is asked before the data write and outside the write lock (IAM-6 step 2, BAK-8).
      prepare: async (request) => {
        const body = request.body as { travellerName: string; password: string };
        const log = {
          error: (message: string) => request.log.error({ source: 'auth' }, message),
          warn: (message: string) => request.log.warn({ source: 'auth' }, message),
        };
        request.iamTraveller = await new MemberAuthService(context).verifyIam(body.travellerName, body.password, new IamClient(context, log));
      },
    },
    schema: {
      operationId: 'memberIamLogin', tags: ['auth'],
      summary: 'Signs a member in with their AGT account through AGT IAM and sets the member session cookie.',
      description: '`403 iam_disabled` while `iam.enabled` is off, `503 iam_unavailable` while it is on but not configured. '
        + 'The first sign-in creates the member; each sign-in sets their role from their AGT IAM tier (`iam.roleMap`).',
      security: SECURITY.csrf,
      body: IamLoginSchema,
      response: { 200: MemberSessionSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    const rememberMe = request.body.rememberMe === true && setting(context, 'session.rememberMe');
    const result = new MemberAuthService(context).completeIamLogin(request.iamTraveller!, rememberMe);
    // LOG-14: "AGT sign-in" and nothing more (IAM-6), plus Remember me when chosen (MEM-11).
    setAudit(request, { details: { method: 'AGT sign-in' } });
    return signedIn(context, request, reply, result, rememberMe);
  });

  app.post('/api/member/logout', {
    config: { writesData: false },
    schema: {
      operationId: 'memberLogout', tags: ['auth'], summary: 'Ends the member\'s session and clears the member cookie.',
      description: 'With `{ "allDevices": true }`, ends every session of the member, the current one included (MEM-11).',
      security: SECURITY.memberWrite,
      body: MemberLogoutSchema,
      response: { 204: NoContent, ...errorResponses },
    },
    // The body is optional: without one, only the current session ends.
    preValidation: async (request) => { request.body ??= {}; },
  }, async (request, reply) => {
    const allDevices = request.body?.allDevices === true;
    new MemberAuthService(context).logout(memberTokenHash(request), allDevices);
    if (allDevices) setAudit(request, { details: { allDevices: true } });
    clearMemberCookie(context, request, reply);
    return reply.status(204).send(null);
  });

  app.get('/api/member/session', {
    config: { writesData: false },
    schema: {
      operationId: 'getMemberSession', tags: ['auth'], summary: 'Returns the signed-in member.',
      security: SECURITY.memberRead,
      response: { 200: MemberSessionSchema, ...errorResponses },
    },
  }, async (request) => toMemberSession(request.member!));

  app.post('/api/member/password', {
    config: { writesData: true, ...loginLimit },
    schema: {
      operationId: 'changeMemberPassword', tags: ['auth'],
      summary: 'Changes a local member\'s own password and ends their other sessions; the current one stays.',
      description: 'Needs the current password. An AGT member gets `409 managed_by_iam`: their password is their AGT account\'s.',
      security: SECURITY.memberWrite,
      body: MemberPasswordChangeSchema,
      response: { 200: MemberSessionSchema, ...errorResponses },
    },
  }, async (request) => {
    const member = await new MemberAuthService(context)
      .changePassword(request.member!, memberTokenHash(request)!, request.body.currentPassword, request.body.password, request.log);
    setAudit(request, { targetType: 'member', targetId: member.id });
    return toMemberSession(member);
  });

  // ------------------------------------------------------------- the Admin's Members tab (MEM-7)

  app.get('/api/admin/members', {
    config: { writesData: false },
    schema: {
      operationId: 'listMembers', tags: ['members'], summary: 'Lists member accounts, newest first, a page at a time.',
      security: SECURITY.adminRead,
      querystring: MemberListQuery,
      response: { 200: MemberPageSchema, ...errorResponses },
    },
  }, async (request) => new AdminMemberService(context).list(request.query));

  app.post('/api/admin/members', {
    config: { writesData: true },
    schema: {
      operationId: 'createMember', tags: ['members'], summary: 'Creates a local member account.',
      security: SECURITY.adminWrite,
      body: MemberCreateSchema,
      response: { 201: MemberResultSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    const member = await new AdminMemberService(context).create(request.body);
    setAudit(request, {
      targetType: 'member', targetId: member.id, details: { username: member.username, role: member.role, securityLevel: member.securityLevel },
    });
    return reply.status(201).send({ member, notices: [] });
  });

  app.put('/api/admin/members/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'replaceMember', tags: ['members'],
      summary: 'Replaces a member\'s display name, role, security level and active flag.',
      description: 'A role or security level change or a deactivation signs the member out everywhere (AUTH-4, MEM-7). For an '
        + 'AGT member only `isActive` may change (`409 managed_by_iam`).',
      security: SECURITY.adminWrite,
      params: MemberIdParams,
      body: MemberReplaceSchema,
      response: { 200: MemberResultSchema, ...errorResponses },
    },
  }, async (request) => {
    const { member, changed } = new AdminMemberService(context).replace(request.params.id, request.body);
    // LOG-14: the changed field names, the new role and level, never the display name.
    setAudit(request, {
      targetType: 'member', targetId: member.id,
      details: {
        username: member.username, changed,
        ...(changed.includes('role') ? { role: member.role } : {}),
        ...(changed.includes('securityLevel') ? { securityLevel: member.securityLevel } : {}),
      },
    });
    return { member, notices: [] };
  });

  app.post('/api/admin/members/:id/password', {
    config: { writesData: true },
    schema: {
      operationId: 'setMemberPassword', tags: ['members'], summary: 'Sets a local member\'s password and signs them out everywhere.',
      security: SECURITY.adminWrite,
      params: MemberIdParams,
      body: MemberPasswordSchema,
      response: { 200: AdminMemberSchema, ...errorResponses },
    },
  }, async (request) => {
    const member = await new AdminMemberService(context).setPassword(request.params.id, request.body.password);
    setAudit(request, { targetType: 'member', targetId: member.id, details: { username: member.username } });
    return member;
  });

  app.delete('/api/admin/members/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'deleteMember', tags: ['members'],
      summary: 'Deletes a member account and their sessions; their articles keep their name as text.',
      security: SECURITY.adminWrite,
      params: MemberIdParams,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    const member = new AdminMemberService(context).delete(request.params.id);
    setAudit(request, { targetType: 'member', targetId: member.id, details: { username: member.username } });
    return reply.status(204).send(null);
  });

  app.post('/api/admin/members/:id/logout', {
    // Only session rows are deleted: not a data write (MEM-11, BAK-8).
    config: { writesData: false },
    schema: {
      operationId: 'logoutMember', tags: ['members'],
      summary: 'Signs a member out on every device without deactivating them (MEM-11).',
      security: SECURITY.adminWrite,
      params: MemberIdParams,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    const { member, ended } = new AdminMemberService(context).logout(request.params.id);
    setAudit(request, { targetType: 'member', targetId: member.id, details: { username: member.username, sessions: ended } });
    return reply.status(204).send(null);
  });

  app.get('/api/admin/iam', {
    config: { writesData: false },
    schema: {
      operationId: 'getIamStatus', tags: ['members'],
      summary: 'Returns AGT sign-in\'s status: whether it is on, available, and what is missing (IAM-1).',
      security: SECURITY.adminRead,
      response: { 200: IamStatusSchema, ...errorResponses },
    },
  }, async () => iamStatus(context));
}
