/**
 * TypeBox schemas for every API request and response. Fastify uses them to
 * validate requests and serialize responses, and @fastify/swagger turns them
 * into the OpenAPI document at /api/openapi.json (see server/openapi.ts).
 *
 * Response schemas list every field: Fastify's serializer drops properties a
 * schema does not declare, which keeps internal fields out of public responses.
 * Request schemas only check shape; the shared rules in src/lib/validation.ts
 * still produce the per-field messages.
 */
import { Type } from '@sinclair/typebox';
import type { TSchema } from '@sinclair/typebox';
import { MEMBER_ROLES } from '../src/lib/api';
import { ADMIN_ERROR_CODES, ERROR_CODES, FIELD_CODES } from '../src/lib/errors';

const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const Uuid = Type.String({ format: 'uuid', description: 'Lowercase RFC 9562 version 4 UUID.' });
const Timestamp = Type.String({ description: 'ISO 8601 UTC timestamp ending in Z.' });

// ------------------------------------------------------------------ shared

const codeList = (codes: readonly string[]) => codes.map((code) => `\`${code}\``).join(', ');
const ParamsSchema = Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]));

/** A field-level validation error, also used for `notices` (API-2, API-6). */
export const FieldErrorSchema = Type.Object({
  field: Type.String({ description: 'The request property; dotted for nested ones (`links.2`).' }),
  code: Type.String({ description: `Field code: ${codeList(FIELD_CODES)}. Clients translate it (I18N-6).` }),
  message: Type.String({ description: 'English text; clients show it only for a code they do not know.' }),
  params: Type.Optional(ParamsSchema),
}, { description: 'Field error or notice.' });

export const ErrorBodySchema = Type.Object({
  error: Type.String({
    description: `Stable snake_case error code: ${codeList([...ERROR_CODES, ...ADMIN_ERROR_CODES])}. Clients translate it (I18N-6).`,
  }),
  message: Type.String({ description: 'English, human-readable message; clients show it only for a code they do not know.' }),
  fields: Type.Optional(Type.Array(FieldErrorSchema, { description: 'Per-field errors, for `validation_failed`.' })),
  params: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
    description: 'Values the translated text needs: `{ retryAfterSeconds }` for `rate_limited` and `maintenance` (with a '
      + '`Retry-After` header), `{ maxBytes }` for `file_too_large` and `field_too_large`, `{ key }` for `defined_in_config`.',
  })),
}, { description: 'Error response.' });

export const OkSchema = Type.Object({ ok: Type.Literal(true) });
export const IdParams = Type.Object({ id: Type.String({ maxLength: 64 }) }, { additionalProperties: false });
export const NoContent = Type.Null({ description: 'No content.' });
export const BinaryFile = Type.String({ format: 'binary' });

/** A binary success response with the given media types (errors stay JSON through the `default` response). */
export const binaryResponse = (description: string, mediaTypes: string[]) => ({
  description,
  content: Object.fromEntries(mediaTypes.map((mediaType) => [mediaType, { schema: BinaryFile }])),
});

// ------------------------------------------------------------------ settings

export const PublicSettingsSchema = Type.Object({
  siteTitle: Type.String(),
  supportUrl: Type.String(),
  publicUrl: Type.Union([Type.String(), Type.Null()], { description: 'The address visitors use (`site.publicUrl`, config file only), or null when unset (CFG-10).' }),
  iam: Type.Object({
    signIn: Type.Boolean({ description: 'True while AGT sign-in is on and configured (IAM-1).' }),
    url: Type.Optional(Type.String({ description: 'AGT IAM\'s address (`iam.baseUrl`), only while `signIn` is true (IAM-10).' })),
  }),
  rememberMe: Type.Object({
    enabled: Type.Boolean({ description: 'Whether the sign-in page offers Keep me signed in on this device (MEM-11).' }),
    days: Type.Integer({ description: '`session.rememberMeDays`.' }),
  }),
  uploads: Type.Object({
    membersManage: Type.Boolean({ description: 'Whether members manage their own images (`uploads.membersManage`, UPL-5).' }),
    maxImageBytes: Type.Integer({ description: 'The largest image a member may upload (`uploads.maxImageBytes`).' }),
  }),
  embedOrigins: Type.Array(Type.String(), { description: 'The sites that may frame the embed (`embed.allowedOrigins`, config file only, EMB-2): `["*"]` for any site, `[]` for none (#36).' }),
});

export const SettingStateSchema = Type.Object({
  key: Type.String(),
  value: Type.Unknown(),
  source: Type.Union([Type.Literal('config'), Type.Literal('dashboard'), Type.Literal('default')]),
  locked: Type.Boolean({ description: 'True when config.yaml defines the key; the dashboard cannot change it.' }),
  default: Type.Unknown(),
  description: Type.String(),
});

export const SettingsUpdateSchema = Type.Object({
  values: Type.Record(Type.String(), Type.Unknown(), {
    description: 'Setting key → new value, or null to reset it to its default.',
  }),
}, { additionalProperties: false });

// ------------------------------------------------------------------ auth & setup

export const SetupStatusSchema = Type.Object({ adminExists: Type.Boolean(), setupPasswordConfigured: Type.Boolean() });
export const UsernameSchema = Type.Object({ username: Type.String() });
export const SessionSchema = Type.Object({
  username: Nullable(Type.String()),
  setupPasswordStillSet: Type.Boolean({ description: 'True while the setup password is still in the environment.' }),
  csrfHeader: Type.String(),
  version: Type.String({ description: 'The app version (SemVer), as in `package.json`.' }),
});

// ------------------------------------------------------------------ backup & restore

export const RestoreFormSchema = Type.Object({
  backup: Type.String({ format: 'binary', description: 'Backup ZIP downloaded from GET /api/admin/backup.' }),
  action: Type.Optional(Type.Union([Type.Literal('preview'), Type.Literal('restore')], { default: 'preview' })),
});

