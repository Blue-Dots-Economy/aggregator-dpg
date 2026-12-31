/** Public entry of the notification-client package: the NS client and `sendNotification`. */

export * from './interface.js';
export { DisabledNotificationClient } from './disabled.js';
export {
  DEFAULT_NOTIFY_TIMEOUT_MS,
  NotificationClient,
  type NotificationClientConfig,
} from './client.js';
export {
  DEFAULT_SEND_BUDGET_MS,
  NotifyAddressSchema,
  notifyLogFields,
  sendNotification,
  type NotifyOutcome,
  type SendNotificationEvent,
  type SendNotificationOptions,
} from './send-notification.js';
