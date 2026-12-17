import { useCallback, useEffect, useState } from 'react';
import { discordOverview, discordReason, sendDiscordTest } from '../lib/discordApi';
import type { DiscordEvent, DiscordOverview, DiscordWebhookName } from '../lib/discordApi';
import { formatTranslation } from '../translations';
import { errorMessage, useAdmin } from './context';
import type { AdminTranslations } from './i18n';
import { LogTime, TimesShownIn } from './LogShared';

/** Where the operator sets what a webhook is missing: its environment variable, or `site.publicUrl` in config.yaml. */
const MISSING_NAMES: Record<DiscordWebhookName, Record<'webhookUrl' | 'publicUrl', string>> = {
  announce: { webhookUrl: 'AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL', publicUrl: 'site.publicUrl' },
  staff: { webhookUrl: 'AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL', publicUrl: 'site.publicUrl' },
};

const webhookLabel = (t: AdminTranslations, webhook: DiscordWebhookName) => (webhook === 'announce' ? t.discordAnnounce : t.discordStaff);

const EVENT_LABELS: Record<DiscordEvent, keyof AdminTranslations> = {
  published: 'discordEventPublished',
  submitted: 'discordEventSubmitted',
  revision: 'discordEventRevision',
  deletion_request: 'discordEventDeletionRequest',
};

function reasonText(t: AdminTranslations, code: string): string {
  const reason = discordReason(code);
  switch (reason.key) {
    case 'timeout': return t.discordReasonTimeout;
    case 'network': return t.discordReasonNetwork;
    case 'rate_limited': return t.discordReasonRateLimited;
    case 'http': return formatTranslation(t.discordReasonHttp, { status: reason.status ?? '' });
    case 'restored': return t.discordReasonRestored;
    case 'unavailable': return t.discordReasonUnavailable;
    default: return formatTranslation(t.discordReasonOther, { code });
  }
}

/**
 * The Discord tab (#11, plan §7, spec DSC-5): each webhook's state, what it is missing and its message counts, a test
 * message, and the latest messages given up with their reasons. The switches stay in the Settings tab; the webhook
 * URLs are never shown.
 */
export function DiscordPanel() {
  const admin = useAdmin();
  const { t } = admin;
  const [overview, setOverview] = useState<DiscordOverview | null>(null);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState<DiscordWebhookName | null>(null);
  const [result, setResult] = useState<{ webhook: DiscordWebhookName; error: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await discordOverview());
      setError('');
    } catch (caught) {
      setError(errorMessage(caught, admin));
    }
  }, [admin]);

  useEffect(() => { void load(); }, [load]);

  async function test(webhook: DiscordWebhookName) {
    setTesting(webhook);
    setResult(null);
    try {
      const answer = await sendDiscordTest(webhook);
      setResult(answer.sent
        ? { webhook, error: false, text: formatTranslation(t.discordTestSent, { webhook: webhookLabel(t, webhook) }) }
        : { webhook, error: true, text: formatTranslation(t.discordTestFailed, { reason: reasonText(t, answer.error ?? '') }) });
    } catch (caught) {
      setResult({ webhook, error: true, text: errorMessage(caught, admin) });
    } finally {
      setTesting(null);
      void load();
    }
  }

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="discord-title">
        <h2 id="discord-title">{t.tabDiscord}</h2>
        <p>{t.discordIntro}</p>
        {error && <p className="error-note" role="alert">{error}</p>}
        {!overview && !error && <p className="loading-note" role="status">{t.loading}</p>}
        <div className="form-actions">
          <button className="button button-secondary" type="button" onClick={() => void load()}>{t.discordRefresh}</button>
        </div>
      </section>
      {overview?.webhooks.map((webhook) => {
        const missing = webhook.missing.map((item) => MISSING_NAMES[webhook.name][item]).join(', ');
        const state = webhook.available ? t.discordAvailable
          : webhook.enabled ? formatTranslation(t.discordMissing, { missing })
            : missing ? formatTranslation(t.discordOffMissing, { missing }) : t.discordOff;
        const titleId = `discord-${webhook.name}-title`;
        return (
          <section key={webhook.name} className="admin-panel" aria-labelledby={titleId}>
            <h3 id={titleId}>{webhookLabel(t, webhook.name)}</h3>
            <p>{webhook.name === 'announce' ? t.discordAnnounceIntro : t.discordStaffIntro}</p>
            <p className={webhook.enabled && !webhook.available ? 'admin-notice discord-state danger' : 'admin-notice discord-state'}>{state}</p>
            <p>{formatTranslation(t.discordCounts, webhook.counts)}</p>
            <div className="form-actions">
              <button className="button button-secondary" type="button" disabled={!webhook.available || testing !== null}
                onClick={() => void test(webhook.name)}>
                {t.discordSendTest}
              </button>
            </div>
            <div role="status">
              {result?.webhook === webhook.name && !result.error && <p className="success-note">{result.text}</p>}
            </div>
            {result?.webhook === webhook.name && result.error && <p className="error-note" role="alert">{result.text}</p>}
          </section>
        );
      })}
      {overview && (
        <section className="admin-panel" aria-labelledby="discord-failed-title">
          <h3 id="discord-failed-title">{t.discordFailedTitle}</h3>
          <p>{t.discordFailedIntro}</p>
          {overview.failed.length === 0 ? <p>{t.discordNoFailed}</p> : (
            <>
              <TimesShownIn />
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">{t.logTime}</th>
                      <th scope="col">{t.discordWebhook}</th>
                      <th scope="col">{t.discordMessage}</th>
                      <th scope="col">{t.discordArticle}</th>
                      <th scope="col">{t.discordAttempts}</th>
                      <th scope="col">{t.discordReason}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.failed.map((row) => (
                      <tr key={row.id}>
                        <td><LogTime value={row.updatedAt} /></td>
                        <td>{webhookLabel(t, row.webhook)}</td>
                        <td>{t[EVENT_LABELS[row.event]]}</td>
                        <td>{row.articleTitle}</td>
                        <td>{row.attempts}</td>
                        <td>{reasonText(t, row.error)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