export const UploadFormSchema = Type.Object({
  file: Type.String({ format: 'binary', description: 'A PNG, JPEG, WebP or GIF image, at most `uploads.maxImageBytes` (SEC-9).' }),
});

export const UploadSchema = Type.Object({
  id: Uuid,
  url: Type.String({ description: 'The image\'s path on this app, `/uploads/<id>.<ext>`: put it in an article\'s text, or send `id` as `coverUploadId`.' }),
  mimeType: Type.String({ description: 'The type detected from the file\'s bytes.' }),
  sizeBytes: Type.Integer(),
  width: Type.Integer(),
  height: Type.Integer(),
}, { description: 'An uploaded image, unused until an article uses it; unused images are deleted after 24 hours (UPL-3).' });

const ImageUseSchema = Type.Object({
  targetType: Type.Union([Type.Literal('article'), Type.Literal('revision')], { description: '`article`, or `revision`: an article\'s open proposed edit.' }),
  targetId: Uuid,
  title: Type.String({ description: 'The article\'s title.' }),
  status: Type.String({ description: 'The article\'s status, or `deleted`.' }),
  url: Nullable(Type.String({ description: 'The article\'s page in the public UI, if the caller has one to open.' })),
});

const ImageFields = {
  id: Uuid,
  url: Type.String({ description: 'The image\'s path, `/uploads/<id>.<ext>`.' }),
  mimeType: Type.String(),
  sizeBytes: Type.Integer(),
  width: Type.Integer(),
  height: Type.Integer(),
  createdAt: Timestamp,
  unusedSince: Nullable(Timestamp),
};

export const AdminImageSchema = Type.Object({
  ...ImageFields,
  sha256: Type.String(),
  uploader: Type.Object({
    type: Type.Union([Type.Literal('admin'), Type.Literal('member'), Type.Literal('anonymous'), Type.Literal('deleted_member')]),
    id: Type.Optional(Uuid),
    username: Type.Optional(Type.String()),
  }),
  useCount: Type.Integer(),
  uses: Type.Array(ImageUseSchema, { description: 'At most 20 uses.' }),
}, { description: 'An upload as the Admin sees it (UPL-4).' });

export const AdminImagePageSchema = Type.Object({ items: Type.Array(AdminImageSchema), nextCursor: Nullable(Type.String()) });

export const ImageSummarySchema = Type.Object({
  count: Type.Integer(), totalBytes: Type.Integer(), unusedCount: Type.Integer(), unusedBytes: Type.Integer(),
});

export const ImageCleanupSchema = Type.Object({ deleted: Type.Integer(), bytes: Type.Integer() });

export const MemberImageSchema = Type.Object({
  ...ImageFields,
  inUse: Type.Boolean(),
  uses: Type.Array(ImageUseSchema, { description: 'Only the uses the member may read, so `inUse` can be true while it is empty.' }),
}, { description: 'One of the member\'s own uploads (UPL-5).' });

export const MemberImagePageSchema = Type.Object({ items: Type.Array(MemberImageSchema), nextCursor: Nullable(Type.String()) });

const imagePaging = {
  cursor: Type.Optional(Type.String({ maxLength: 512 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Defaults to 25.' })),
  unused: Type.Optional(Type.Boolean({ description: 'Only unused images.' })),
};

export const AdminImageListQuery = Type.Object({
  ...imagePaging,
  uploader: Type.Optional(Type.String({ maxLength: 64, description: 'Only this member\'s uploads.' })),
}, { additionalProperties: false });

export const MemberImageListQuery = Type.Object(imagePaging, { additionalProperties: false });

export const RestoreReportSchema = Type.Object({
  createdAt: Timestamp,
  appVersion: Type.String(),
  schemaVersion: Type.Integer(),
  upgradedFromSchemaVersion: Nullable(Type.Integer()),
  counts: Type.Record(Type.String(), Type.Integer(), { description: 'Rows per content table of the backup.' }),
  adminUsername: Nullable(Type.String()),
  ignoredSettings: Type.Array(Type.Object({ key: Type.String(), reason: Type.String() })),
  droppedFiles: Type.Array(Type.String()),
  config: Type.Object({
    included: Type.Boolean(),
    applied: Type.Literal(false, { description: 'config.yaml is never restored.' }),
    text: Nullable(Type.String()),
    identical: Type.Boolean(),
    diff: Type.Array(Type.String()),
  }),
  preRestoreBackup: Nullable(Type.String()),
  warnings: Type.Array(Type.String(), {
    description: 'Restore only: set-aside paths that could not be deleted and must be deleted by hand (BAK-4 step 6.2).',
  }),
});

// ------------------------------------------------------------------ logs

const Details = Type.Record(Type.String(), Type.Unknown(), { description: 'JSON summary; never secrets or bulk content.' });
const LogLevelSchema = Type.Union([Type.Literal('info'), Type.Literal('warn'), Type.Literal('error'), Type.Literal('fatal')]);
const OutcomeSchema = Type.Union([
  Type.Literal('success'), Type.Literal('denied'), Type.Literal('rate_limited'), Type.Literal('failure'),
]);
const ActorTypeSchema = Type.Union([Type.Literal('admin'), Type.Literal('member'), Type.Literal('anonymous')]);
const FilterText = Type.String({ minLength: 1, maxLength: 200 });
const TimeFilter = Type.String({ minLength: 1, maxLength: 40, description: 'ISO 8601 UTC timestamp.' });
const ExportFormat = Type.Union([Type.Literal('jsonl'), Type.Literal('csv')], { default: 'jsonl' });
const paging = {
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'Opaque cursor from nextCursor.' })),
};

