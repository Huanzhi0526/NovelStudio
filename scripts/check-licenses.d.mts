export interface ScannedPackage {
  name: string;
  version: string;
  license: string;
  path: string;
}

export interface LicenseScanReport {
  totalScanned: number;
  distribution: Array<[string, number]>;
  violations: ScannedPackage[];
}

export function isLicenseCompliant(rawLicense: string): boolean;

export function scanNodeModulesLicenses(projectRoot?: string): LicenseScanReport;
