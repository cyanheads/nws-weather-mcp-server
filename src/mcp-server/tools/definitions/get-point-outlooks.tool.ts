/**
 * @fileoverview Tool: nws_get_point_outlooks — active national weather outlooks at a point
 * across SPC severe thunderstorm (Days 1–8), WPC excessive rainfall (Days 1–5), WPC Winter
 * Storm Severity Index (Days 1–3 and Days 1–3 combined + components), SPC fire weather
 * (Days 1–8), and CPC temperature/precipitation probability outlooks (6–10 day, 8–14 day,
 * monthly, and 13-lead seasonal).
 * @module mcp-server/tools/definitions/get-point-outlooks
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { OUTLOOK_CATEGORIES } from '@/services/outlooks/catalog.js';
import { getOutlookService } from '@/services/outlooks/outlook-service.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import { formatTimestamp } from '../format-utils.js';
import { composeNotice } from '../page-limit.js';

const outlookStatusSchema = z.enum(['active', 'none', 'not_issued', 'unread']);

const severeHazardSchema = z
  .object({
    hazard: z
      .enum(['tornado', 'hail', 'wind', 'severe'])
      .describe('Hazard family ("tornado", "hail", "wind" on Days 1–2; "severe" on Days 3–8).'),
    probabilityPercent: z
      .number()
      .nullable()
      .describe('Probabilistic risk percentage (e.g., 2, 5, 15, 30); null when CI-only.'),
    conditionalIntensity: z
      .string()
      .nullable()
      .describe(
        'Conditional intensity group ("CIG1", "CIG2", "CIG3", or "SIGN"); null when absent.',
      ),
    label: z
      .string()
      .nullable()
      .describe('Hazard risk description (e.g., "5% Wind Risk" or "15% Severe Risk").'),
  })
  .describe('One SPC probabilistic or conditional-intensity hazard signal');

const severePeriodSchema = z
  .object({
    period: z.string().describe('Outlook day label ("Day 1" through "Day 8").'),
    category: z
      .string()
      .nullable()
      .describe(
        'SPC categorical risk code ("TSTM", "MRGL", "SLGT", "ENH", "MDT", "HIGH"); null when no categorical risk applies (including probabilistic-only Days 4–8).',
      ),
    categoryLabel: z
      .string()
      .nullable()
      .describe('Full SPC categorical risk label (e.g., "Marginal Risk"); null when absent.'),
    hazards: z
      .array(severeHazardSchema)
      .describe('Active per-hazard probability and conditional-intensity signals for this day.'),
    validStart: z
      .string()
      .nullable()
      .describe(
        'UTC ISO 8601 start of the valid window; null on Days 5–8 (upstream omits time columns) or when unavailable.',
      ),
    validEnd: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 end of the valid window; null on Days 5–8 or when unavailable.'),
    issuedAt: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 issuance time; null on Days 5–8 or when unavailable.'),
  })
  .describe('One SPC convective outlook day');

const severeOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when a real polygon hits, "none" inside CONUS with zero hits, "not_issued" outside CONUS, or "unread" on read failure.',
  ),
  periods: z
    .array(severePeriodSchema)
    .describe('Days 1–8 outlook breakdown when status is "active" or "none"; empty otherwise.'),
});

const excessiveRainPeriodSchema = z
  .object({
    period: z.string().describe('Outlook day label ("Day 1" through "Day 5").'),
    risk: z
      .string()
      .nullable()
      .describe(
        'WPC Excessive Rainfall tier (e.g., "Moderate (At Least 40%)"); null when no risk.',
      ),
    validStart: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 start of the valid window; null when unavailable.'),
    validEnd: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 end of the valid window; null when unavailable.'),
    issuedAt: z.string().nullable().describe('UTC ISO 8601 issuance time; null when unavailable.'),
  })
  .describe('One WPC Excessive Rainfall Outlook day');

const excessiveRainOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when a real polygon hits, "none" inside CONUS with zero hits, "not_issued" outside CONUS, or "unread" on read failure.',
  ),
  periods: z
    .array(excessiveRainPeriodSchema)
    .describe('Days 1–5 ERO breakdown when status is "active" or "none"; empty otherwise.'),
});

const winterComponentSchema = z
  .object({
    component: z
      .enum(['snow_amount', 'snow_load', 'ice_accumulation', 'blowing_snow'])
      .describe('Active WSSI sub-hazard component.'),
    impact: z
      .string()
      .describe(
        'Component impact tier ("WINTER WEATHER AREA", "MINOR", "MODERATE", "MAJOR", "EXTREME").',
      ),
    issuedAt: z
      .string()
      .nullable()
      .describe(
        'UTC ISO 8601 issuance time for this component layer (may differ from Overall Impact across update cycles).',
      ),
  })
  .describe('One active WSSI component impact');

const winterPeriodSchema = z
  .object({
    period: z.string().describe('WSSI window label ("Day 1", "Day 2", "Day 3", or "Days 1-3").'),
    overallImpact: z
      .string()
      .nullable()
      .describe(
        'Overall WSSI impact tier ("WINTER WEATHER AREA", "MINOR", "MODERATE", "MAJOR", "EXTREME"); null when absent.',
      ),
    components: z
      .array(winterComponentSchema)
      .describe('Active snow amount, snow load, ice accumulation, and blowing snow impacts.'),
    validStart: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 start of the valid window; null when unavailable.'),
    validEnd: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 end of the valid window; null when unavailable.'),
    issuedAt: z.string().nullable().describe('UTC ISO 8601 issuance time; null when unavailable.'),
  })
  .describe('One WSSI outlook period');

const winterOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when a real polygon hits, "none" inside CONUS with zero hits, "not_issued" outside CONUS, or "unread" on read failure.',
  ),
  periods: z
    .array(winterPeriodSchema)
    .describe(
      'Day 1, Day 2, Day 3, and Days 1-3 combined when status is "active" or "none"; empty otherwise.',
    ),
});

const firePeriodSchema = z
  .object({
    period: z.string().describe('Outlook day label ("Day 1" through "Day 8").'),
    windRhRisk: z
      .string()
      .nullable()
      .describe(
        'Wind and low relative humidity fire risk (Days 1–2: "Elevated", "Critical", "Extreme"; Days 3–8: probability label); null when no risk.',
      ),
    dryThunderstormRisk: z
      .string()
      .nullable()
      .describe(
        'Dry thunderstorm risk (Days 1–2: "Iso DryT", "Scattered DryT"; Days 3–8: probability label); null when no risk.',
      ),
    validStart: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 start of the valid window; null when unavailable.'),
    validEnd: z
      .string()
      .nullable()
      .describe('UTC ISO 8601 end of the valid window; null when unavailable.'),
    issuedAt: z
      .string()
      .nullable()
      .describe(
        'UTC ISO 8601 issuance time on Days 3–8; always null on Days 1–2 (upstream omits issue column).',
      ),
  })
  .describe('One SPC Fire Weather outlook day');

const fireOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when a real polygon hits, "none" inside CONUS with zero hits, "not_issued" outside CONUS, or "unread" on read failure.',
  ),
  periods: z
    .array(firePeriodSchema)
    .describe(
      'Days 1–8 fire weather breakdown when status is "active" or "none"; empty otherwise.',
    ),
});

const cpcSignalSchema = z.object({
  category: z
    .string()
    .describe('CPC probability tilt ("Above", "Below", "Normal", or "EC" for Equal Chances).'),
  probabilityPercent: z
    .number()
    .nullable()
    .describe('Probability percentage for the favored category (e.g., 33, 40, 50, 70).'),
});

const extendedPeriodSchema = z
  .object({
    period: z.enum(['6-10 Day', '8-14 Day']).describe('CPC extended-range window.'),
    startDate: z
      .string()
      .nullable()
      .describe('Unshifted YYYY-MM-DD start calendar date of the valid window.'),
    endDate: z
      .string()
      .nullable()
      .describe('Unshifted YYYY-MM-DD end calendar date of the valid window.'),
    issuedDate: z
      .string()
      .nullable()
      .describe('Unshifted YYYY-MM-DD forecast issuance calendar date.'),
    temperature: cpcSignalSchema
      .nullable()
      .describe('Temperature probability outlook; null when absent.'),
    precipitation: cpcSignalSchema
      .nullable()
      .describe('Precipitation probability outlook; null when absent.'),
  })
  .describe('One CPC extended-range outlook window');

const extendedOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when CPC covers the point (50 states + DC + Great Lakes), "not_issued" outside CPC coverage, or "unread" on read failure.',
  ),
  periods: z
    .array(extendedPeriodSchema)
    .describe('6-10 Day and 8-14 Day outlooks when status is "active"; empty otherwise.'),
});

const monthlyOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when CPC covers the point, "not_issued" outside CPC coverage, or "unread" on read failure.',
  ),
  validSeason: z
    .string()
    .nullable()
    .describe('Target month label as published by CPC (e.g., "Jan 2027"); null when absent.'),
  issuedDate: z
    .string()
    .nullable()
    .describe('Unshifted YYYY-MM-DD forecast issuance calendar date; null when absent.'),
  temperature: cpcSignalSchema
    .nullable()
    .describe('Next-month temperature outlook; null when not issued or unread.'),
  precipitation: cpcSignalSchema
    .nullable()
    .describe('Next-month precipitation outlook; null when not issued or unread.'),
});

const seasonalLeadSchema = z
  .object({
    lead: z.number().describe('CPC seasonal lead number (1 through 13).'),
    validSeason: z
      .string()
      .nullable()
      .describe(
        'Three-month target season label verbatim from CPC (e.g., "JFM 2027", "NDJ 2027-2028").',
      ),
    issuedDate: z
      .string()
      .nullable()
      .describe('Unshifted YYYY-MM-DD forecast issuance calendar date; null when absent.'),
    temperature: cpcSignalSchema
      .nullable()
      .describe('Seasonal temperature outlook for this lead; null when unread or absent.'),
    precipitation: cpcSignalSchema
      .nullable()
      .describe('Seasonal precipitation outlook for this lead; null when unread or absent.'),
  })
  .describe('One 3-month CPC seasonal outlook lead');

const seasonalOutlookSchema = z.object({
  status: outlookStatusSchema.describe(
    '"active" when CPC covers the point, "not_issued" outside CPC coverage, or "unread" on read failure.',
  ),
  leads: z
    .array(seasonalLeadSchema)
    .describe('Leads 1–13 when status is "active"; empty otherwise.'),
});

const outputSchema = z.object({
  latitude: z.number().describe('Queried latitude in decimal degrees.'),
  longitude: z.number().describe('Queried longitude in decimal degrees.'),
  timeZone: z
    .string()
    .nullable()
    .describe(
      'IANA time zone of the point, used to render local SPC/WPC/WSSI timestamps in text; null when only CPC categories were requested or NWS returns no time zone (SPC/WPC/WSSI times stay UTC). CPC dates remain unshifted YYYY-MM-DD calendar dates.',
    ),
  severe: severeOutlookSchema
    .optional()
    .describe('SPC convective (severe thunderstorm) outlooks for Days 1–8. Included by default.'),
  excessiveRain: excessiveRainOutlookSchema
    .optional()
    .describe(
      'WPC Excessive Rainfall Outlooks (flash flood risk) for Days 1–5. Included by default.',
    ),
  winter: winterOutlookSchema
    .optional()
    .describe(
      'WPC Winter Storm Severity Index (WSSI) overall and component impacts for Days 1–3 and Days 1–3 combined. Included by default.',
    ),
  fire: fireOutlookSchema
    .optional()
    .describe(
      'SPC Fire Weather outlooks (Wind/RH and Dry Thunderstorm) for Days 1–8. Included by default.',
    ),
  extended: extendedOutlookSchema
    .optional()
    .describe(
      'CPC 6–10 day and 8–14 day temperature and precipitation probability outlooks. Included by default.',
    ),
  monthly: monthlyOutlookSchema
    .optional()
    .describe(
      'CPC next-month temperature and precipitation probability outlook. Present only when "monthly" is requested.',
    ),
  seasonal: seasonalOutlookSchema
    .optional()
    .describe(
      'CPC 3-month seasonal temperature and precipitation probability outlooks across Leads 1–13. Present only when "seasonal" is requested.',
    ),
});

type PointOutlooksOutput = z.infer<typeof outputSchema>;
type CpcSignalOutput = z.infer<typeof cpcSignalSchema>;

function renderInstant(iso: string, timeZone: string | null): string {
  return escapeMarkdownInline(formatTimestamp(iso, timeZone));
}

function renderTimeMeta(
  validStart: string | null,
  validEnd: string | null,
  issuedAt: string | null,
  timeZone: string | null,
): string {
  const parts: string[] = [];
  if (validStart !== null && validEnd !== null) {
    parts.push(
      `Valid: ${renderInstant(validStart, timeZone)} to ${renderInstant(validEnd, timeZone)}`,
    );
  } else if (validStart !== null) {
    parts.push(`Valid start: ${renderInstant(validStart, timeZone)}`);
  } else if (validEnd !== null) {
    parts.push(`Valid end: ${renderInstant(validEnd, timeZone)}`);
  }
  if (issuedAt !== null) {
    parts.push(`Issued: ${renderInstant(issuedAt, timeZone)}`);
  }
  return parts.join(' | ');
}

function renderCpcSignal(signal: CpcSignalOutput): string {
  const cat = escapeMarkdownInline(signal.category);
  return signal.probabilityPercent !== null ? `${cat} (${signal.probabilityPercent}%)` : cat;
}

function formatPointOutlooks(result: PointOutlooksOutput): string {
  const { timeZone } = result;
  const hasConusPeriods =
    (result.severe?.periods.length ?? 0) > 0 ||
    (result.excessiveRain?.periods.length ?? 0) > 0 ||
    (result.winter?.periods.length ?? 0) > 0 ||
    (result.fire?.periods.length ?? 0) > 0;
  const timeZoneText =
    timeZone !== null
      ? escapeMarkdownInline(timeZone)
      : hasConusPeriods
        ? 'not known; SPC/WPC/WSSI times are UTC'
        : 'not known';
  const lines: string[] = [
    `## National Weather Outlooks (${result.latitude}, ${result.longitude})`,
    `**Time zone:** ${timeZoneText}`,
  ];

  if (result.severe) {
    lines.push('', `### Severe Weather (SPC) — ${result.severe.status}`);
    for (const p of result.severe.periods) {
      const bits: string[] = [];
      if (p.category !== null) {
        const cat = escapeMarkdownInline(p.category);
        bits.push(
          p.categoryLabel !== null ? `${cat} (${escapeMarkdownInline(p.categoryLabel)})` : cat,
        );
      } else if (p.categoryLabel !== null) {
        bits.push(escapeMarkdownInline(p.categoryLabel));
      }
      if (p.hazards.length > 0) {
        const hazardTexts = p.hazards.map((h) => {
          const detail: string[] = [escapeMarkdownInline(h.hazard)];
          if (h.probabilityPercent !== null) detail.push(`${h.probabilityPercent}%`);
          if (h.conditionalIntensity !== null) {
            detail.push(escapeMarkdownInline(h.conditionalIntensity));
          }
          if (h.label !== null) detail.push(`(${escapeMarkdownInline(h.label)})`);
          return detail.join(' ');
        });
        bits.push(`Hazards: ${hazardTexts.join(', ')}`);
      }
      const summary = bits.length > 0 ? bits.join('; ') : 'No risk';
      const meta = renderTimeMeta(p.validStart, p.validEnd, p.issuedAt, timeZone);
      lines.push(`- **${escapeMarkdownInline(p.period)}:** ${summary}${meta ? ` | ${meta}` : ''}`);
    }
  }

  if (result.excessiveRain) {
    lines.push('', `### Excessive Rainfall (WPC) — ${result.excessiveRain.status}`);
    for (const p of result.excessiveRain.periods) {
      const risk = p.risk !== null ? escapeMarkdownInline(p.risk) : 'No risk';
      const meta = renderTimeMeta(p.validStart, p.validEnd, p.issuedAt, timeZone);
      lines.push(`- **${escapeMarkdownInline(p.period)}:** ${risk}${meta ? ` | ${meta}` : ''}`);
    }
  }

  if (result.winter) {
    lines.push('', `### Winter Storm Severity Index (WPC WSSI) — ${result.winter.status}`);
    for (const p of result.winter.periods) {
      const bits: string[] = [];
      if (p.overallImpact !== null) {
        bits.push(`Overall: ${escapeMarkdownInline(p.overallImpact)}`);
      }
      if (p.components.length > 0) {
        const compTexts = p.components.map((c) => {
          const base = `${escapeMarkdownInline(c.component)}: ${escapeMarkdownInline(c.impact)}`;
          return c.issuedAt !== null
            ? `${base} (issued ${renderInstant(c.issuedAt, timeZone)})`
            : base;
        });
        bits.push(`Components: ${compTexts.join(', ')}`);
      }
      const summary = bits.length > 0 ? bits.join('; ') : 'No risk';
      const meta = renderTimeMeta(p.validStart, p.validEnd, p.issuedAt, timeZone);
      lines.push(`- **${escapeMarkdownInline(p.period)}:** ${summary}${meta ? ` | ${meta}` : ''}`);
    }
  }

  if (result.fire) {
    lines.push('', `### Fire Weather (SPC) — ${result.fire.status}`);
    for (const p of result.fire.periods) {
      const bits: string[] = [];
      if (p.windRhRisk !== null) bits.push(`Wind/RH: ${escapeMarkdownInline(p.windRhRisk)}`);
      if (p.dryThunderstormRisk !== null) {
        bits.push(`DryT: ${escapeMarkdownInline(p.dryThunderstormRisk)}`);
      }
      const summary = bits.length > 0 ? bits.join('; ') : 'No risk';
      const meta = renderTimeMeta(p.validStart, p.validEnd, p.issuedAt, timeZone);
      lines.push(`- **${escapeMarkdownInline(p.period)}:** ${summary}${meta ? ` | ${meta}` : ''}`);
    }
  }

  if (result.extended) {
    lines.push('', `### Extended Outlooks (CPC 6–10 & 8–14 Day) — ${result.extended.status}`);
    for (const p of result.extended.periods) {
      const bits: string[] = [];
      if (p.temperature !== null) bits.push(`Temp: ${renderCpcSignal(p.temperature)}`);
      if (p.precipitation !== null) bits.push(`Precip: ${renderCpcSignal(p.precipitation)}`);
      if (p.startDate !== null && p.endDate !== null) {
        bits.push(
          `Valid: ${escapeMarkdownInline(p.startDate)} to ${escapeMarkdownInline(p.endDate)}`,
        );
      } else if (p.startDate !== null) {
        bits.push(`Start: ${escapeMarkdownInline(p.startDate)}`);
      } else if (p.endDate !== null) {
        bits.push(`End: ${escapeMarkdownInline(p.endDate)}`);
      }
      if (p.issuedDate !== null) bits.push(`Issued: ${escapeMarkdownInline(p.issuedDate)}`);
      lines.push(`- **${escapeMarkdownInline(p.period)}:** ${bits.join(' | ')}`);
    }
  }

  if (result.monthly) {
    lines.push('', `### Monthly Outlook (CPC) — ${result.monthly.status}`);
    const bits: string[] = [];
    if (result.monthly.validSeason !== null) {
      bits.push(`Period: ${escapeMarkdownInline(result.monthly.validSeason)}`);
    }
    if (result.monthly.temperature !== null) {
      bits.push(`Temp: ${renderCpcSignal(result.monthly.temperature)}`);
    }
    if (result.monthly.precipitation !== null) {
      bits.push(`Precip: ${renderCpcSignal(result.monthly.precipitation)}`);
    }
    if (result.monthly.issuedDate !== null) {
      bits.push(`Issued: ${escapeMarkdownInline(result.monthly.issuedDate)}`);
    }
    if (bits.length > 0) lines.push(`- ${bits.join(' | ')}`);
  }

  if (result.seasonal) {
    lines.push('', `### Seasonal Outlooks (CPC Leads 1–13) — ${result.seasonal.status}`);
    for (const l of result.seasonal.leads) {
      const bits: string[] = [];
      if (l.validSeason !== null) bits.push(escapeMarkdownInline(l.validSeason));
      if (l.temperature !== null) bits.push(`Temp: ${renderCpcSignal(l.temperature)}`);
      if (l.precipitation !== null) bits.push(`Precip: ${renderCpcSignal(l.precipitation)}`);
      if (l.issuedDate !== null) bits.push(`Issued: ${escapeMarkdownInline(l.issuedDate)}`);
      lines.push(`- **Lead ${l.lead}:** ${bits.join(' | ')}`);
    }
  }

  return lines.join('\n');
}

export const getPointOutlooksTool = tool('nws_get_point_outlooks', {
  description:
    'Get active national weather outlooks at a specific latitude and longitude from NOAA Map Services: SPC severe thunderstorm outlooks (Days 1–8), WPC excessive rainfall / flash flood risk (Days 1–5), WPC Winter Storm Severity Index overall and component impacts (Days 1–3 and Days 1–3 combined), SPC fire weather outlooks (Days 1–8), and CPC temperature and precipitation probability outlooks (6–10 day, 8–14 day, and optionally next-month monthly and 13-lead seasonal). Keeps four per-outlook states distinct: active risk, none (in CONUS coverage with zero hits), not_issued (outside product coverage — e.g., CONUS-only products in Alaska, Hawaii, territories, offshore, or outside the US), and unread (upstream failure). Omitting outlooks or passing [] queries the 5 default categories (all except monthly and seasonal). For full forecaster narratives explaining the reasoning behind severe storm or excessive rainfall risk areas, call nws_get_office_discussion with product_type "SWO" (office "DY1", "DY2", "DY3", or "D48") or "QPF" (office "ERD" or "HSD").',
  annotations: { readOnlyHint: true },
  inputAliases: COORDINATE_ALIASES,
  input: z.object({
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .describe('Latitude of the point in decimal degrees (-90 to 90).'),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .describe('Longitude of the point in decimal degrees (-180 to 180).'),
    outlooks: z
      .array(z.enum(OUTLOOK_CATEGORIES))
      .optional()
      .describe(
        'Outlook categories to query: "severe", "excessive_rain", "winter", "fire", "extended", "monthly", "seasonal". Omit or pass [] for the 5 default categories (all except monthly and seasonal); duplicates are deduplicated in canonical order.',
      ),
  }),
  output: outputSchema,
  enrichment: {
    requestedOutlooks: z
      .array(z.enum(OUTLOOK_CATEGORIES))
      .describe('Outlook categories queried in canonical order.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Discloses unread outlooks or sub-services on partial failure, CONUS coverage check failures, or UTC-only timestamps when NWS gave no time zone.',
      ),
  },
  enrichmentTrailer: {
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
    requestedOutlooks: {
      render: (cats) => `**Outlooks Queried:** ${cats?.map(escapeMarkdownInline).join(', ')}`,
    },
  },

  async handler(input, ctx) {
    const result = await getOutlookService().getPointOutlooks(
      input.latitude,
      input.longitude,
      input.outlooks,
      ctx,
    );
    ctx.enrich({ requestedOutlooks: [...result.requestedOutlooks] });

    const hasConusPeriods =
      (result.severe?.periods.length ?? 0) > 0 ||
      (result.excessiveRain?.periods.length ?? 0) > 0 ||
      (result.winter?.periods.length ?? 0) > 0 ||
      (result.fire?.periods.length ?? 0) > 0;
    const tzNotice =
      result.timeZone === null && hasConusPeriods
        ? 'NWS gave no time zone for this point, so SPC, WPC, and WSSI timestamps are in UTC only.'
        : undefined;
    const notice = composeNotice(...result.unreadNotices, tzNotice);
    if (notice) ctx.enrich.notice(notice);

    return {
      latitude: result.latitude,
      longitude: result.longitude,
      timeZone: result.timeZone,
      ...(result.severe && {
        severe: {
          status: result.severe.status,
          periods: result.severe.periods.map((p) => ({
            ...p,
            hazards: [...p.hazards],
          })),
        },
      }),
      ...(result.excessiveRain && {
        excessiveRain: {
          status: result.excessiveRain.status,
          periods: [...result.excessiveRain.periods],
        },
      }),
      ...(result.winter && {
        winter: {
          status: result.winter.status,
          periods: result.winter.periods.map((p) => ({
            ...p,
            components: [...p.components],
          })),
        },
      }),
      ...(result.fire && {
        fire: {
          status: result.fire.status,
          periods: [...result.fire.periods],
        },
      }),
      ...(result.extended && {
        extended: {
          status: result.extended.status,
          periods: [...result.extended.periods],
        },
      }),
      ...(result.monthly && { monthly: { ...result.monthly } }),
      ...(result.seasonal && {
        seasonal: {
          status: result.seasonal.status,
          leads: [...result.seasonal.leads],
        },
      }),
    };
  },

  format: (result) => [{ type: 'text', text: formatPointOutlooks(result) }],
});
