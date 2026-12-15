/**
 * @fileoverview Tests for nws_get_alert. Each case runs the real tool definition and
 * the real NWS service through `runToolContract` over a strict fetch fake, so the ID
 * guard, the 404 mapping, the shared alert parser, and both client surfaces are
 * exercised — nothing below the tool is mocked.
 * @module tests/tools/get-alert
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGED_OUT_ALERT_ID,
  CURRENT_ALERT_ID,
  capParametersAlertsResponse,
  currentAlertFeature,
  FLOOD_WARNING_POLYGON_ALERT_ID,
  floodWarningPolygonAlertFeature,
  invalidAlertProblem,
  KEEPALIVE_ALERT_ID,
  keepaliveAlertFeature,
  MULTI_POLYGON_ALERT_ID,
  multiPolygonAlertFeature,
  RED_FLAG_ALERT_ID,
  redFlagAlertFeature,
  SUPERSEDED_ALERT_ID,
  supersededAlertFeature,
  THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID,
  thunderstormWatchNullGeometryAlertFeature,
} from '../fixtures/nws-responses.js';

const API = 'https://api.weather.gov';

/** The recovery hint every alert_not_found failure carries. */
const RECOVERY =
  'Pass an id from nws_search_alerts, or a references[].identifier from an alert it returned, exactly as given; NWS no longer serves messages sent more than about 7 days ago.';

/** Every route answers each request with a fresh Response built from the body. */
function route(match: string, body: unknown, status = 200) {
  return {
    match,
    respond: () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/geo+json' },
      }),
  };
}

type Tools = typeof import('@/mcp-server/tools/definitions/index.js');
type ContractResult = Awaited<ReturnType<typeof runToolContract>>;
type AlertPayload = {
  alert: { id: string; messageType: string; sent: string; references: { identifier: string }[] };
};

/** Text of every content block, joined. */
function textOf(result: ContractResult): string {
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n');
}

