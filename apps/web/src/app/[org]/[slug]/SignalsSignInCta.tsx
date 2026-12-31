'use client';

/**
 * "Already registered — Sign in" option on the registration chooser, for a
 * participant who already has a Signals account.
 */

import { useLocale, useTranslations } from 'next-intl';
import { resolveSignalsCta } from '@aggregator-dpg/network-config/signals-cta';
import { useAggregatorConfig, DEFAULT_AGGREGATOR_CONFIG } from '../../../hooks/useAggregatorConfig';

/**
 * Checks that a hand-off URL is absolute http(s) before it is used as an `href`.
 *
 * The API also validates these URLs at boot.
 *
 * @param url - Candidate URL from the `signals_ui_urls` payload.
 * @returns `true` for an absolute http(s) URL, `false` for anything else
 *   (`javascript:`, `data:`, protocol-relative, relative, unparseable).
 */
function isSafeHandoffUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}

/**
 * Sends the participant to the Signals UI in the same tab.
 *
 * Do not use `window.open(url, '_blank')`: this runs from a timer, and
 * browsers block pop-ups opened without a user click. Errors from a blocked
 * navigation are logged; the button stays on screen.
 *
 * @param url - Hand-off URL captured when the countdown started.
 */
export function navigateToSignals(url: string): void {
  try {
    window.location.assign(url);
  } catch (err) {
    console.error(
      '[signals-handoff] navigation to the Signals UI was blocked; the participant stays on this page',
      {
        operation: 'signals-handoff.navigate',
        status: 'failure',
        error: err instanceof Error ? err.message : String(err),
      },
    );
  }
}

/**
 * Adds the portal's UI language to a Signals UI URL as `lang`, which the
 * Signals UI reads first, so the participant stays in the language they chose.
 *
 * @param url - An absolute Signals UI URL.
 * @param locale - The current UI language.
 * @returns The URL with `lang` set.
 */
export function withLanguage(url: string, locale: string): string {
  const target = new URL(url);
  target.searchParams.set('lang', locale);
  return target.toString();
}

/**
 * The domain's Signals UI URL, or `null` when none is configured or it is unsafe.
 *
 * Not gated by the link's `signals_cta` setting: the voice page sends an
 * under-18 participant, and a participant who has called, to Signals either way.
 *
 * @param domain - The link's domain id (e.g. `seeker`).
 * @returns The configured Signals UI URL with the UI language as `lang`, or `null`.
 */
export function useSignalsUiUrl(domain: string): string | null {
  const { data: cfg = DEFAULT_AGGREGATOR_CONFIG } = useAggregatorConfig();
  const locale = useLocale();
  const urls = cfg.signals_ui_urls;
  const url = urls && Object.hasOwn(urls, domain) ? urls[domain] : undefined;
  if (!url) return null;
  if (!isSafeHandoffUrl(url)) {
    console.error(
      `[signals-cta] refusing a non-http(s) hand-off URL for domain "${domain}"; the sign-in option will not render`,
      { operation: 'signals-cta.validate-url', status: 'rejected', domain },
    );
    return null;
  }
  return withLanguage(url, locale);
}

/**
 * Resolve the Signals UI URL for this link, or `null` when the hand-off is off.
 *
 * Both must hold: the link's registration mode has `signals_cta` enabled, and
 * the link's domain has a URL in `signals_ui_urls`. `null` means no chooser is
 * shown and the form renders directly. An unsafe URL is treated as absent.
 *
 * The URL should be the Signals UI `/auth/login` page, not a Keycloak URL
 * (which carries one-time `state` values); see `.env.example`.
 *
 * @param domain - The link's domain id (e.g. `seeker`).
 * @param registrationMode - The link's registration mode key, or `null`.
 * @param submissionShape - The link's resolved submission shape, used only as
 *   the fallback when the mode is absent from the config.
 * @returns The configured Signals UI URL, or `null` when the CTA is off.
 */
export function useSignalsHandoffUrl(
  domain: string,
  registrationMode: string | null,
  submissionShape: 'account_only' | 'account_and_profile',
): string | null {
  const { data: cfg = DEFAULT_AGGREGATOR_CONFIG } = useAggregatorConfig();
  const url = useSignalsUiUrl(domain);
  if (!url) return null;
  const modes = cfg.registration_modes;
  const mode =
    registrationMode && modes && Object.hasOwn(modes, registrationMode)
      ? modes[registrationMode]
      : undefined;
  // The server sends `signals_cta`; when absent, use the shared default rule.
  const enabled = resolveSignalsCta(mode?.signals_cta, submissionShape);
  return enabled ? url : null;
}

/**
 * Renders the "Already Registered — Sign In" option of the chooser.
 *
 * Styled as a secondary (outlined) button next to Register.
 *
 * @param props.href - Signals UI URL from {@link useSignalsHandoffUrl}, used as is.
 * @returns The sign-in link, opened in a new tab.
 */
export function SignalsSignInCta({ href }: Readonly<{ href: string }>) {
  const t = useTranslations('profile.public_reg');
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-full rounded-[12px] border border-(--bd-border) bg-white py-3 text-center font-display font-semibold text-[15px] text-ink-700 transition-colors hover:bg-(--bd-primary-50) hover:text-ink-900"
    >
      {t('signals_cta')}
    </a>
  );
}

/**
 * Renders "Already registered? Sign in with OTP" as one line of small text.
 *
 * @param props.href - Signals UI URL from {@link useSignalsHandoffUrl}, used as is.
 * @returns The sign-in line, its link opened in a new tab.
 */
export function SignalsSignInLine({ href }: Readonly<{ href: string }>) {
  const t = useTranslations('profile.public_reg');
  return (
    <p className="text-center text-[13px] text-ink-500">
      {t('signals_sign_in_prompt')}{' '}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="font-semibold text-(--bd-primary-600) underline-offset-2 hover:underline"
      >
        {t('signals_sign_in_link')}
      </a>
    </p>
  );
}
