/**
 * Settings home: opens the first Settings page.
 */

import { redirect } from 'next/navigation';
import { settingsHref } from '@/lib/instance-settings.server';

export default function ConsoleSettingsPage() {
  redirect(settingsHref('instance'));
}
