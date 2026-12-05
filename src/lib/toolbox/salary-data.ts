// V2 /toolbox/ static estimates.
// Base points reuse the site's published benchmarks (BLS OEWS 11-9021 via O*NET,
// H-1B LCA state aggregates). City/role/outlook adjustments are clearly labeled
// static estimates — nothing here calls an API or claims official statistics.

export interface SalaryBand {
  id: string;
  label: string;
  p25: number;
  median: number;
  p75: number;
  note: string;
}

export const CITY_BENCHMARKS: SalaryBand[] = [
  {
    id: 'national',
    label: 'United States (national)',
    p25: 88000,
    median: 105000,
    p75: 128000,
    note: 'BLS OEWS 11-9021 national benchmark with the solar overlay used by this site.',
  },
  {
    id: 'austin',
    label: 'Austin, TX',
    p25: 95000,
    median: 110000,
    p75: 128000,
    note: 'Texas benchmark adjusted to the Austin metro mix of utility, commercial and residential work.',
  },
  {
    id: 'california',
    label: 'California',
    p25: 105000,
    median: 122000,
    p75: 142000,
    note: 'California state benchmark; high-cost metros and storage work pull the top of the band.',
  },
];

export const ROLE_BENCHMARKS: SalaryBand[] = [
  {
    id: 'solar-pm',
    label: 'Solar project manager',
    p25: 88000,
    median: 105000,
    p75: 128000,
    note: 'Budget, schedule, contract and client ownership on solar delivery.',
  },
  {
    id: 'construction-manager',
    label: 'Solar construction manager',
    p25: 95000,
    median: 115000,
    p75: 135000,
    note: 'Field execution, trade sequencing and safety on EPC or installation work.',
  },
  {
    id: 'ev-charging-pm',
    label: 'EV charging project manager',
    p25: 85000,
    median: 107500,
    p75: 130000,
    note: 'Utility interconnection, permitting and uptime-driven station deployment.',
  },
];

export const NATIONAL_MEDIAN = 105000;

export const OUTLOOK = {
  startYear: 2026,
  endYear: 2030,
  annualGrowth: 0.027,
} as const;

export const OUTLOOK_CITY_FACTORS: Record<string, number> = {
  national: 1,
  austin: 1.05,
  california: 1.16,
};

export function cityById(id: string): SalaryBand {
  return CITY_BENCHMARKS.find((city) => city.id === id) ?? CITY_BENCHMARKS[0];
}

export function roleById(id: string): SalaryBand {
  return ROLE_BENCHMARKS.find((role) => role.id === id) ?? ROLE_BENCHMARKS[0];
}

export function outlookSeries(cityId: string): { year: number; median: number }[] {
  const factor = OUTLOOK_CITY_FACTORS[cityId] ?? 1;
  const series: { year: number; median: number }[] = [];
  for (let year = OUTLOOK.startYear; year <= OUTLOOK.endYear; year += 1) {
    const years = year - OUTLOOK.startYear;
    const median = NATIONAL_MEDIAN * factor * Math.pow(1 + OUTLOOK.annualGrowth, years);
    series.push({ year, median: Math.round(median / 100) * 100 });
  }
  return series;
}