export const ServerLogEntrySchema = Type.Object({
  id: Uuid,
  at: Timestamp,
  level: LogLevelSchema,
  source: Type.String({ description: 'Subsystem: startup, shutdown, config, migrations, retention, backup, http or server.' }),
  message: Type.String(),
  requestId: Nullable(Type.String({ description: 'Request ID shared with the audit entry of the same request.' })),
  details: Details,
}, { additionalProperties: false });

export const AuditEntrySchema = Type.Object({
  id: Uuid,
  at: Timestamp,
  lastAt: Timestamp,
  count: Type.Integer({ description: 'Number of identical events; failed attempts within 60 seconds are coalesced.' }),
  actorType: ActorTypeSchema,
  actor: Nullable(Type.String({ description: 'Admin username, or the AGT username of an anonymous submitter.' })),
  ipHash: Nullable(Type.String({ description: 'Pseudonymous client address (HMAC); never the raw IP.' })),
  client: Type.Union([Type.Literal('web'), Type.Literal('api')]),
  action: Type.String({ description: 'The operationId of the route.' }),
  method: Type.String(),
  route: Type.String({ description: 'Route pattern, without the query string.' }),
  targetType: Nullable(Type.String()),
  targetId: Nullable(Type.String()),
  outcome: OutcomeSchema,
  statusCode: Type.Integer(),
  requestId: Nullable(Type.String()),
  details: Details,
}, { additionalProperties: false });

const serverLogFilters = {
  level: Type.Optional(LogLevelSchema),
  source: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  from: Type.Optional(TimeFilter),
  to: Type.Optional(TimeFilter),
  q: Type.Optional(FilterText),
};

const auditLogFilters = {
  actorType: Type.Optional(ActorTypeSchema),
  action: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  outcome: Type.Optional(OutcomeSchema),
  targetType: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  targetId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  from: Type.Optional(TimeFilter),
  to: Type.Optional(TimeFilter),
  q: Type.Optional(FilterText),
};

export const ServerLogQuerySchema = Type.Object({ ...serverLogFilters, ...paging }, { additionalProperties: false });
export const ServerLogExportQuerySchema = Type.Object({ ...serverLogFilters, format: Type.Optional(ExportFormat) }, { additionalProperties: false });
export const AuditLogQuerySchema = Type.Object({ ...auditLogFilters, ...paging }, { additionalProperties: false });
export const AuditLogExportQuerySchema = Type.Object({ ...auditLogFilters, format: Type.Optional(ExportFormat) }, { additionalProperties: false });

export const ServerLogPageSchema = Type.Object({ items: Type.Array(ServerLogEntrySchema), nextCursor: Nullable(Type.String()) });
export const AuditLogPageSchema = Type.Object({ items: Type.Array(AuditEntrySchema), nextCursor: Nullable(Type.String()) });
export const ServerLogSummarySchema = Type.Object({
  unseenWarnings: Type.Integer({ description: 'warn entries since the last "seen" marker.' }),
  unseenErrors: Type.Integer({ description: 'error and fatal entries since the last "seen" marker.' }),
});

// ------------------------------------------------------------------ members (#6, spec §9.4, §9.5)

const MemberRoleSchema = Type.Union(
  [Type.Literal('Reader'), Type.Literal('Reporter'), Type.Literal('Editor'), Type.Literal('Chief Editor')],
  { description: 'Reader < Reporter < Editor < Chief Editor (MEM-1).' },
) satisfies { anyOf: { const: (typeof MEMBER_ROLES)[number] }[] };
const SecurityLevelSchema = Type.Integer({
  minimum: 0, maximum: 5, description: 'AGT security level (MEM-2): the member reads content at this level or below.',
});
const AuthSourceSchema = Type.Union([Type.Literal('local'), Type.Literal('agt_iam')]);

export const MemberSessionSchema = Type.Object({
  id: Uuid,
  username: Type.String({ description: 'A local member\'s username; an AGT member\'s Traveller Name (MEM-6).' }),
  displayName: Type.String({ description: 'The byline: set by the Admin for a local member, the Traveller Name for an AGT member.' }),
  role: MemberRoleSchema,
  securityLevel: SecurityLevelSchema,
  authSource: AuthSourceSchema,
}, { description: 'The signed-in member.' });

export const AdminMemberSchema = Type.Object({
  ...MemberSessionSchema.properties,
  isActive: Type.Boolean(),
  agtTravellerId: Nullable(Type.String({ description: 'AGT members only: their AGT traveller ID (IAM-7).' })),
  iamPermission: Nullable(Type.String({ description: 'AGT members only: their AGT IAM tier at the last sign-in.' })),
  createdAt: Timestamp,
  updatedAt: Timestamp,
}, { description: 'A member as the Admin sees them (MEM-7).' });

const RememberMe = Type.Optional(Type.Boolean({
  default: false, description: 'Stay signed in on this device (MEM-11); treated as false while `session.rememberMe` is off.',
}));

export const MemberLoginSchema = Type.Object({
  username: Type.String({ maxLength: 256 }),
  password: Type.String({ maxLength: 1024 }),
  rememberMe: RememberMe,
}, { additionalProperties: false });

export const IamLoginSchema = Type.Object({
  travellerName: Type.String({ minLength: 1, maxLength: 42, description: 'Sent to AGT IAM unchanged, never trimmed (IAM-6).' }),
  password: Type.String({ minLength: 1, maxLength: 42 }),
  rememberMe: RememberMe,
}, { additionalProperties: false });

export const MemberLogoutSchema = Type.Object({
  allDevices: Type.Optional(Type.Boolean({ description: 'End every session of the member, the current one included (MEM-11).' })),
}, { additionalProperties: false });

export const MemberPasswordChangeSchema = Type.Object({
  currentPassword: Type.String({ maxLength: 1024 }),
  password: Type.String({ maxLength: 1024 }),
}, { additionalProperties: false });

export const MemberListQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  cursor: Type.Optional(Type.String({ maxLength: 512 })),
  q: Type.Optional(Type.String({ maxLength: 100, description: 'Searches usernames and display names.' })),
}, { additionalProperties: false });