describe('nws_get_alert', () => {
  let tools: Tools;
  let http: FetchMockHarness;

  beforeEach(async () => {
    vi.resetModules();
    const service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tools = await import('@/mcp-server/tools/definitions/index.js');

    // Strict: an unrouted URL rejects, so no test can reach live NWS.
    http = createFetchMock();
    http.install();
  });

  afterEach(() => {
    http.restore();
  });

  it('returns a current alert on both surfaces, field for field as nws_search_alerts does', async () => {
    http.route(
      route(`${API}/alerts/${CURRENT_ALERT_ID}`, currentAlertFeature),
      route(`${API}/alerts/active?status=actual`, { features: [currentAlertFeature] }),
    );

    const fetched = await runToolContract(tools.getAlertTool, { alert_id: CURRENT_ALERT_ID });
    const searched = await runToolContract(tools.searchAlertsTool, {});

    expect(fetched.isError).toBeFalsy();
    const { alert } = fetched.structuredContent as { alert: Record<string, unknown> };
    const [searchedAlert] = (searched.structuredContent as { alerts: Record<string, unknown>[] })
      .alerts;
    expect(alert).toEqual(searchedAlert);
    expect(Object.keys(alert).sort()).toEqual(
      Object.keys(tools.searchAlertsTool.output.shape.alerts.element.shape).sort(),
    );

    // content[] carries the same per-alert block the search renders, under its own heading.
    const text = textOf(fetched);
    const searchedText = textOf(searched);
    const blockStart = searchedText.indexOf(`### Freeze Warning\n_ID: ${CURRENT_ALERT_ID}_\n`);
    const blockEnd = searchedText.indexOf('\n\n---', blockStart);
    expect(blockStart).toBeGreaterThan(-1);
    expect(blockEnd).toBeGreaterThan(blockStart);
    expect(text).toBe(`## Alert Message\n\n${searchedText.slice(blockStart, blockEnd)}`);
    expect(text).toContain(`**Supersedes:** ${SUPERSEDED_ALERT_ID}`);
    expect(text).toContain('**Zones:** NDZ001 (forecast), NDZ002 (forecast), NDZ003 (forecast)');
    expect(text).toContain(
      '**Recommended Actions:**\n```text\nTake steps now to protect sensitive outdoor plants from the cold.\n```',
    );
    expect(text).toContain('Sub-freezing temperatures as low as 25 expected.');
  });

  it('fences the multi-line description and instruction on both tools, leaving structuredContent as sent (issue #71)', async () => {
    http.route(
      route(`${API}/alerts/${RED_FLAG_ALERT_ID}`, redFlagAlertFeature),
      route(`${API}/alerts/active?status=actual`, { features: [redFlagAlertFeature] }),
    );
    const { description, instruction } = redFlagAlertFeature.properties;

    for (const result of [
      await runToolContract(tools.getAlertTool, { alert_id: RED_FLAG_ALERT_ID }),
      await runToolContract(tools.searchAlertsTool, {}),
    ]) {
      expect(result.isError).toBeFalsy();
      const text = textOf(result);
      expect(text).toContain(
        `\n\n\`\`\`text\n${description}\n\`\`\`\n\n**Recommended Actions:**\n`,
      );
      expect(text).toContain(`**Recommended Actions:**\n\`\`\`text\n${instruction}\n\`\`\``);
      expect(text.match(/^```/gm)).toHaveLength(4);
      const structured = result.structuredContent as {
        alert?: { description: string; instruction: string };
        alerts?: { description: string; instruction: string }[];
      };
      const alert = structured.alert ?? structured.alerts![0]!;
      expect(alert.description).toBe(description);
      expect(alert.instruction).toBe(instruction);
    }
  });

  it('carries office, vtec, nwsHeadline, and hazard on both surfaces of both tools (issue #66)', async () => {
    http.route(
      route(`${API}/alerts/${RED_FLAG_ALERT_ID}`, redFlagAlertFeature),
      route(`${API}/alerts/active?status=actual`, capParametersAlertsResponse),
    );

    const fetched = await runToolContract(tools.getAlertTool, { alert_id: RED_FLAG_ALERT_ID });
    const searched = await runToolContract(tools.searchAlertsTool, {});

    expect(fetched.isError).toBeFalsy();
    expect((fetched.structuredContent as { alert: unknown }).alert).toMatchObject({
      office: 'BIS',
      vtec: ['/O.NEW.KBIS.FW.W.0019.261023T1800Z-261024T0200Z/'],
      nwsHeadline: 'RED FLAG WARNING IN EFFECT FROM NOON TO 8 PM MDT FRIDAY',
      hazard: null,
    });
    const fetchedText = textOf(fetched);
    expect(fetchedText).toContain('\n**Office:** BIS\n');
    expect(fetchedText).toContain('\n**VTEC:** /O.NEW.KBIS.FW.W.0019.261023T1800Z-261024T0200Z/\n');
    expect(fetchedText).toContain(
      '\n**NWS headline:** RED FLAG WARNING IN EFFECT FROM NOON TO 8 PM MDT FRIDAY\n',
    );
    expect(fetchedText).not.toContain('**Hazard tags:**');

    expect(searched.isError).toBeFalsy();
    const { alerts } = searched.structuredContent as {
      alerts: { office: string | null; hazard: Record<string, string> | null }[];
    };
    expect(alerts[0]!.hazard).toEqual({
      maxHailSize: 'Up to .75',
      maxWindGust: '60 MPH',
      hailThreat: 'RADAR INDICATED',
      windThreat: 'RADAR INDICATED',
      tornadoDetection: 'POSSIBLE',
      eventMotionDescription: '2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1',
    });
    expect(alerts.map((alert) => alert.office)).toEqual([
      'LOX',
      'RIW',
      'AFC',
      'GUM',
      'SJU',
      null,
      null,
    ]);
    const searchedText = textOf(searched);
    expect(searchedText).toContain(
      '\n**Hazard tags:** maxHailSize: Up to .75; maxWindGust: 60 MPH; hailThreat: RADAR INDICATED; windThreat: RADAR INDICATED; tornadoDetection: POSSIBLE; eventMotionDescription: 2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1\n',
    );
    // Every non-null office reaches content[]; a null one renders no line.
    expect(searchedText.match(/^\*\*Office:\*\* .+$/gm)).toEqual([
      '**Office:** LOX',
      '**Office:** RIW',
      '**Office:** AFC',
      '**Office:** GUM',
      '**Office:** SJU',
    ]);
  });

  it('walks a revision chain one call per message, references[0] first', async () => {
    const olderId = 'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.001.2';
    http.route(
      route(`${API}/alerts/${CURRENT_ALERT_ID}`, currentAlertFeature),
      route(`${API}/alerts/${SUPERSEDED_ALERT_ID}`, supersededAlertFeature),
      route(`${API}/alerts/${olderId}`, invalidAlertProblem, 404),
    );

    const current = await runToolContract(tools.getAlertTool, { alert_id: CURRENT_ALERT_ID });
    const firstHop = (current.structuredContent as AlertPayload).alert.references[0]!.identifier;
    expect(firstHop).toBe(SUPERSEDED_ALERT_ID);

    const superseded = await runToolContract(tools.getAlertTool, { alert_id: firstHop });
    expect(superseded.isError).toBeFalsy();
    const prior = (superseded.structuredContent as AlertPayload).alert;
    expect(prior).toMatchObject({
      id: SUPERSEDED_ALERT_ID,
      messageType: 'Update',
      sent: '2026-10-16T01:14:00-05:00',
    });
    expect(prior.references.map((r) => r.identifier)).toEqual([
      olderId,
      'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.002.1',
    ]);
    expect(textOf(superseded)).toMatch(
      /\*\*Message sent:\*\* Fri, Oct 16.* 1:14\sAM CDT \(2026-10-16T01:14:00-05:00\) \|/,
    );

    // The chain ends where NWS retention does.
    const aged = await runToolContract(tools.getAlertTool, {
      alert_id: prior.references[0]!.identifier,
    });
    expect(aged.isError).toBe(true);
    expect(
      (aged.structuredContent as { error: { data?: { reason?: string } } }).error.data?.reason,
    ).toBe('alert_not_found');

    expect(http.calls.map((c) => c.request.url)).toEqual([
      `${API}/alerts/${CURRENT_ALERT_ID}`,
      `${API}/alerts/${SUPERSEDED_ALERT_ID}`,
      `${API}/alerts/${olderId}`,
    ]);
  });

  it('fails a well-formed ID NWS answers with 404 as alert_not_found with the declared recovery', async () => {
    http.route(route(`${API}/alerts/${AGED_OUT_ALERT_ID}`, invalidAlertProblem, 404));

    const result = await runToolContract(tools.getAlertTool, { alert_id: AGED_OUT_ALERT_ID });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data?: { reason?: string; recovery?: { hint?: string } };
      };
    };
    const message = `NWS has no alert "${AGED_OUT_ALERT_ID}": the ID does not exist, or the message is past the ~7 days NWS keeps alerts.`;
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data?.reason).toBe('alert_not_found');
    expect(error.data?.recovery?.hint).toBe(RECOVERY);
    expect(error.message).toBe(message);
    const text = textOf(result);
    expect(text).toContain(message.replace('~7', '\\~7'));
    expect(text).toContain(`Recovery: ${RECOVERY.replace('[]', '\\[\\]')}`);
    expect(http.calls).toHaveLength(1);
  });

  it.each([
    '',
    '   ',
    '../alerts/active',
    `${API}/alerts/${CURRENT_ALERT_ID}`,
    CURRENT_ALERT_ID.toUpperCase(),
  ])('fails %j as alert_not_found before any request', async (alertId) => {
    const result = await runToolContract(tools.getAlertTool, { alert_id: alertId });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data?: { reason?: string; recovery?: { hint?: string } };
      };
    };
    const message =
      'alert_id is not an NWS alert ID. NWS alert IDs read "urn:oid:2.49.0.1.840.0." followed by a 40-character lowercase hex hash, a 3-digit segment, and a version (e.g., "urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1").';
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data?.reason).toBe('alert_not_found');
    expect(error.data?.recovery?.hint).toBe(RECOVERY);
    expect(error.message).toBe(message);
    expect(textOf(result)).toContain(message);
    expect(http.calls).toHaveLength(0);
  });

  it('requests an ID padded with whitespace trimmed', async () => {
    http.route(route(`${API}/alerts/${CURRENT_ALERT_ID}`, currentAlertFeature));

    const result = await runToolContract(tools.getAlertTool, {
      alert_id: `  ${CURRENT_ALERT_ID}\n`,
    });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as AlertPayload).alert.id).toBe(CURRENT_ALERT_ID);
    expect(http.calls.map((c) => c.request.url)).toEqual([`${API}/alerts/${CURRENT_ALERT_ID}`]);
  });

  it('renders a sparse heartbeat message without inventing absent fields', async () => {
    http.route(route(`${API}/alerts/${KEEPALIVE_ALERT_ID}`, keepaliveAlertFeature));

    const result = await runToolContract(tools.getAlertTool, { alert_id: KEEPALIVE_ALERT_ID });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { alert: Record<string, unknown> }).alert).toMatchObject({
      headline: null,
      onset: null,
      ends: null,
      references: [],
      status: 'Test',
    });
    const text = textOf(result);
    expect(text).toContain('### Test Message');
    expect(text).toContain('**Message type:** Alert | **Status:** Test');
    expect(text).toContain('**Zones:** MDC031 (county)');
    expect(text).not.toContain('**Hazard onset:**');
    expect(text).not.toContain('**Hazard ends:**');
    expect(text).not.toContain('**Supersedes:**');
    expect(text).not.toContain('null');
  });

  describe('alert times in the text (issue #99)', () => {
    type Times = {
      sent: string;
      effective: string;
      onset: string | null;
      ends: string | null;
      expires: string | null;
      references: { sent: string }[];
    };

    /** The one alert `feature` holds and the text it renders to, from each alert tool. */
    async function onBothTools(feature: { properties: { id: string; status: string } }) {
      const { id, status } = feature.properties;
      http.route(
        route(`${API}/alerts/${id}`, feature),
        route(`${API}/alerts/active?status=${status.toLowerCase()}`, { features: [feature] }),
      );
      const fetched = await runToolContract(tools.getAlertTool, { alert_id: id });
      const searched = await runToolContract(tools.searchAlertsTool, {
        status: status as 'Actual' | 'Test',
      });
      return [
        {
          alert: (fetched.structuredContent as { alert: Times }).alert,
          text: textOf(fetched),
        },
        {
          alert: (searched.structuredContent as { alerts: Times[] }).alerts[0]!,
          text: textOf(searched),
        },
      ];
    }

    it('carries a heartbeat’s sent and effective to the second, after the local time', async () => {
      for (const { alert, text } of await onBothTools(keepaliveAlertFeature)) {
        expect(alert.sent).toBe('2026-10-16T13:35:14+00:00');
        // ICU joins the date and time with ", " on Node and " at " on Bun.
        expect(text).toMatch(
          /^\*\*Message sent:\*\* Fri, Oct 16(,| at) 9:35\sAM EDT \(2026-10-16T13:35:14\+00:00\) \| \*\*Message effective:\*\* Fri, Oct 16(,| at) 9:35\sAM EDT \(2026-10-16T13:35:14\+00:00\)$/m,
        );
        expect(text).toMatch(
          /^\*\*Message valid until:\*\* Fri, Oct 16(,| at) 9:45\sAM EDT \(2026-10-16T13:45:14\+00:00\)$/m,
        );
      }
    });

    it('carries every time of an alert, each superseded message’s included', async () => {
      for (const { alert, text } of await onBothTools(currentAlertFeature)) {
        expect(alert.references.length).toBeGreaterThan(0);
        for (const [label, value] of [
          ['**Hazard onset:**', alert.onset],
          ['**Hazard ends:**', alert.ends],
          ['**Message valid until:**', alert.expires],
          ['**Message sent:**', alert.sent],
          ['**Message effective:**', alert.effective],
          ...alert.references.map((prior) => ['(sent', prior.sent] as const),
        ] as const) {
          expect(value).toEqual(expect.any(String));
          const labelled = text.slice(text.indexOf(label)).split('\n', 1)[0];
          expect(labelled).toContain(` (${value})`);
        }
      }
    });

    it('renders a time NWS sent with markup in it as literal text, escaped once', async () => {
      // `Date` ignores parenthesized text, so this parses as an ordinary date.
      const hostile = '2026-12-15 (x [a](b) <i>)';
      const literal = '(2026-12-15 (x \\[a\\](b) \\<i>))';
      const { properties } = currentAlertFeature;
      const feature = {
        ...currentAlertFeature,
        properties: {
          ...properties,
          // `sent` is the one time held to ISO 8601 before an alert is served.
          onset: hostile,
          ends: hostile,
          expires: hostile,
          effective: hostile,
          references: [{ ...properties.references[0], sent: hostile }],
        },
      };

      for (const { alert, text } of await onBothTools(feature)) {
        expect(alert).toMatchObject({ effective: hostile, references: [{ sent: hostile }] });
        expect(text.split(literal)).toHaveLength(6);
        expect(text).not.toContain('[a](b)');
        expect(text).not.toContain(' <i>');
      }
    });
  });

  it('names nws_get_alert on the search tool’s id and references fields', () => {
    const alertShape = tools.searchAlertsTool.output.shape.alerts.element.shape;

    expect(alertShape.id.description).toContain('nws_get_alert');
    expect(alertShape.references.description).toContain('nws_get_alert');
    expect(alertShape.references.element.shape.identifier.description).toContain('nws_get_alert');
  });

  it('returns identical polygon geometry on structuredContent and content[] across nws_get_alert and nws_search_alerts (active + windowed) (issue #95)', async () => {
    const polygonJson = JSON.stringify(floodWarningPolygonAlertFeature.geometry);
    const multiPolygonJson = JSON.stringify(multiPolygonAlertFeature.geometry);
    http.route(
      route(`${API}/alerts/${FLOOD_WARNING_POLYGON_ALERT_ID}`, floodWarningPolygonAlertFeature),
      route(
        `${API}/alerts/${THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID}`,
        thunderstormWatchNullGeometryAlertFeature,
      ),
      route(`${API}/alerts/${MULTI_POLYGON_ALERT_ID}`, multiPolygonAlertFeature),
      route(`${API}/alerts/active?status=actual`, {
        features: [
          floodWarningPolygonAlertFeature,
          multiPolygonAlertFeature,
          thunderstormWatchNullGeometryAlertFeature,
        ],
      }),
      {
        match: (request: Request) => new URL(request.url).pathname === '/alerts',
        respond: () =>
          new Response(
            JSON.stringify({
              features: [
                floodWarningPolygonAlertFeature,
                thunderstormWatchNullGeometryAlertFeature,
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/geo+json' } },
          ),
      },
    );

    const fetchedPoly = await runToolContract(tools.getAlertTool, {
      alert_id: FLOOD_WARNING_POLYGON_ALERT_ID,
    });
    const fetchedMulti = await runToolContract(tools.getAlertTool, {
      alert_id: MULTI_POLYGON_ALERT_ID,
    });
    const fetchedNull = await runToolContract(tools.getAlertTool, {
      alert_id: THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID,
    });
    const active = await runToolContract(tools.searchAlertsTool, {});
    const windowed = await runToolContract(tools.searchAlertsTool, {
      start: '2026-12-12T00:00:00Z',
      end: '2026-12-14T00:00:00Z',
    });

    expect(fetchedPoly.isError).toBeFalsy();
    expect(fetchedMulti.isError).toBeFalsy();
    expect(fetchedNull.isError).toBeFalsy();
    expect(active.isError).toBeFalsy();
    expect(windowed.isError).toBeFalsy();

    const polyAlert = (fetchedPoly.structuredContent as { alert: { geometry: unknown } }).alert;
    const multiAlert = (fetchedMulti.structuredContent as { alert: { geometry: unknown } }).alert;
    const nullAlert = (fetchedNull.structuredContent as { alert: { geometry: unknown } }).alert;
    const activeAlerts = (active.structuredContent as { alerts: { geometry: unknown }[] }).alerts;
    const windowedAlerts = (windowed.structuredContent as { alerts: { geometry: unknown }[] })
      .alerts;

    expect(polyAlert.geometry).toEqual(floodWarningPolygonAlertFeature.geometry);
    expect(multiAlert.geometry).toEqual(multiPolygonAlertFeature.geometry);
    expect(nullAlert.geometry).toBeNull();
    expect(activeAlerts.map((a) => a.geometry)).toEqual([
      floodWarningPolygonAlertFeature.geometry,
      multiPolygonAlertFeature.geometry,
      null,
    ]);
    expect(windowedAlerts.map((a) => a.geometry)).toEqual([
      floodWarningPolygonAlertFeature.geometry,
      null,
    ]);

    const polyText = textOf(fetchedPoly);
    expect(polyText).toContain(`\n**Geometry:** \`${polygonJson}\`\n`);
    expect(polyText.indexOf('**Geometry:**')).toBeLessThan(polyText.indexOf('\n\n```text\n'));
    // Description and instruction remain the only two fenced code blocks (4 fences).
    expect(polyText.match(/^```/gm)).toHaveLength(4);

    expect(textOf(fetchedMulti)).toContain(`\n**Geometry:** \`${multiPolygonJson}\`\n`);
    expect(textOf(fetchedNull)).not.toContain('**Geometry:**');

    const activeText = textOf(active);
    expect(activeText).toContain(`\n**Geometry:** \`${polygonJson}\`\n`);
    expect(activeText).toContain(`\n**Geometry:** \`${multiPolygonJson}\`\n`);
    expect(activeText.match(/^\*\*Geometry:\*\*/gm)).toHaveLength(2);

    const windowedText = textOf(windowed);
    expect(windowedText).toContain(`\n**Geometry:** \`${polygonJson}\`\n`);
    expect(windowedText.match(/^\*\*Geometry:\*\*/gm)).toHaveLength(1);
  });
});
