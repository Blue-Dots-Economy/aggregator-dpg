/** Client used when the notification-service settings are not set, in the notification-client package. */

import { err, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  NotificationClientBase,
  NotifyNotConfiguredError,
  type NotifyResult,
  type NotifySendError,
} from './interface.js';

/** Refuses every send as a configuration problem, without a network call. */
export class DisabledNotificationClient extends NotificationClientBase {
  override async send(): Promise<Result<NotifyResult, NotifySendError>> {
    return err(new NotifyNotConfiguredError());
  }
}
