import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AdminMember, MemberRole, Page, SecurityLevel } from '../lib/api';
import { MEMBER_ROLES, SECURITY_LEVELS } from '../lib/api';
import { ApiError, apiRequest } from '../lib/client';
import type { FieldError } from '../lib/errors';
import { displayNameError, errorsOf, memberUsernameError, newPasswordError } from '../lib/validation';
import { formatTranslation } from '../translations';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { errorMessage, fieldMessage, useAdmin } from './context';
import type { AdminTranslations } from './i18n';

const PAGE_SIZE = 50;
const ROLE_LABELS: Record<MemberRole, keyof AdminTranslations> = {
  Reader: 'roleReader', Reporter: 'roleReporter', Editor: 'roleEditor', 'Chief Editor': 'roleChiefEditor',
};
/** MEM-2's level names, translated in every locale. */
const LEVEL_LABELS: Record<SecurityLevel, keyof AdminTranslations> = {
  0: 'securityLevel0', 1: 'securityLevel1', 2: 'securityLevel2', 3: 'securityLevel3', 4: 'securityLevel4', 5: 'securityLevel5',
};

type Notice = { error: boolean; text: string };

/**
 * The Members tab (MEM-7, IAM-10): local members are created here; AGT members are only activated, deactivated,
 * signed out or deleted. Sign out ends a member's sessions without deactivating them (MEM-11).
 */
export function MembersPanel() {
  const admin = useAdmin();
  const { t } = admin;
  const [members, setMembers] = useState<AdminMember[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // The query of the last search, which nextCursor belongs to: Load more uses it, not the text being typed.
  const [searched, setSearched] = useState('');
  const [notice, setNotice] = useState<Notice>({ error: false, text: '' });
  const [deleting, setDeleting] = useState<AdminMember | null>(null);
  const [signingOut, setSigningOut] = useState<AdminMember | null>(null);
  const labels: Record<string, string> = {
    username: t.memberUsername, displayName: t.memberDisplayName, password: t.memberPassword, role: t.memberRole, securityLevel: t.memberSecurityLevel,
  };
  const fieldText = (error: FieldError) => fieldMessage(error, labels[error.field] ?? error.field, admin);

  const load = useCallback(async (q: string, cursor: string | null) => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (q.trim()) params.set('q', q.trim());
    if (cursor) params.set('cursor', cursor);
    try {
      const page = await apiRequest<Page<AdminMember>>(`/api/admin/members?${params.toString()}`);
      setMembers((current) => (cursor ? [...current, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error, admin) });
    }
  }, []);

  useEffect(() => {
    void load('', null);
  }, [load]);

  const replaced = (member: AdminMember) => setMembers((current) => current.map((item) => (item.id === member.id ? member : item)));

  const remove = async (member: AdminMember) => {
    setDeleting(null);
    try {
      await apiRequest(`/api/admin/members/${member.id}`, { method: 'DELETE' });
      setMembers((current) => current.filter((item) => item.id !== member.id));
      setNotice({ error: false, text: t.memberDeleted });
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error, admin) });
    }
  };

  const signOut = async (member: AdminMember) => {
    setSigningOut(null);
    try {
      await apiRequest(`/api/admin/members/${member.id}/logout`, { method: 'POST' });
      setNotice({ error: false, text: formatTranslation(t.memberSignedOut, { name: member.displayName }) });
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error, admin) });
    }
  };

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="members-title">
        <h2 id="members-title">{t.tabMembers}</h2>
        <p>{t.membersIntro}</p>
        <form className="admin-toolbar" role="search" onSubmit={(event) => { event.preventDefault(); setSearched(query); void load(query, null); }}>
          <label className="field">
            <span>{t.membersSearch}</span>
            <input type="search" value={query} maxLength={100} onChange={(change) => setQuery(change.target.value)} />
          </label>
          <button className="button button-secondary" type="submit">{t.logSearch}</button>
        </form>
        <div role="status">{!notice.error && notice.text && <p className="success-note">{notice.text}</p>}</div>
        {notice.error && <p className="error-note" role="alert">{notice.text}</p>}
        {members.length === 0 ? <p className="empty-note">{t.membersEmpty}</p> : (
          <ul className="member-list">
            {members.map((member) => (
              <MemberRow key={member.id} member={member} fieldText={fieldText}
                onSaved={(updated, text) => { replaced(updated); setNotice({ error: false, text }); }}
                onDelete={() => setDeleting(member)} onSignOut={() => setSigningOut(member)} />
            ))}
          </ul>
        )}
        {nextCursor && (
          <div className="admin-toolbar">
            <button className="button button-secondary" type="button" onClick={() => void load(searched, nextCursor)}>{t.membersLoadMore}</button>
          </div>
        )}
      </section>

      <CreateMember fieldText={fieldText} onCreated={(member) => {
        setMembers((current) => [member, ...current]);
        setNotice({ error: false, text: formatTranslation(t.memberCreated, { name: member.username }) });
      }} />

      {deleting && (
        <ConfirmDialog
          title={t.confirmDeleteTitle}
          text={formatTranslation(t.confirmDeleteMember, { name: deleting.displayName })}
          confirmLabel={t.deleteMember}
          cancelLabel={t.cancel}
          onConfirm={() => void remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}

      {signingOut && (
        <ConfirmDialog
          title={t.confirmSignOutMemberTitle}
          text={formatTranslation(t.confirmSignOutMember, { name: signingOut.displayName })}
          confirmLabel={t.signOutMember}
          cancelLabel={t.cancel}
          tone="primary"
          onConfirm={() => void signOut(signingOut)}
          onCancel={() => setSigningOut(null)}
        />
      )}
    </div>
  );
}