export const MemberPageSchema = Type.Object({ items: Type.Array(AdminMemberSchema), nextCursor: Nullable(Type.String()) });

export const MemberCreateSchema = Type.Object({
  username: Type.String({ maxLength: 256 }),
  displayName: Type.String({ maxLength: 256, description: 'The byline: 1–42 characters, unique ignoring case.' }),
  role: MemberRoleSchema,
  securityLevel: Type.Optional(SecurityLevelSchema),
  password: Type.String({ maxLength: 1024 }),
}, { additionalProperties: false });

export const MemberReplaceSchema = Type.Object({
  displayName: Type.String({ maxLength: 256 }),
  role: MemberRoleSchema,
  securityLevel: SecurityLevelSchema,
  isActive: Type.Boolean(),
}, { additionalProperties: false });

export const MemberPasswordSchema = Type.Object({ password: Type.String({ maxLength: 1024 }) }, { additionalProperties: false });

export const MemberResultSchema = Type.Object({ member: AdminMemberSchema, notices: Type.Array(FieldErrorSchema) });

export const IamStatusSchema = Type.Object({
  enabled: Type.Boolean({ description: 'The effective `iam.enabled` setting.' }),
  available: Type.Boolean({ description: 'Enabled and configured: members can sign in with their AGT account.' }),
  missing: Type.Array(Type.Union([Type.Literal('baseUrl'), Type.Literal('appId'), Type.Literal('apiKey')])),
}, { description: 'AGT sign-in\'s status (IAM-1).' });

// ------------------------------------------------------------------ Discord (#11, plan §7, DSC-5)

const DiscordWebhookName = Type.Union([Type.Literal('announce'), Type.Literal('staff')], { description: '`announce`: level-0 articles; `staff`: messages to Editors.' });

const OutboxCountsSchema = Type.Object({
  pending: Type.Integer({ minimum: 0 }),
  sent: Type.Integer({ minimum: 0 }),
  failed: Type.Integer({ minimum: 0 }),
}, { description: 'The webhook\'s messages by status.' });

export const DiscordStatusSchema = Type.Object({
  webhooks: Type.Array(Type.Object({
    name: DiscordWebhookName,
    enabled: Type.Boolean({ description: 'The effective `discord.<name>.enabled` setting.' }),
    available: Type.Boolean({ description: 'Enabled, with its webhook URL and `site.publicUrl` set: messages are sent.' }),
    missing: Type.Array(Type.Union([Type.Literal('webhookUrl'), Type.Literal('publicUrl')])),
    counts: OutboxCountsSchema,
  })),
  failed: Type.Array(Type.Object({
    id: Type.String(),
    webhook: DiscordWebhookName,
    event: Type.Union([Type.Literal('published'), Type.Literal('submitted'), Type.Literal('revision'), Type.Literal('deletion_request')]),
    articleId: Type.String(),
    articleTitle: Type.String({ description: 'The article\'s title as it is now.' }),
    attempts: Type.Integer({ minimum: 0 }),
    error: Type.String({ description: 'The reason code: `timeout`, `network`, `rate_limited`, `http_<status>`, `restored` (by a restore) or `unavailable` (the webhook was turned off).' }),
    updatedAt: Type.String({ format: 'date-time' }),
  }), { description: 'The latest messages given up, newest first, without their text.' }),
}, { description: 'Discord\'s status (DSC-5). Never the webhook URLs.' });

export const DiscordTestBodySchema = Type.Object({ webhook: DiscordWebhookName }, { additionalProperties: false });

export const DiscordTestResultSchema = Type.Object({
  sent: Type.Boolean(),
  error: Type.Union([Type.String(), Type.Null()], { description: 'The reason code when Discord did not take the message.' }),
}, { description: 'What the test message did (DSC-5).' });

// ------------------------------------------------------------------ articles and categories (#7, plan §4–§6)

const IsoDate = Type.String({ description: 'A UTC calendar date, YYYY-MM-DD.' });

export const CategorySchema = Type.Object({
  id: Uuid,
  name: Type.String(),
  position: Type.Integer({ description: 'Its place in the order, from 1.' }),
  active: Type.Boolean({ description: 'False once retired: existing articles keep it, new ones cannot choose it.' }),
});

export const ManagedCategorySchema = Type.Object({
  ...CategorySchema.properties,
  version: Type.Integer({ minimum: 1, description: 'Sent back with every change; a stale one answers 409 conflict.' }),
  articles: Type.Integer({ description: 'Articles of any status in this category.' }),
});

export const CategoryListSchema = Type.Object({ items: Type.Array(CategorySchema) });
export const ManagedCategoryListSchema = Type.Object({ items: Type.Array(ManagedCategorySchema) });

/** The civilizations the article form offers: the Admin's selection, in name order (plan §5.3). */
export const CivilizationListSchema = Type.Object({
  items: Type.Array(Type.Object({ id: Uuid, name: Type.String() })),
});
/** Every civilization, selected or not, in name order (plan §5.3): the Admin's approval dialog and, later, Civilizations tab. */
const ListFetchStatusSchema = Type.Object({
  available: Type.Boolean({ description: 'False while `civilizations.sourceUrl` is empty: nothing is fetched (FET-1).' }),
  sourceUrl: Type.Union([Type.String(), Type.Null()], { description: 'The directory\'s address, `civilizations.sourceUrl`.' }),
  syncIntervalHours: Type.Integer({ minimum: 0, maximum: 168, description: 'Hours between automatic syncs; 0 = only when the Admin asks.' }),
  running: Type.Boolean({ description: 'A sync is running now.' }),
  lastAttemptAt: Nullable(Timestamp),
  lastSuccessAt: Nullable(Timestamp),
  added: Type.Integer({ minimum: 0, description: 'Entries the last successful sync added.' }),
  marked: Type.Integer({ minimum: 0, description: 'Entries the last successful sync marked as no longer listed.' }),
  lastError: Type.String({ description: 'The last attempt\'s reason code (FET-6), or empty after a success: `timeout`, `network`, `http_<status>`, `too_large`, `media_type`, `invalid_text`, `invalid_entries`.' }),
}, { description: 'The directory fetch\'s status (FET-6).' });

