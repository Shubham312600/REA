import type { InspectorProject } from '../../core/models';
import type { VisibleInstalledApp } from '../../core/providers/providerContracts';
import { APP_BUILD_INFO } from '../../core/security';

export type InstalledAppKindFilter = 'ALL' | 'USER' | 'SYSTEM';

export type ProjectLinkStatus =
  | 'EXACT_VERSION_MATCH'
  | 'PACKAGE_MATCH_DIFF_VERSION'
  | 'UNLINKED';

export interface InstalledAppProjectLink {
  status: ProjectLinkStatus;
  projectId: string | null;
  projectName: string | null;
  projectVersionLabel: string | null;
}

export interface InstalledAppInventoryExport {
  schemaVersion: '1.0';
  exportedAtIso: string;
  exportedByAppVersion: string;
  evidenceOrigin: 'DEVICE_COMPANION';
  privacyWarning: string;
  visibilityNote: string;
  totalApps: number;
  apps: Array<{
    packageName: string;
    label: string;
    versionName: string;
    versionCode: number;
    targetSdk: number;
    isSystemApp: boolean;
    installerSource: string | null;
    canLaunch: boolean;
  }>;
}

export const INSTALLED_APPS_PRIVACY_WARNING =
  'This inventory lists only packages visible to REA under Android package-visibility rules (<queries>). It is not guaranteed to be a complete list of installed apps. Review before sharing because installed app lists can reveal sensitive personal metadata.';

export function filterInstalledApps(
  apps: VisibleInstalledApp[],
  query: string,
  kindFilter: InstalledAppKindFilter,
): VisibleInstalledApp[] {
  const q = query.trim().toLowerCase();
  return apps.filter((app) => {
    if (kindFilter === 'USER' && app.isSystemApp) return false;
    if (kindFilter === 'SYSTEM' && !app.isSystemApp) return false;
    if (!q) return true;
    return (
      app.label.toLowerCase().includes(q) ||
      app.packageName.toLowerCase().includes(q) ||
      app.versionName.toLowerCase().includes(q)
    );
  });
}

/**
 * Links a visible installed package to locally stored projects strictly by exact
 * package name (and exact versionCode when both are known). Never guesses links.
 */
export function linkInstalledAppToProjects(
  app: VisibleInstalledApp,
  projects: InspectorProject[],
): InstalledAppProjectLink {
  const exactPkgMatches = projects.filter(
    (p) => p.packageNameHint?.trim() === app.packageName,
  );
  if (exactPkgMatches.length === 0) {
    return {
      status: 'UNLINKED',
      projectId: null,
      projectName: null,
      projectVersionLabel: null,
    };
  }

  const exactVersion = exactPkgMatches.find(
    (p) => p.versionCode !== null && p.versionCode === app.versionCode,
  );
  const chosen = exactVersion ?? exactPkgMatches[0];
  const versionLabel = chosen.versionName
    ? `${chosen.versionName}${chosen.versionCode !== null ? ` (${chosen.versionCode})` : ''}`
    : chosen.versionCode !== null
    ? `code ${chosen.versionCode}`
    : null;

  return {
    status: exactVersion ? 'EXACT_VERSION_MATCH' : 'PACKAGE_MATCH_DIFF_VERSION',
    projectId: chosen.id,
    projectName: chosen.name,
    projectVersionLabel: versionLabel,
  };
}

export function exportInstalledAppsInventoryJson(
  apps: VisibleInstalledApp[],
  visibilityNote: string,
  nowIso: string = new Date().toISOString(),
): string {
  const payload: InstalledAppInventoryExport = {
    schemaVersion: '1.0',
    exportedAtIso: nowIso,
    exportedByAppVersion: APP_BUILD_INFO.versionName,
    evidenceOrigin: 'DEVICE_COMPANION',
    privacyWarning: INSTALLED_APPS_PRIVACY_WARNING,
    visibilityNote,
    totalApps: apps.length,
    apps: apps.map((a) => ({
      packageName: a.packageName,
      label: a.label,
      versionName: a.versionName,
      versionCode: a.versionCode,
      targetSdk: a.targetSdk,
      isSystemApp: a.isSystemApp,
      installerSource: a.installerSource,
      canLaunch: a.canLaunch,
    })),
  };
  return JSON.stringify(payload, null, 2);
}