function RoleSelect({ value, onChange, disabled }: { value: MemberRole; onChange: (role: MemberRole) => void; disabled?: boolean }) {
  const { t } = useAdmin();
  return (
    <label className="field">
      <span>{t.memberRole}</span>
      <select value={value} disabled={disabled} onChange={(change) => onChange(change.target.value as MemberRole)}>
        {MEMBER_ROLES.map((role) => <option key={role} value={role}>{t[ROLE_LABELS[role]]}</option>)}
      </select>
    </label>
  );
}

function LevelSelect({ value, onChange, disabled }: { value: SecurityLevel; onChange: (level: SecurityLevel) => void; disabled?: boolean }) {
  const { t } = useAdmin();
  return (
    <label className="field">
      <span>{t.memberSecurityLevel}</span>
      <select value={value} disabled={disabled} onChange={(change) => onChange(Number(change.target.value) as SecurityLevel)}>
        {SECURITY_LEVELS.map((level) => <option key={level} value={level}>{`${level} · ${t[LEVEL_LABELS[level]]}`}</option>)}
      </select>
      <small className="field-help">{t.memberSecurityLevelHelp}</small>
    </label>
  );
}

/** One member: details, and the forms the Admin may use on them. */
function MemberRow({ member, fieldText, onSaved, onDelete, onSignOut }: {
  member: AdminMember;
  fieldText: (error: FieldError) => string;
  onSaved: (member: AdminMember, text: string) => void;
  onDelete: () => void;
  onSignOut: () => void;
}) {
  const admin = useAdmin();
  const { t } = admin;
  const iam = member.authSource === 'agt_iam';
  const [displayName, setDisplayName] = useState(member.displayName);
  const [role, setRole] = useState<MemberRole>(member.role);
  const [securityLevel, setSecurityLevel] = useState<SecurityLevel>(member.securityLevel);
  const [isActive, setIsActive] = useState(member.isActive);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.fields?.length) setErrors(Object.fromEntries(error.fields.map((field) => [field.field, fieldText(field)])));
    else setFormError(errorMessage(error, admin));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setErrors({});
    setFormError('');
    const problems = iam ? [] : errorsOf(displayNameError(displayName));
    if (problems.length > 0) { setErrors(Object.fromEntries(problems.map((problem) => [problem.field, fieldText(problem)]))); return; }
    try {
      const result = await apiRequest<{ member: AdminMember }>(`/api/admin/members/${member.id}`, { method: 'PUT', json: { displayName, role, securityLevel, isActive } });
      onSaved(result.member, t.memberSaved);
    } catch (error) {
      fail(error);
    }
  };

  const setNewPassword = async (event: FormEvent) => {
    event.preventDefault();
    setErrors({});
    setFormError('');
    const problem = newPasswordError(password);
    if (problem) { setErrors({ password: fieldText(problem) }); return; }
    try {
      const updated = await apiRequest<AdminMember>(`/api/admin/members/${member.id}/password`, { method: 'POST', json: { password } });
      setPassword('');
      onSaved(updated, t.memberPasswordSet);
    } catch (error) {
      fail(error);
    }
  };

  return (
    <li className="member-row">
      <div className="member-summary">
        <strong>{member.displayName}</strong>
        <span className="member-meta">
          {member.username} · {t[ROLE_LABELS[member.role]]} · {formatTranslation(t.memberLevelShort, { level: member.securityLevel })} · {iam ? t.memberAgt : t.memberLocal}
          {' · '}
          <span className={member.isActive ? 'status-pill published' : 'status-pill rejected'}>{member.isActive ? t.memberActive : t.memberInactive}</span>
        </span>
        {iam && (
          <span className="field-help">{formatTranslation(t.memberAgtDetails, { id: member.agtTravellerId ?? '', tier: member.iamPermission ?? '' })}</span>
        )}
      </div>
      <details>
        <summary>{formatTranslation(t.editMember, { name: member.displayName })}</summary>
        {iam && <p className="field-help">{t.memberManagedByIam}</p>}
        {formError && <p className="error-note" role="alert">{formError}</p>}
        <form className="member-form" onSubmit={(event) => void save(event)}>
          {!iam && (
            <label className="field">
              <span>{t.memberDisplayName}</span>
              <input value={displayName} maxLength={42} aria-invalid={errors.displayName ? true : undefined}
                onChange={(change) => setDisplayName(change.target.value)} />
              {errors.displayName && <small className="field-error">{errors.displayName}</small>}
            </label>
          )}
          <RoleSelect value={role} onChange={setRole} disabled={iam} />
          <LevelSelect value={securityLevel} onChange={setSecurityLevel} disabled={iam} />
          <label className="admin-checkbox">
            <input type="checkbox" checked={isActive} onChange={(change) => setIsActive(change.target.checked)} />
            {t.memberActiveLabel}
          </label>
          <div className="admin-toolbar">
            <button className="button button-primary" type="submit">{t.saveMember}</button>
          </div>
        </form>
        {!iam && (
          <form className="member-form" onSubmit={(event) => void setNewPassword(event)}>
            <label className="field">
              <span>{t.memberPassword}</span>
              <input type="password" value={password} autoComplete="new-password" aria-invalid={errors.password ? true : undefined}
                onChange={(change) => setPassword(change.target.value)} />
              <small className="field-help">{t.memberPasswordHelp}</small>
              {errors.password && <small className="field-error">{errors.password}</small>}
            </label>
            <div className="admin-toolbar">
              <button className="button button-secondary" type="submit">{t.setPassword}</button>
            </div>
          </form>
        )}
        <div className="admin-toolbar">
          <button className="button button-secondary" type="button" onClick={onSignOut}>{t.signOutMember}</button>
          <button className="button danger" type="button" onClick={onDelete}>{t.deleteMember}</button>
        </div>
      </details>
    </li>
  );
}