export const AdminCivilizationListSchema = Type.Object({
  items: Type.Array(Type.Object({
    id: Uuid,
    name: Type.String(),
    selected: Type.Boolean({ description: 'Offered by the article form.' }),
    source: Type.Union([Type.Literal('seed'), Type.Literal('sync'), Type.Literal('manual')], { description: '`seed`: the 44 affiliates a new installation starts with; `sync`: added by a sync; `manual`: added by hand.' }),
    listed: Type.Boolean({ description: 'Still in the directory at the last sync (never changes what is offered). Always true for an entry added by hand.' }),
    isNew: Type.Boolean({ description: 'Added by a sync and not yet selected, cleared or marked seen.' }),
    lastSeenAt: Nullable(Timestamp),
    inUse: Type.Boolean({ description: 'An article names it, whatever its status: an entry added by hand can be deleted only while this is false.' }),
  })),
  fetch: ListFetchStatusSchema,
});

export const CivilizationSyncResultSchema = Type.Object({
  ok: Type.Boolean(),
  error: Type.Union([Type.String(), Type.Null()], { description: 'The reason code when the sync failed (FET-6); nothing was changed.' }),
  entries: Type.Integer({ minimum: 0, description: 'Entries the directory has.' }),
  added: Type.Integer({ minimum: 0 }),
  marked: Type.Integer({ minimum: 0 }),
}, { description: 'What a sync did (FET-5).' });

export const CivilizationSelectionBodySchema = Type.Object({
  ids: Type.Array(Uuid, { minItems: 1, maxItems: 10_000, uniqueItems: true }),
  selected: Type.Boolean({ description: 'True offers them in the article form; false stops offering them.' }),
}, { additionalProperties: false });

export const CivilizationChangeResultSchema = Type.Object({
  changed: Type.Integer({ minimum: 0, description: 'How many civilizations were changed.' }),
});
export const CategoryResultSchema = Type.Object({ category: ManagedCategorySchema, notices: Type.Array(FieldErrorSchema) });

export const CivilizationCreateSchema = Type.Object({
  name: Type.String({ maxLength: 400, description: '1–100 characters, one line, unique ignoring case among every civilization, selected or not.' }),
}, { additionalProperties: false });

export const ManualCivilizationListSchema = Type.Object({
  items: Type.Array(Type.Object({
    id: Uuid,
    name: Type.String(),
    selected: Type.Boolean({ description: 'Offered by the article form; the Admin may have cleared it.' }),
    inUse: Type.Boolean({ description: 'An article names it, whatever its status: it can be deleted only while this is false.' }),
  })),
}, { description: 'The civilizations added by hand, in name order.' });

export const CivilizationResultSchema = Type.Object({
  civilization: Type.Object({ id: Uuid, name: Type.String() }),
  notices: Type.Array(FieldErrorSchema),
});

export const CategoryCreateSchema = Type.Object({
  name: Type.String({ maxLength: 256, description: '1–40 characters, one line, unique ignoring case.' }),
}, { additionalProperties: false });

export const CategoryReplaceSchema = Type.Object({
  name: Type.String({ maxLength: 256 }),
  active: Type.Boolean(),
  version: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });

export const CategoryOrderSchema = Type.Object({
  ids: Type.Array(Type.String({ maxLength: 64 }), { maxItems: 200, description: 'Every category ID, once, in the new order.' }),
}, { additionalProperties: false });

const NamedRef = Type.Object({ id: Uuid, name: Type.String() });

export const ArticleListItemSchema = Type.Object({
  id: Uuid,
  title: Type.String(),
  summary: Type.String({ description: 'The summary, or the start of the body without Markdown when there is none.' }),
  releaseDate: IsoDate,
  location: Type.String(),
  category: NamedRef,
  civilization: Nullable(NamedRef),
  author: Type.Object({
    id: Nullable(Uuid),
    name: Type.String({ description: 'The byline; kept as text once the member is deleted.' }),
  }),
  securityLevel: Type.Integer({ minimum: 0, maximum: 5 }),
  pinned: Type.Boolean(),
  lastEditedAt: Nullable(Timestamp),
}, { description: 'A published article the reader may read.' });

const ArticleCoverSchema = Type.Object({
  url: Type.String({ description: 'An upload\'s path on this app (`/uploads/<id>.<ext>`) or an `https:` image URL.' }),
  alt: Type.String({ description: 'The cover image\'s text alternative (A11Y-3).' }),
}, { description: 'The cover image (plan §5.1).' });

export const ArticleSchema = Type.Object({
  ...ArticleListItemSchema.properties,
  body: Type.String({ description: 'Markdown, rendered without raw HTML (SEC-12).' }),
  publishedAt: Timestamp,
  cover: Nullable(ArticleCoverSchema),
});

export const EmbedHeadlinesQuery = Type.Object({
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'How many headlines; defaults to 5.' })),
  category: Type.Optional(Type.String({ maxLength: 64, description: 'A category ID; an unknown one lists every category.' })),
}, { additionalProperties: false });

export const EmbedHeadlinesSchema = Type.Object({
  items: Type.Array(Type.Object({
    id: Uuid,
    title: Type.String(),
    summary: Type.String({ description: 'The summary, or the start of the body without Markdown when there is none.' }),
    releaseDate: IsoDate,
    category: NamedRef,
    cover: Nullable(ArticleCoverSchema),
  }, { description: 'A level-0 article\'s public fields (API-3).' })),
  category: Type.Union([NamedRef, Type.Null()], { description: 'The category the list is narrowed to; null for every category, also for an unknown ID.' }),
});

