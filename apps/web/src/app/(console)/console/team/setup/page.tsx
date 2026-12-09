/**
 * "Set up my team": the network admin creates its own team org once.
 *
 * Only for the network admin, and only until the org exists; afterwards the
 * page sends it to My Team. Everyone else gets a missing page.
 */

import { getTranslations } from 'next-intl/server';
import { notFound, redirect } from 'next/navigation';
import { HomeOrgSetupForm } from '@/components/console/HomeOrgSetupForm';
import { ConsoleSection } from '@/components/console/ConsoleUi';
import { Topbar } from '@/components/shell/Topbar';
import { getConsoleActor } from '@/lib/console-actor';
import { needsHomeOrgSetup } from '@/lib/capabilities';
import { networkDomains } from '@/lib/console-domains.server';
import { loadOrgSchema } from '@/lib/org-schema.server';
import { loadConsentContent } from '@/app/(public)/register/register-server';

export default async function ConsoleTeamSetupPage() {
  const actor = await getConsoleActor();
  if (!actor.ok) return null; // the layout already redirected
  const me = actor.me;
  if (!me.is_network_admin) notFound();
  if (!needsHomeOrgSetup(me)) redirect('/console/coordinators');

  const t = await getTranslations('console');
  const [org, consent, domains] = await Promise.all([
    loadOrgSchema(),
    loadConsentContent(),
    networkDomains(),
  ]);
  if (!org) notFound();
  const consentProps = consent ? { orgConsent: consent.org, teamConsent: consent.aggregator } : {};
  return (
    <>
      <Topbar title={t('home_setup.title')} subtitle={t('home_setup.subtitle')} />
      <ConsoleSection>
        {domains.length === 0 ? (
          // Its coordinator account must serve at least one profile type.
          <p className="text-[13.5px] text-ink-500">{t('home_setup.no_domains')}</p>
        ) : (
          <HomeOrgSetupForm
            schema={org.schema}
            uiSchema={org.uiSchema}
            ownerEmail={me.user.contact.email}
            ownerPhone={me.user.contact.phone}
            domains={domains}
            {...consentProps}
          />
        )}
      </ConsoleSection>
    </>
  );
}