/** Creates a local member (MEM-7): the username, display name, role, security level and first password. */
function CreateMember({ fieldText, onCreated }: { fieldText: (error: FieldError) => string; onCreated: (member: AdminMember) => void }) {
  const admin = useAdmin();
  const { t } = admin;
  const empty = { username: '', displayName: '', role: 'Reader' as MemberRole, securityLevel: 0 as SecurityLevel, password: '' };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError('');
    // FE-6: the server's rules first.
    const problems = errorsOf(memberUsernameError(form.username), displayNameError(form.displayName), newPasswordError(form.password));
    setErrors(Object.fromEntries(problems.map((problem) => [problem.field, fieldText(problem)])));
    if (problems.length > 0) return;
    try {
      const result = await apiRequest<{ member: AdminMember }>('/api/admin/members', { method: 'POST', json: form });
      setForm(empty);
      onCreated(result.member);
    } catch (error) {
      if (error instanceof ApiError && error.fields?.length) setErrors(Object.fromEntries(error.fields.map((field) => [field.field, fieldText(field)])));
      else setFormError(errorMessage(error, admin));
    }
  };

  const input = (name: 'username' | 'displayName' | 'password', label: string, extra: { type?: string; help?: string; autoComplete?: string } = {}) => (
    <label className="field">
      <span>{label}</span>
      <input name={name} type={extra.type ?? 'text'} value={form[name]} autoComplete={extra.autoComplete ?? 'off'}
        aria-invalid={errors[name] ? true : undefined} onChange={(change) => setForm({ ...form, [name]: change.target.value })} />
      {extra.help && <small className="field-help">{extra.help}</small>}
      {errors[name] && <small className="field-error">{errors[name]}</small>}
    </label>
  );

  return (
    <section className="admin-panel" aria-labelledby="create-member-title">
      <h2 id="create-member-title">{t.createMember}</h2>
      {formError && <p className="error-note" role="alert">{formError}</p>}
      <form className="member-form" noValidate onSubmit={(event) => void submit(event)}>
        {input('username', t.memberUsername)}
        {input('displayName', t.memberDisplayName, { help: t.memberDisplayNameHelp })}
        <RoleSelect value={form.role} onChange={(role) => setForm({ ...form, role })} />
        <LevelSelect value={form.securityLevel} onChange={(securityLevel) => setForm({ ...form, securityLevel })} />
        {input('password', t.memberPassword, { type: 'password', help: t.memberPasswordHelp, autoComplete: 'new-password' })}
        <div className="admin-toolbar">
          <button className="button button-primary" type="submit">{t.createMember}</button>
        </div>
      </form>
    </section>
  );
}