export const FrontPageSchema = Type.Object({
  pinned: Nullable(ArticleListItemSchema),
  articles: Type.Array(ArticleListItemSchema),
  since: IsoDate,
  olderCursor: Nullable(Type.String({
    description: 'Where Older articles starts (GET /api/articles/older?cursor=); null when there is nothing older.',
  })),
});

export const OlderArticlesQuery = Type.Object({
  cursor: Type.String({ maxLength: 512, description: 'The front page\'s `olderCursor`, then each page\'s `nextCursor`.' }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Defaults to `news.pageSize`.' })),
}, { additionalProperties: false });

export const ArticlePageSchema = Type.Object({ items: Type.Array(ArticleListItemSchema), nextCursor: Nullable(Type.String()) });

// ------------------------------------------------------------------ discovery (#10, plan §6)

const searchText = (description: string, maxLength = 64) => Type.Optional(Type.String({ maxLength, description }));

/** #55: a list's sort column and direction (plan §15.3); `order` defaults to newest first for dates, A to Z otherwise. */
const listSort = {
  sort: Type.Optional(Type.Union([Type.Literal('date'), Type.Literal('title'), Type.Literal('category'), Type.Literal('author')], {
    description: 'The column to sort by: the release date, the title, the category or the author\'s name (ignoring case).',
  })),
  order: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')], {
    description: 'The direction; defaults to `desc` for `date` and `asc` for the others. Only with `sort`.',
  })),
};

/**
 * A sorted list's cursor carries the sort key: a title of 150 characters in any script (4 UTF-8 bytes each at most,
 * escaped quotes and backslashes 2) in base64url JSON stays well within this.
 */
const SORTED_CURSOR_LENGTH = 2048;

export const ArticleSearchQuery = Type.Object({
  q: searchText('Words over the title, summary, body and location; each is matched as the start of a word, and all must match. At most 200 characters.', 400),
  from: searchText('The first release date, YYYY-MM-DD.'),
  to: searchText('The last release date, YYYY-MM-DD, not before `from`.'),
  category: searchText('A category ID.'),
  civilization: searchText('A civilization ID.'),
  ...listSort,
  cursor: Type.Optional(Type.String({ maxLength: SORTED_CURSOR_LENGTH, description: 'The previous page\'s `nextCursor`, with the same `sort` and `order`.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Defaults to `news.pageSize`.' })),
}, { additionalProperties: false });

export const ArticleSearchSchema = Type.Object({
  items: Type.Array(ArticleListItemSchema),
  nextCursor: Nullable(Type.String()),
  total: Type.Integer({ minimum: 0, description: 'How many articles the reader may read match the filters, on every page.' }),
});

export const AuthorPageQuery = Type.Object({
  cursor: Type.Optional(Type.String({ maxLength: 512, description: 'The previous page\'s `nextCursor`.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Defaults to `news.pageSize`.' })),
}, { additionalProperties: false });

export const AuthorPageSchema = Type.Object({
  author: Type.Object({
    id: Uuid,
    name: Type.String({ description: 'The member\'s current name; their bylines keep the name they wrote under.' }),
    articleCount: Type.Integer({ minimum: 1, description: 'How many of their articles the reader may read.' }),
  }),
  items: Type.Array(ArticleListItemSchema),
  nextCursor: Nullable(Type.String()),
});

const ChoiceSchema = Type.Object({ id: Uuid, name: Type.String() });

export const SearchChoicesSchema = Type.Object({
  categories: Type.Array(ChoiceSchema, { description: 'Every category with an article the reader may read, in the categories\' order.' }),
  civilizations: Type.Array(ChoiceSchema, { description: 'Every civilization with an article the reader may read, by name; never cut short.' }),
});

const StatRowSchema = Type.Object({
  id: Nullable(Uuid),
  name: Type.String(),
  count: Type.Integer({ minimum: 1 }),
});

const TopRowsSchema = (description: string) => Type.Object({
  rows: Type.Array(StatRowSchema, { description }),
  distinct: Type.Integer({ minimum: 0, description: 'How many there are in all; only the first ones are listed.' }),
});

export const ArticleStatsSchema = Type.Object({
  total: Type.Integer({ minimum: 0 }),
  withoutCivilization: Type.Integer({ minimum: 0, description: 'Articles about no particular civilization.' }),
  months: Type.Array(Type.Object({ month: Type.String({ description: 'YYYY-MM of the release date.' }), count: Type.Integer({ minimum: 1 }) }),
    { description: 'Every month with articles, newest first.' }),
  categories: Type.Array(StatRowSchema, { description: 'Every category with articles, in the categories\' order.' }),
  civilizations: TopRowsSchema('The civilizations with the most articles, most first.'),
  authors: TopRowsSchema('The authors with the most articles, most first; a deleted member\'s ID is null.'),
}, { description: 'Counted only from the articles the reader may read.' });

// ------------------------------------------------------------------ writing and review (#8, plan §3, §4)

const Level = Type.Integer({ minimum: 0, maximum: 5 });
const Version = Type.Integer({ minimum: 1, description: 'The article\'s version; a stale one answers 409 conflict.' });
const Note = Type.String({ maxLength: 8192, description: 'Up to 2,000 characters, shown to the author.' });

const ArticleEventSchema = Type.Object({
  id: Uuid,
  actorType: Type.Union([Type.Literal('member'), Type.Literal('admin'), Type.Literal('system')]),
  actorName: Type.String(),
  action: Type.String({ description: 'e.g. `created`, `submitted`, `approved`, `published`, `edited`, `unpinned`, `deleted`.' }),
  note: Type.String(),
  details: Type.Record(Type.String(), Type.Unknown(), { description: 'e.g. `{ changed: [...] }` or `{ level: { from, to } }`.' }),
  createdAt: Timestamp,
});

