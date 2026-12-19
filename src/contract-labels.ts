/** Readable names for the identifiers used by the contract verifier. */
export const licenseNames: Record<string, string> = { unlicense: "Unlicense", mit: "MIT", gnu_gpl_v2: "GPL-2.0", gnu_gpl_v3: "GPL-3.0", gnu_lgpl_v2_1: "LGPL-2.1", gnu_lgpl_v3: "LGPL-3.0", bsd_2_clause: "BSD-2-Clause", bsd_3_clause: "BSD-3-Clause", mpl_2_0: "MPL-2.0", osl_3_0: "OSL-3.0", apache_2_0: "Apache-2.0", gnu_agpl_v3: "AGPL-3.0", bsl_1_1: "BUSL-1.1" };
export const contractLanguage = (value?: string | null) =>
  value ? value.replace(/^[a-z]/, letter => letter.toUpperCase()).replace(/_([a-z])/g, (_, letter) => ` ${letter.toUpperCase()}`) : "";
