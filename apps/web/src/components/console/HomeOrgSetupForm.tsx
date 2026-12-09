'use client';

/**
 * "Set up my team": the network admin's one-time form for its own team org.
 *
 * The form is the organisation registration form (the deployment's
 * org-registration schema), with the owner email locked to the network
 * admin's own address, plus the profile types the network admin's own
 * coordinator account serves. The consent gate holds the organisation Terms
 * and Privacy and the team member ones. It posts through
 * `POST /api/console/org/home/setup`, which creates the org and the
 * coordinator account in one request, then opens My Team.
 */

import { useMemo, useState, type JSX } from 'react';
import type { RJSFSchema } from '@rjsf/utils';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { RjsfThemedForm } from '../forms/RjsfThemed';
import type { ResolvedPlace } from '../forms/custom-widgets/LocationAutocompleteWidget';
import { ConsentGate } from '../consent/ConsentGate';
import type { ConsentDocContent } from '../consent/consent-types';
import { FieldMessage, useHandFieldErrors } from '../forms/useHandFieldErrors';
import { useFieldErrorCopy, useFieldErrors } from '../forms/useFieldErrors';
import { orgGateDocs } from '@/app/(public)/register/OrgRegisterForm';
import {
  stampConsent,
  stripConsentBlock,
  stripFormChrome,
  submitRegistration,
  withOrgCoordinates,
  withReadonlyField,
} from '@/app/(public)/register/registration-shared';
import {
  RegistrationErrorBanner,
  RegistrationSubmitButton,
  sharedRegistrationFormProps,
  showsErrorBanner,
  useConsentGateSubmit,
  useRegistrationError,
  useRegistrationFormState,
} from '@/app/(public)/register/registration-ui';
import { gstinCustomValidate } from '@/lib/org-schema';
import { withPhoneWidget } from '@/lib/phone-ui-schema';

/** The BFF route the form posts to. */
const SETUP_ENDPOINT = '/api/console/org/home/setup';

/** Where the network admin manages its team once it is set up. */
const MY_TEAM_HREF = '/console/coordinators';

/** The API's code for a team that is already set up. */
const HOME_ORG_EXISTS = 'HOME_ORG_EXISTS';

/** A network domain offered as a profile type. */
export interface HomeOrgSetupDomain {
  id: string;
  label: string;
}

/** Props of {@link HomeOrgSetupForm}. */
export interface HomeOrgSetupFormProps {
  /** Org-registration JSON Schema loaded by the server component. */
  schema: RJSFSchema;
  /** RJSF UI schema for the org form. */
  uiSchema: Record<string, unknown>;
  /** The network admin's own email, shown locked as the owner email. */
  ownerEmail: string;
  /** The network admin's phone on record, pre-filled; `null` when it has none. */
  ownerPhone: string | null;
  /** The network's domains, in configuration order. */
  domains: readonly HomeOrgSetupDomain[];
  /** Organisation Terms and Privacy; omit when loading failed. */
  orgConsent?: ConsentDocContent;
  /** Team member Terms and Privacy; omit when loading failed. */
  teamConsent?: ConsentDocContent;
}

/**
 * Renders the setup form.
 *
 * @param props - The org schema pair, the owner email, the domains and both consents.
 * @returns The form.
 */