const RevisionContentSchema = Type.Object({ title: Type.String(), summary: Type.String(), body: Type.String(), location: Type.String() });

const ArticleRevisionSchema = Type.Object({
  id: Uuid,
  status: Type.Union([Type.Literal('submitted'), Type.Literal('changes_requested')]),
  version: Type.Integer({ minimum: 1, description: 'The revision\'s own version (`revisionVersion`).' }),
  authorName: Type.String(),
  content: RevisionContentSchema,
  createdAt: Timestamp,
  updatedAt: Timestamp,
}, { description: 'A Reporter\'s proposed edit of their published article, open until an Editor decides it.' });

const DeletionRequestSchema = Type.Object({
  id: Uuid,
  status: Type.Union([Type.Literal('open'), Type.Literal('accepted'), Type.Literal('declined')]),
  reason: Type.String(),
  requestedByName: Type.String(),
  decidedByName: Nullable(Type.String()),
  decidedAt: Nullable(Timestamp),
  createdAt: Timestamp,
});

export const ManagedArticleSchema = Type.Object({
  id: Uuid,
  status: Type.Union([
    Type.Literal('draft'), Type.Literal('submitted'), Type.Literal('changes_requested'), Type.Literal('rejected'),
    Type.Literal('scheduled'), Type.Literal('published'), Type.Literal('unpublished'),
  ]),
  title: Type.String(),
  summary: Type.String({ description: 'As written; empty when the writer left it out.' }),
  body: Type.String(),
  releaseDate: IsoDate,
  location: Type.String(),
  category: NamedRef,
  civilization: Nullable(NamedRef),
  author: Type.Object({ id: Nullable(Uuid), name: Type.String() }),
  coverUploadId: Nullable(Uuid),
  coverUrl: Type.String({ description: 'An `https:` cover image URL, or empty.' }),
  coverAlt: Type.String(),
  cover: Nullable(Type.Object({ ...ArticleCoverSchema.properties }, {
    description: 'The cover to show; null without one, or once its upload was deleted (UPL-4).',
  })),
  suggestedLevel: Level,
  securityLevel: Nullable(Level),
  pinned: Type.Boolean(),
  announce: Type.Boolean({ description: 'Announce on Discord (level 0 only).' }),
  submittedAt: Nullable(Timestamp),
  publishedAt: Nullable(Timestamp),
  lastEditedAt: Nullable(Timestamp),
  deletedAt: Nullable(Timestamp),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  version: Type.Integer({ minimum: 1 }),
  events: Type.Array(ArticleEventSchema),
  revision: Nullable(ArticleRevisionSchema),
  deletionRequest: Nullable(DeletionRequestSchema),
  actions: Type.Array(Type.String(), { description: 'What the caller may do with the article now (src/lib/articleRules.ts).' }),
}, { description: 'An article as its author, Editors, Chief Editors and the Admin see it, in any status.' });

export const ManagedArticleResultSchema = Type.Object({ article: ManagedArticleSchema, notices: Type.Array(FieldErrorSchema) });
export const ManagedArticlePageSchema = Type.Object({
  items: Type.Array(ManagedArticleSchema),
  nextCursor: Nullable(Type.String()),
  statuses: Type.Optional(Type.Record(Type.String(), Type.Integer(), {
    description: 'Only with `scope=all` (#42): the articles of the list per status, whatever `status` filters.',
  })),
  total: Type.Optional(Type.Integer({ description: 'Only with `scope=list` (#55): how many articles match in all.' })),
});

export const ArticleCountsSchema = Type.Object({
  changesRequested: Type.Integer({ description: 'The caller\'s articles and proposed edits sent back to them.' }),
  review: Nullable(Type.Integer({ description: 'Waiting for review at or below the caller\'s level (Editors); null for others.' })),
  deletionRequests: Nullable(Type.Integer({ description: 'Open deletion requests at or below the caller\'s level (Chief Editors); null for others.' })),
});

/** The duplicate check of the Markdown import (#33): a file's title and release date. */
export const SimilarArticlesQuery = Type.Object({
  title: Type.String({ maxLength: 150, description: 'The title, compared ignoring case and surrounding spaces.' }),
  releaseDate: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'The release date, YYYY-MM-DD.' }),
}, { additionalProperties: false });

export const SimilarArticlesSchema = Type.Object({
  items: Type.Array(Type.Object({ id: Type.String(), title: Type.String() }), {
    description: 'The articles the caller can see with this title and release date: their own (drafts included) and every article they can read.',
  }),
});

export const AdminArticlePageSchema = Type.Object({
  items: Type.Array(ManagedArticleSchema),
  nextCursor: Nullable(Type.String()),
  counts: Type.Object({
    review: Type.Integer(),
    deletionRequests: Type.Integer(),
    statuses: Type.Record(Type.String(), Type.Integer(), { description: 'Articles per status (drafts left out), and `deleted`.' }),
  }),
});

