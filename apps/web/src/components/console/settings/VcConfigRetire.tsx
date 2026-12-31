'use client';

/**
 * The "Retire" action of the VC Config tab (network admin): a button and a
 * confirmation dialog. Retiring keeps the config and stops its use.
 */

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { RESPONSE_SHAPE_CODE, sendConsole } from '@/lib/console-client';
import {
  VC_CONFIG_BFF_PATH,
  etagOf,
  saveFailure,
  type SaveFailure,
} from '@/lib/verification-configs';

/** The part of the retired record the dialog checks. */
const RetiredConfigSchema = z.object({ config_id: z.string() });

/** What the dialog needs to retire one config. */
interface RetireProps {
  configId: string;
  /** The config's version as the page read it; sent as `If-Match`. */
  version: number;
  /** The profile type's name, for the dialog's text. */
  profileTypeLabel: string;
}

/**
 * Renders the "Retire" button and, when open, the confirmation dialog.
 *
 * @param props.configId - The config to retire.
 * @param props.version - The config's version as the page read it.
 * @param props.profileTypeLabel - The profile type's name.
 */
export function VcConfigRetire(props: Readonly<RetireProps>) {
  const t = useTranslations('console.settings.vc_config');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button kind="danger" onClick={() => setOpen(true)}>
        {t('retire')}
      </Button>
      {open ? <RetireDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** The open dialog: the warning, the request and its outcome. */
function RetireDialog({
  configId,
  version,
  profileTypeLabel,
  onClose,
}: Readonly<RetireProps & { onClose: () => void }>) {
  const t = useTranslations('console');
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const title = t('settings.vc_config.retire_dialog.title', { profileType: profileTypeLabel });

  // Native <dialog> gives focus trapping, focus restore, and Esc-to-close.
  useEffect(() => {
    const el = dialogRef.current;
    el?.showModal?.();
    return () => el?.close?.();
  }, []);

  function close() {
    dialogRef.current?.close?.();
    onClose();
  }

  async function retire() {
    setBusy(true);
    const r = await sendConsole(
      `${VC_CONFIG_BFF_PATH}/retire/${configId}`,
      'POST',
      RetiredConfigSchema,
      {},
      { 'If-Match': etagOf(version) },
    );
    setBusy(false);
    if (r.ok) {
      close();
      router.refresh();
      return;
    }
    // The config may have been retired: reload the page's copy.
    if (r.error.code === RESPONSE_SHAPE_CODE) router.refresh();
    setFailure(saveFailure(r));
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      // Escape fires "cancel". The effect cleanup's close() also fires "close",
      // so closing the React state on "close" would unmount the dialog at once.
      onCancel={onClose}
      className="m-auto w-full max-w-[460px] rounded-[14px] bg-white p-5 shadow-xl backdrop:bg-black/40"
    >
      <h3 className="mb-3 font-display text-[15px] font-bold text-ink-900">{title}</h3>
      <p className="mb-4 text-[13.5px] text-ink-700">
        {t('settings.vc_config.retire_dialog.body', { profileType: profileTypeLabel })}
      </p>
      {failure ? (
        <output className="mb-4 block text-[13px] text-rose-600">{t(failure.key)}</output>
      ) : null}
      <div className="flex items-center justify-end gap-3">
        <Button kind="ghost" disabled={busy} onClick={close}>
          {t('settings.vc_config.retire_dialog.cancel')}
        </Button>
        {failure?.reload ? (
          <Button
            onClick={() => {
              close();
              router.refresh();
            }}
          >
            {t('settings.vc_config.reload')}
          </Button>
        ) : (
          <Button kind="danger" disabled={busy} onClick={() => void retire()}>
            {t('settings.vc_config.retire_dialog.confirm')}
          </Button>
        )}
      </div>
    </dialog>
  );
}