export function HomeOrgSetupForm({
  schema,
  uiSchema,
  ownerEmail,
  ownerPhone,
  domains,
  orgConsent,
  teamConsent,
}: Readonly<HomeOrgSetupFormProps>): JSX.Element {
  const t = useTranslations('console');
  const tr = useTranslations('register');
  const router = useRouter();
  const { state, setState, errorRef } = useRegistrationFormState();
  const [formData, setFormData] = useState<Record<string, unknown>>(() => ({
    owner: { email: ownerEmail, ...(ownerPhone ? { phone: ownerPhone } : {}) },
  }));
  const [resolvedPlace, setResolvedPlace] = useState<ResolvedPlace | null>(null);
  const [serves, setServes] = useState<readonly string[]>([]);
  const consentDocs = useMemo(
    () => orgGateDocs(orgConsent, teamConsent, (title) => tr('consent.team_doc_title', { title })),
    [orgConsent, teamConsent, tr],
  );
  const { gateOpen, setGateOpen, pendingRef, handleSubmit } = useConsentGateSubmit(
    consentDocs,
    setState,
  );

  const formSchema = useMemo(() => stripConsentBlock(stripFormChrome(schema)), [schema]);
  const formUiSchema = useMemo(
    () => withReadonlyField(withPhoneWidget(uiSchema, { ...formSchema }), ['owner', 'email']),
    [uiSchema, formSchema],
  );
  const customValidate = useMemo(() => gstinCustomValidate(formSchema), [formSchema]);
  const fieldErrors = useFieldErrors(formSchema);
  const registrationError = useRegistrationError(fieldErrors, {
    email: 'owner.email',
    phone: 'owner.phone',
    name: 'display_name',
  });
  const copy = useFieldErrorCopy();
  const servesErrors = useHandFieldErrors<'serves'>('home-setup', {
    serves:
      serves.length > 0
        ? null
        : { kind: 'required', message: copy.required(t('home_setup.serves')) },
  });

  const agreeLabel = `${tr('consent.accept_prefix')}${tr('consent.privacy_link')}${tr('consent.and')}${tr('consent.terms_link')}${tr('consent.team_scope')}.`;

  /** Checks the profile types before the schema form's own submit runs. */
  const submit: typeof handleSubmit = (event) => {
    if (!servesErrors.validate()) return;
    handleSubmit(event);
  };

  /** Runs after the gate is accepted: stamps both consents and posts. */
  const submitWithConsent = async (): Promise<void> => {
    setGateOpen(false);
    setState({ status: 'submitting' });
    const body: Record<string, unknown> = {
      ...pendingRef.current,
      consent: stampConsent({ value: true }),
      team_consent: stampConsent({ value: true }),
      // Network order, whatever order the boxes were ticked in.
      serves: domains.filter((d) => serves.includes(d.id)).map((d) => d.id),
    };
    const result = await submitRegistration(
      SETUP_ENDPOINT,
      withOrgCoordinates(body, resolvedPlace),
    );
    // A team set up meanwhile (another tab, a double submit) is not an error:
    // My Team shows it.
    if (!result.ok && result.error.code !== HOME_ORG_EXISTS) {
      setState(registrationError(result.error));
      return;
    }
    router.push(MY_TEAM_HREF);
    router.refresh();
  };

  const toggle = (id: string, on: boolean) =>
    setServes((prev) => (on ? [...prev, id] : prev.filter((s) => s !== id)));

  return (
    <div>
      {showsErrorBanner(state) ? (
        <RegistrationErrorBanner title={state.title} detail={state.detail} errorRef={errorRef} />
      ) : null}
      <p className="mb-5 text-[13.5px] text-ink-500">{t('home_setup.intro')}</p>

      <fieldset
        {...servesErrors.controlProps('serves')}
        tabIndex={-1}
        className="m-0 mb-6 flex flex-col gap-2 border-0 p-0"
      >
        <legend className="mb-1.5 text-[13px] font-semibold text-ink-800">
          {t('home_setup.serves')}
        </legend>
        <p className="text-[12.5px] text-ink-500">{t('home_setup.serves_hint')}</p>
        {domains.map((d) => (
          <label key={d.id} className="flex items-center gap-2.5 text-[13.5px] text-ink-800">
            <input
              type="checkbox"
              checked={serves.includes(d.id)}
              onChange={(e) => toggle(d.id, e.target.checked)}
              className="h-4 w-4 accent-(--bd-primary-600)"
            />
            {d.label}
          </label>
        ))}
        <FieldMessage
          id={servesErrors.errorId('serves')}
          message={servesErrors.message('serves')}
        />
      </fieldset>

      <RjsfThemedForm
        schema={formSchema}
        uiSchema={formUiSchema}
        {...sharedRegistrationFormProps({
          formData,
          setFormData,
          handleSubmit: submit,
          fieldErrors,
          consentContent: orgConsent,
          onLocationResolved: setResolvedPlace,
          personName: {
            path: 'owner.name',
            message: (symbols) => tr('name_symbols', { symbols }),
          },
          customValidate,
        })}
      >
        <RegistrationSubmitButton
          submitting={state.status === 'submitting'}
          onAttempt={fieldErrors.markAttempted}
          label={t('home_setup.submit')}
          submittingLabel={t('home_setup.submitting')}
        />
      </RjsfThemedForm>

      <ConsentGate
        open={gateOpen}
        docs={consentDocs}
        agreeLabel={agreeLabel}
        onAccept={() => void submitWithConsent()}
        onCancel={() => setGateOpen(false)}
      />
    </div>
  );
}