const listPaging = {
  cursor: Type.Optional(Type.String({ maxLength: SORTED_CURSOR_LENGTH })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Defaults to 25.' })),
};

/** #55: the article list's Export of the selected articles. */
export const ExportQuery = Type.Object({
  ids: Type.Optional(Type.String({
    minLength: 36, maxLength: 37 * 400,
    description: 'Article IDs separated by commas, at most `news.pageSize` × 4: only these are exported, of those the caller may export; others are left out like unknown ones.',
  })),
}, { additionalProperties: false });

export const ManagedArticleListQuery = Type.Object({
  scope: Type.Optional(Type.Union([
    Type.Literal('mine'), Type.Literal('queue'), Type.Literal('deletions'), Type.Literal('deleted'), Type.Literal('all'), Type.Literal('list'),
  ], {
    description: '`mine` (default): the caller\'s own; `queue`: waiting for review, oldest first (Editors); `deletions`: open '
      + 'deletion requests (Chief Editors); `deleted`: the Deleted list (Chief Editors); `all`: every article but deleted ones '
      + 'and other members\' drafts, last changed first (Editors, #42); `list` (#55): the article list, every article the '
      + 'caller may see and every published one they can read, pinned first, newest first or by the sort asked for, with '
      + '`total`, `statuses`, `author` and the search filters.',
  })),
  statuses: Type.Optional(Type.String({
    maxLength: 256,
    description: 'Only with `scope=list`: statuses separated by commas, any of which an article must have: `draft`, `submitted`, '
      + '`changes_requested`, `rejected`, `scheduled`, `published`, `unpublished`, `proposed` (a proposed edit waits for review; '
      + 'Editors), `deletion_requested` and `deleted` (Chief Editors). Without it, every status but deleted.',
  })),
  author: Type.Optional(Type.Literal('me', { description: 'Only with `scope=list`: only the caller\'s own articles.' })),
  q: searchText('Only with `scope=list`: words, as `GET /api/articles/search` takes them.', 400),
  from: searchText('Only with `scope=list`: the first release date, YYYY-MM-DD.'),
  to: searchText('Only with `scope=list`: the last release date, YYYY-MM-DD, not before `from`.'),
  category: searchText('Only with `scope=list`: a category ID.'),
  civilization: searchText('Only with `scope=list`: a civilization ID.'),
  status: Type.Optional(Type.Union([
    Type.Literal('draft'), Type.Literal('submitted'), Type.Literal('changes_requested'), Type.Literal('rejected'),
    Type.Literal('scheduled'), Type.Literal('published'), Type.Literal('unpublished'),
  ], {
    description: 'Only with `scope=all`: the articles in this status.',
  })),
  ...listSort,
  ...listPaging,
}, { additionalProperties: false });

export const AdminArticleListQuery = Type.Object({
  filter: Type.Optional(Type.Union([
    Type.Literal('submitted'), Type.Literal('changes_requested'), Type.Literal('rejected'), Type.Literal('scheduled'),
    Type.Literal('published'), Type.Literal('unpublished'), Type.Literal('queue'), Type.Literal('deletions'), Type.Literal('deleted'),
  ], { description: 'A status (never drafts), or `queue`, `deletions` or `deleted`; every article but drafts without it.' })),
  ...listPaging,
}, { additionalProperties: false });

const articleFields = {
  title: Type.Optional(Type.String({ maxLength: 1024 })),
  summary: Type.Optional(Type.String({ maxLength: 4096 })),
  body: Type.Optional(Type.String({ maxLength: 400_000 })),
  releaseDate: Type.Optional(Type.String({ maxLength: 64 })),
  location: Type.Optional(Type.String({ maxLength: 2048 })),
  categoryId: Type.Optional(Type.String({ maxLength: 64 })),
  civilizationId: Type.Optional(Nullable(Type.String({ maxLength: 64 }))),
  suggestedLevel: Type.Optional(Type.Integer({ description: 'At most the writer\'s own level.' })),
  coverUploadId: Type.Optional(Nullable(Type.String({ maxLength: 64, description: 'An upload of the writer\'s own (SEC-9); not with `coverUrl`.' }))),
  coverUrl: Type.Optional(Type.String({ maxLength: 8192, description: 'An `https:` image URL; not with `coverUploadId`.' })),
  coverAlt: Type.Optional(Type.String({ maxLength: 2048, description: 'Required with a cover image once submitted (A11Y-3).' })),
};

export const ArticleCreateSchema = Type.Object(articleFields, { additionalProperties: false });

export const ArticleReplaceSchema = Type.Object({
  ...articleFields,
  securityLevel: Type.Optional(Type.Integer({ minimum: 0, maximum: 5, description: 'Approved articles only (Editors): at most the caller\'s own level.' })),
  announce: Type.Optional(Type.Boolean({ description: 'Approved articles only (Editors): Announce on Discord, level 0 only.' })),
  version: Version,
}, { additionalProperties: false });

export const ArticleVersionSchema = Type.Object({ version: Version }, { additionalProperties: false });
export const ArticleVersionQuery = Type.Object({ version: Type.Integer({ minimum: 1 }) }, { additionalProperties: false });
export const ArticleNoteSchema = Type.Object({ version: Version, note: Type.Optional(Note) }, { additionalProperties: false });
export const DeletionRequestBodySchema = Type.Object({ version: Version, reason: Type.Optional(Note) }, { additionalProperties: false });

export const ArticleApproveSchema = Type.Object({
  version: Version,
  securityLevel: Type.Integer({ minimum: 0, maximum: 5, description: 'The final level: at most the approver\'s own (any for the Admin).' }),
  releaseDate: Type.String({ maxLength: 64, description: 'Today or earlier publishes at once; a later date schedules it.' }),
  categoryId: Type.String({ maxLength: 64 }),
  civilizationId: Nullable(Type.String({ maxLength: 64 })),
  announce: Type.Boolean({ description: 'Announce on Discord when it goes live; level 0 only.' }),
}, { additionalProperties: false });

export const RevisionProposeSchema = Type.Object({
  version: Version,
  revisionVersion: Type.Optional(Type.Integer({ minimum: 1, description: 'Required while a proposed edit is open.' })),
  title: Type.Optional(Type.String({ maxLength: 1024 })),
  summary: Type.Optional(Type.String({ maxLength: 4096 })),
  body: Type.Optional(Type.String({ maxLength: 400_000 })),
  location: Type.Optional(Type.String({ maxLength: 2048 })),
}, { additionalProperties: false });

export const RevisionActionSchema = Type.Object({
  revisionVersion: Type.Integer({ minimum: 1 }),
  note: Type.Optional(Note),
}, { additionalProperties: false });
