/**
 * Settings home: opens the Configuration page.
 */

import { redirect } from 'next/navigation';
import { SETTINGS_CONFIGURATION_PATH } from '@/lib/instance-settings.server';

export default function ConsoleSettingsPage() {
  redirect(SETTINGS_CONFIGURATION_PATH);
}
