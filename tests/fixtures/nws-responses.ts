/**
 * @fileoverview Shared NWS API response fixtures for tests.
 * @module tests/fixtures/nws-responses
 */

/** Mock /points/{lat},{lon} response */
export const pointsResponse = {
  properties: {
    gridId: 'SEW',
    gridX: 125,
    gridY: 68,
    forecast: 'https://api.weather.gov/gridpoints/SEW/125,68/forecast',
    forecastHourly: 'https://api.weather.gov/gridpoints/SEW/125,68/forecast/hourly',
    observationStations: 'https://api.weather.gov/gridpoints/SEW/125,68/stations',
    relativeLocation: {
      properties: {
        city: 'Seattle',
        state: 'WA',
      },
    },
    timeZone: 'America/Los_Angeles',
    forecastZone: 'https://api.weather.gov/zones/forecast/WAZ558',
    county: 'https://api.weather.gov/zones/county/WAC033',
  },
};

/** Mock forecast response */
export const forecastResponse = {
  properties: {
    generatedAt: '2026-04-03T12:00:00Z',
    updateTime: '2026-04-03T12:00:00Z',
    periods: [
      {
        number: 1,
        name: 'Today',
        startTime: '2026-04-03T06:00:00-07:00',
        endTime: '2026-04-03T18:00:00-07:00',
        isDaytime: true,
        temperature: 62,
        temperatureUnit: 'F',
        windSpeed: '10 mph',
        windDirection: 'NW',
        shortForecast: 'Mostly Sunny',
        detailedForecast: 'Mostly sunny, with a high near 62. Northwest wind around 10 mph.',
        probabilityOfPrecipitation: { value: 10, unitCode: 'wmoUnit:percent' },
        dewpoint: { value: 8.5, unitCode: 'wmoUnit:degC' },
        relativeHumidity: { value: 55, unitCode: 'wmoUnit:percent' },
      },
      {
        number: 2,
        name: 'Tonight',
        startTime: '2026-04-03T18:00:00-07:00',
        endTime: '2026-04-04T06:00:00-07:00',
        isDaytime: false,
        temperature: 45,
        temperatureUnit: 'F',
        windSpeed: '5 mph',
        windDirection: 'S',
        shortForecast: 'Partly Cloudy',
        detailedForecast: 'Partly cloudy, with a low around 45.',
        probabilityOfPrecipitation: { value: 5, unitCode: 'wmoUnit:percent' },
        dewpoint: { value: 6.0, unitCode: 'wmoUnit:degC' },
        relativeHumidity: { value: 70, unitCode: 'wmoUnit:percent' },
      },
    ],
  },
};

/**
 * `/points/46.8529,-121.7604` (Mount Rainier summit) as NWS answered it on 2026-11-27:
 * the nearest named place is Ashford, WA, 19,919 m from the point on a bearing of 60°
 * from Ashford.
 */
export const rainierPointsResponse = {
  properties: {
    gridId: 'SEW',
    gridX: 136,
    gridY: 29,
    forecast: 'https://api.weather.gov/gridpoints/SEW/136,29/forecast',
    forecastHourly: 'https://api.weather.gov/gridpoints/SEW/136,29/forecast/hourly',
    forecastGridData: 'https://api.weather.gov/gridpoints/SEW/136,29',
    observationStations: 'https://api.weather.gov/gridpoints/SEW/136,29/stations',
    relativeLocation: {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-122.015472, 46.754853] },
      properties: {
        city: 'Ashford',
        state: 'WA',
        distance: { unitCode: 'wmoUnit:m', value: 19918.973839194 },
        bearing: { unitCode: 'wmoUnit:degree_(angle)', value: 60 },
      },
    },
    timeZone: 'America/Los_Angeles',
    forecastZone: 'https://api.weather.gov/zones/forecast/WAZ304',
    county: 'https://api.weather.gov/zones/county/WAC053',
  },
};

/**
 * The Rainier grid's 7-day forecast (`/gridpoints/SEW/136,29/forecast`), captured
 * 2026-11-27T23:51Z, trimmed to its first four periods.
 */
export const rainierDailyForecastResponse = {
  properties: {
    generatedAt: '2026-11-27T23:51:00+00:00',
    updateTime: '2026-11-27T23:05:58+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 3889.8576 },
    periods: [
      {
        number: 1,
        name: 'This Afternoon',
        startTime: '2026-11-27T15:00:00-08:00',
        endTime: '2026-11-27T18:00:00-08:00',
        isDaytime: true,
        temperature: 12,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 81 },
        windSpeed: '6 mph',
        windDirection: 'WNW',
        shortForecast: 'Snow',
        detailedForecast:
          'Snow. Mostly cloudy. High near 12, with temperatures falling to around 7 in the afternoon. Wind chill values as low as -3. West northwest wind around 6 mph. Chance of precipitation is 80%. New snow accumulation of 3 to 7 inches possible.',
      },
      {
        number: 2,
        name: 'Tonight',
        startTime: '2026-11-27T18:00:00-08:00',
        endTime: '2026-11-28T06:00:00-08:00',
        isDaytime: false,
        temperature: 0,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 33 },
        windSpeed: '8 to 15 mph',
        windDirection: 'NW',
        shortForecast: 'Chance Light Snow then Partly Cloudy',
        detailedForecast:
          'A chance of snow before 7pm. Partly cloudy, with a low around 0. Wind chill values as low as -18. Northwest wind 8 to 15 mph. Chance of precipitation is 30%. New snow accumulation of less than half an inch possible.',
      },
      {
        number: 3,
        name: 'Saturday',
        startTime: '2026-11-28T06:00:00-08:00',
        endTime: '2026-11-28T18:00:00-08:00',
        isDaytime: true,
        temperature: 15,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 1 },
        windSpeed: '5 to 16 mph',
        windDirection: 'W',
        shortForecast: 'Partly Sunny',
        detailedForecast:
          'Partly sunny. High near 15, with temperatures falling to around 9 in the afternoon. Wind chill values as low as -19. West wind 5 to 16 mph, with gusts as high as 25 mph.',
      },
      {
        number: 4,
        name: 'Saturday Night',
        startTime: '2026-11-28T18:00:00-08:00',
        endTime: '2026-11-29T06:00:00-08:00',
        isDaytime: false,
        temperature: 7,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 41 },
        windSpeed: '14 to 22 mph',
        windDirection: 'SSE',
        shortForecast: 'Chance Light Snow',
        detailedForecast:
          'A chance of snow after 10pm. Cloudy, with a low around 7. Wind chill values as low as -12. South southeast wind 14 to 22 mph, with gusts as high as 31 mph. Chance of precipitation is 40%. New snow accumulation of less than half an inch possible.',
      },
    ],
  },
};

/**
 * The Rainier grid's hourly forecast, captured 2026-11-28T01:37Z, trimmed to its first
 * eight periods (01:00Z–09:00Z on 2026-11-28).
 */
export const rainierHourlyForecastResponse = {
  properties: {
    generatedAt: '2026-11-28T01:37:25+00:00',
    updateTime: '2026-11-27T23:05:58+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 3889.8576 },
    periods: (
      [
        ['2026-11-27T17:00:00-08:00', 7, '6 mph', 'WNW', 'Light Snow Likely'],
        ['2026-11-27T18:00:00-08:00', 7, '8 mph', 'WNW', 'Chance Light Snow'],
        ['2026-11-27T19:00:00-08:00', 7, '9 mph', 'NW', 'Mostly Cloudy'],
        ['2026-11-27T20:00:00-08:00', 6, '9 mph', 'NW', 'Partly Cloudy'],
        ['2026-11-27T21:00:00-08:00', 6, '10 mph', 'NW', 'Partly Cloudy'],
        ['2026-11-27T22:00:00-08:00', 5, '10 mph', 'NW', 'Partly Cloudy'],
        ['2026-11-27T23:00:00-08:00', 4, '12 mph', 'NNW', 'Mostly Clear'],
        ['2026-11-28T00:00:00-08:00', 3, '12 mph', 'NW', 'Mostly Clear'],
      ] as const
    ).map(([startTime, temperature, windSpeed, windDirection, shortForecast], index, all) => ({
      number: index + 1,
      name: '',
      startTime,
      endTime: all[index + 1]?.[0] ?? '2026-11-28T01:00:00-08:00',
      isDaytime: false,
      temperature,
      temperatureUnit: 'F',
      probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 0 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -20 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 68 },
      windSpeed,
      windDirection,
      shortForecast,
      detailedForecast: '',
    })),
  },
};

/**
 * The Rainier grid (`/gridpoints/SEW/136,29`), captured 2026-11-27, trimmed to its
 * windGust intervals starting before 2026-11-29T04:00Z and the first few intervals of
 * each amount layer. Interval lengths vary (PT1H to PT5H) as NWS sends them.
 */
export const rainierGridResponse = {
  properties: {
    updateTime: '2026-11-27T23:05:58+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 3889.8576 },
    windGust: {
      uom: 'wmoUnit:km_h-1',
      values: [
        { validTime: '2026-11-27T17:00:00+00:00/PT1H', value: 27.78 },
        { validTime: '2026-11-27T18:00:00+00:00/PT1H', value: 18.52 },
        { validTime: '2026-11-27T19:00:00+00:00/PT1H', value: 12.964 },
        { validTime: '2026-11-27T20:00:00+00:00/PT1H', value: 11.112 },
        { validTime: '2026-11-27T21:00:00+00:00/PT1H', value: 9.26 },
        { validTime: '2026-11-27T22:00:00+00:00/PT1H', value: 11.112 },
        { validTime: '2026-11-27T23:00:00+00:00/PT1H', value: 12.964 },
        { validTime: '2026-11-28T00:00:00+00:00/PT1H', value: 14.816 },
        { validTime: '2026-11-28T01:00:00+00:00/PT1H', value: 18.52 },
        { validTime: '2026-11-28T02:00:00+00:00/PT1H', value: 20.372 },
        { validTime: '2026-11-28T03:00:00+00:00/PT3H', value: 24.076 },
        { validTime: '2026-11-28T06:00:00+00:00/PT1H', value: 27.78 },
        { validTime: '2026-11-28T07:00:00+00:00/PT1H', value: 25.928 },
        { validTime: '2026-11-28T08:00:00+00:00/PT5H', value: 27.78 },
        { validTime: '2026-11-28T13:00:00+00:00/PT2H', value: 29.632 },
        { validTime: '2026-11-28T15:00:00+00:00/PT1H', value: 31.484 },
        { validTime: '2026-11-28T16:00:00+00:00/PT1H', value: 27.78 },
        { validTime: '2026-11-28T17:00:00+00:00/PT1H', value: 24.076 },
        { validTime: '2026-11-28T18:00:00+00:00/PT1H', value: 16.668 },
        { validTime: '2026-11-28T19:00:00+00:00/PT1H', value: 14.816 },
        { validTime: '2026-11-28T20:00:00+00:00/PT2H', value: 12.964 },
        { validTime: '2026-11-28T22:00:00+00:00/PT1H', value: 14.816 },
        { validTime: '2026-11-28T23:00:00+00:00/PT1H', value: 16.668 },
        { validTime: '2026-11-29T00:00:00+00:00/PT3H', value: 40.744 },
        { validTime: '2026-11-29T03:00:00+00:00/PT3H', value: 50.004 },
      ],
    },
    quantitativePrecipitation: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-11-27T17:00:00+00:00/PT1H', value: 0 },
        { validTime: '2026-11-27T18:00:00+00:00/PT6H', value: 7.112 },
        { validTime: '2026-11-28T00:00:00+00:00/PT6H', value: 0.254 },
      ],
    },
    snowfallAmount: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-11-27T17:00:00+00:00/PT1H', value: 2.54 },
        { validTime: '2026-11-27T18:00:00+00:00/PT6H', value: 116.84 },
      ],
    },
    iceAccumulation: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-11-27T17:00:00+00:00/PT1H', value: 0 },
        { validTime: '2026-11-27T18:00:00+00:00/PT6H', value: 0 },
      ],
    },
  },
};

/**
 * Captured live Seattle (`SEW/125,68`, 2026-12-13) daily forecast trimmed to Monday and
 * Tuesday, whose 12-hour periods straddle multiple `skyCover` and `windGust` intervals.
 */
export const seattleSkyCoverDailyResponse = {
  properties: {
    generatedAt: '2026-12-13T18:34:55+00:00',
    updateTime: '2026-12-13T18:26:09+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 73.152 },
    periods: [
      {
        number: 3,
        name: 'Monday',
        startTime: '2026-12-14T06:00:00-08:00',
        endTime: '2026-12-14T18:00:00-08:00',
        isDaytime: true,
        temperature: 52,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 100 },
        windSpeed: '14 mph',
        windDirection: 'S',
        shortForecast: 'Light Rain',
        detailedForecast:
          'Rain. Cloudy, with a high near 52. South wind around 14 mph, with gusts as high as 25 mph. Chance of precipitation is 100%.',
      },
      {
        number: 5,
        name: 'Tuesday',
        startTime: '2026-12-15T06:00:00-08:00',
        endTime: '2026-12-15T18:00:00-08:00',
        isDaytime: true,
        temperature: 49,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 10 },
        windSpeed: '2 to 7 mph',
        windDirection: 'SSW',
        shortForecast: 'Mostly Sunny',
        detailedForecast: 'Mostly sunny, with a high near 49. South southwest wind 2 to 7 mph.',
      },
    ],
  },
};

/**
 * Captured live Seattle (`SEW/125,68`, 2026-12-13) hourly forecast trimmed to its first
 * three hours (11:00–14:00 PST, i.e. 19:00Z–22:00Z).
 */
export const seattleSkyCoverHourlyResponse = {
  properties: {
    generatedAt: '2026-12-13T19:31:38+00:00',
    updateTime: '2026-12-13T18:26:09+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 73.152 },
    periods: [
      {
        number: 1,
        name: '',
        startTime: '2026-12-13T11:00:00-08:00',
        endTime: '2026-12-13T12:00:00-08:00',
        isDaytime: true,
        temperature: 47,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 56 },
        dewpoint: { unitCode: 'wmoUnit:degC', value: 7.222222222222222 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 94 },
        windSpeed: '6 mph',
        windDirection: 'S',
        shortForecast: 'Light Rain Likely',
        detailedForecast: '',
      },
      {
        number: 2,
        name: '',
        startTime: '2026-12-13T12:00:00-08:00',
        endTime: '2026-12-13T13:00:00-08:00',
        isDaytime: true,
        temperature: 47,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 78 },
        dewpoint: { unitCode: 'wmoUnit:degC', value: 7.222222222222222 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 94 },
        windSpeed: '5 mph',
        windDirection: 'S',
        shortForecast: 'Light Rain',
        detailedForecast: '',
      },
      {
        number: 3,
        name: '',
        startTime: '2026-12-13T13:00:00-08:00',
        endTime: '2026-12-13T14:00:00-08:00',
        isDaytime: true,
        temperature: 47,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 83 },
        dewpoint: { unitCode: 'wmoUnit:degC', value: 7.777777777777778 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 95 },
        windSpeed: '5 mph',
        windDirection: 'S',
        shortForecast: 'Light Rain',
        detailedForecast: '',
      },
    ],
  },
};

/**
 * Captured live Seattle grid (`/gridpoints/SEW/125,68`, 2026-12-13), trimmed to the
 * `skyCover`, `windGust`, and precipitation amount intervals covering
 * `seattleSkyCoverHourlyResponse` and `seattleSkyCoverDailyResponse`.
 */
export const seattleSkyCoverGridResponse = {
  properties: {
    updateTime: '2026-12-13T18:26:09+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 73.152 },
    skyCover: {
      uom: 'wmoUnit:percent',
      values: [
        { validTime: '2026-12-13T18:00:00+00:00/PT1H', value: 91 },
        { validTime: '2026-12-13T19:00:00+00:00/PT1H', value: 90 },
        { validTime: '2026-12-13T20:00:00+00:00/PT1H', value: 88 },
        { validTime: '2026-12-13T21:00:00+00:00/PT1H', value: 89 },
        { validTime: '2026-12-14T11:00:00+00:00/PT1H', value: 91 },
        { validTime: '2026-12-14T12:00:00+00:00/PT3H', value: 92 },
        { validTime: '2026-12-14T15:00:00+00:00/PT3H', value: 93 },
        { validTime: '2026-12-14T18:00:00+00:00/PT3H', value: 94 },
        { validTime: '2026-12-14T21:00:00+00:00/PT3H', value: 90 },
        { validTime: '2026-12-15T00:00:00+00:00/PT6H', value: 100 },
        { validTime: '2026-12-15T06:00:00+00:00/PT6H', value: 81 },
        { validTime: '2026-12-15T12:00:00+00:00/PT3H', value: 56 },
        { validTime: '2026-12-15T15:00:00+00:00/PT3H', value: 35 },
        { validTime: '2026-12-15T18:00:00+00:00/PT3H', value: 24 },
        { validTime: '2026-12-15T21:00:00+00:00/PT3H', value: 26 },
        { validTime: '2026-12-16T00:00:00+00:00/PT3H', value: 30 },
      ],
    },
    windGust: {
      uom: 'wmoUnit:km_h-1',
      values: [
        { validTime: '2026-12-13T18:00:00+00:00/PT1H', value: 14.816 },
        { validTime: '2026-12-13T19:00:00+00:00/PT1H', value: 16.668 },
        { validTime: '2026-12-13T20:00:00+00:00/PT1H', value: 14.816 },
        { validTime: '2026-12-13T21:00:00+00:00/PT2H', value: 12.964 },
        { validTime: '2026-12-14T12:00:00+00:00/PT9H', value: 35.188 },
        { validTime: '2026-12-14T21:00:00+00:00/PT3H', value: 37.04 },
        { validTime: '2026-12-15T00:00:00+00:00/PT3H', value: 40.744 },
        { validTime: '2026-12-15T12:00:00+00:00/PT3H', value: 18.52 },
        { validTime: '2026-12-15T15:00:00+00:00/PT3H', value: 16.668 },
        { validTime: '2026-12-15T18:00:00+00:00/PT3H', value: 18.52 },
        { validTime: '2026-12-15T21:00:00+00:00/PT3H', value: 11.112 },
        { validTime: '2026-12-16T00:00:00+00:00/PT3H', value: 7.408 },
      ],
    },
    quantitativePrecipitation: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-12-13T12:00:00+00:00/PT6H', value: 0.254 },
        { validTime: '2026-12-13T18:00:00+00:00/PT6H', value: 3.302 },
        { validTime: '2026-12-14T00:00:00+00:00/PT6H', value: 0.254 },
      ],
    },
    snowfallAmount: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-12-13T12:00:00+00:00/PT6H', value: 0 },
        { validTime: '2026-12-13T18:00:00+00:00/PT6H', value: 0 },
      ],
    },
    iceAccumulation: {
      uom: 'wmoUnit:mm',
      values: [
        { validTime: '2026-12-13T12:00:00+00:00/PT6H', value: 0 },
        { validTime: '2026-12-13T18:00:00+00:00/PT6H', value: 0 },
      ],
    },
  },
};

/**
 * Seattle's `/points` with the `relativeLocation` distance and bearing NWS sends for a
 * point inside the named place (captured 2026-11-27): both 0.
 */
export const seattleInsideCityPointsResponse = {
  properties: {
    ...pointsResponse.properties,
    relativeLocation: {
      properties: {
        city: 'Seattle',
        state: 'WA',
        distance: { unitCode: 'wmoUnit:m', value: 0 },
        bearing: { unitCode: 'wmoUnit:degree_(angle)', value: 0 },
      },
    },
  },
};

/** Mock /alerts/active response — an original issuance with no prior references. */
export const alertsResponse = {
  features: [
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.abc123',
        event: 'Wind Advisory',
        headline: 'Wind Advisory issued April 3 at 6:00AM PDT',
        description: 'Strong winds expected with gusts up to 50 mph.',
        instruction: 'Secure outdoor objects. Use caution while driving.',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'King County; Snohomish County',
        sent: '2026-04-03T06:00:00-07:00',
        effective: '2026-04-03T06:00:00-07:00',
        onset: '2026-04-03T12:00:00-07:00',
        ends: '2026-04-03T18:00:00-07:00',
        expires: '2026-04-04T00:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Seattle WA',
        affectedZones: ['https://api.weather.gov/zones/forecast/WAZ558'],
      },
    },
  ],
};

/**
 * Mock /alerts/active response carrying the upstream duplication NWS emits: the
 * same alert repeated byte-for-byte within one fetch (identical `id`, `sent`,
 * `event`, and `areaDesc`), interleaved with a distinct alert so tests can also
 * pin that collapsing the copies preserves first-occurrence order.
 */
export const duplicateAlertsResponse = {
  features: [
    {
      properties: {
        id: 'urn:oid:duplicated-air-quality',
        event: 'Air Quality Alert',
        headline: 'Air Quality Alert in effect',
        description: 'Smoke has degraded air quality.',
        instruction: 'Limit outdoor exertion.',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Central Washington',
        sent: '2026-04-03T08:00:00-07:00',
        effective: '2026-04-03T08:00:00-07:00',
        onset: '2026-04-03T08:00:00-07:00',
        ends: '2026-04-04T08:00:00-07:00',
        expires: '2026-04-03T20:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Pendleton OR',
        affectedZones: ['https://api.weather.gov/zones/forecast/WAZ027'],
      },
    },
    {
      properties: {
        id: 'urn:oid:distinct-wind-advisory',
        event: 'Wind Advisory',
        headline: 'Wind Advisory in effect',
        description: 'Strong winds expected.',
        instruction: 'Secure outdoor objects.',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'King County',
        sent: '2026-04-03T06:00:00-07:00',
        effective: '2026-04-03T06:00:00-07:00',
        onset: '2026-04-03T12:00:00-07:00',
        ends: '2026-04-03T18:00:00-07:00',
        expires: '2026-04-04T00:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Seattle WA',
        affectedZones: ['https://api.weather.gov/zones/forecast/WAZ558'],
      },
    },
    {
      properties: {
        id: 'urn:oid:duplicated-air-quality',
        event: 'Air Quality Alert',
        headline: 'Air Quality Alert in effect',
        description: 'Smoke has degraded air quality.',
        instruction: 'Limit outdoor exertion.',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Central Washington',
        sent: '2026-04-03T08:00:00-07:00',
        effective: '2026-04-03T08:00:00-07:00',
        onset: '2026-04-03T08:00:00-07:00',
        ends: '2026-04-04T08:00:00-07:00',
        expires: '2026-04-03T20:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Pendleton OR',
        affectedZones: ['https://api.weather.gov/zones/forecast/WAZ027'],
      },
    },
  ],
};

/**
 * Mock /alerts/active response covering every affectedZones typing NWS emits:
 * a forecast-only alert, a county-only alert, and one mixing forecast, county,
 * and fire zones in a single array.
 */
export const zoneTypedAlertsResponse = {
  features: [
    {
      properties: {
        id: 'urn:oid:forecast-only',
        event: 'Wind Advisory',
        headline: 'Wind Advisory in effect',
        description: 'Strong winds.',
        instruction: null,
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Seattle and Vicinity',
        sent: '2026-04-03T06:00:00-07:00',
        effective: '2026-04-03T06:00:00-07:00',
        onset: '2026-04-03T12:00:00-07:00',
        ends: '2026-04-03T18:00:00-07:00',
        expires: '2026-04-04T00:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Seattle WA',
        affectedZones: [
          'https://api.weather.gov/zones/forecast/WAZ558',
          'https://api.weather.gov/zones/forecast/WAZ507',
        ],
      },
    },
    {
      properties: {
        id: 'urn:oid:county-only',
        event: 'Severe Thunderstorm Warning',
        headline: 'Severe Thunderstorm Warning in effect',
        description: 'Damaging winds and large hail.',
        instruction: 'Move indoors.',
        severity: 'Severe',
        urgency: 'Immediate',
        certainty: 'Observed',
        areaDesc: 'King County',
        sent: '2026-04-03T13:00:00-07:00',
        effective: '2026-04-03T13:00:00-07:00',
        onset: '2026-04-03T13:00:00-07:00',
        ends: '2026-04-03T14:00:00-07:00',
        expires: '2026-04-03T14:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Seattle WA',
        affectedZones: ['https://api.weather.gov/zones/county/WAC033'],
      },
    },
    {
      properties: {
        id: 'urn:oid:mixed-zones',
        event: 'Red Flag Warning',
        headline: 'Red Flag Warning in effect',
        description: 'Critical fire weather.',
        instruction: null,
        severity: 'Severe',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Central Washington',
        sent: '2026-04-03T09:00:00-07:00',
        effective: '2026-04-03T09:00:00-07:00',
        onset: '2026-04-03T11:00:00-07:00',
        ends: null,
        expires: '2026-04-04T03:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Pendleton OR',
        affectedZones: [
          'https://api.weather.gov/zones/forecast/WAZ027',
          'https://api.weather.gov/zones/county/WAC007',
          'https://api.weather.gov/zones/fire/WAZ690',
        ],
      },
    },
  ],
};

/**
 * Mock /alerts/active response for a CAP Update — supersedes two prior messages.
 * Upstream reference entries also carry `@id` and `sender`, which the service
 * compacts away.
 */
export const updateAlertsResponse = {
  features: [
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.update.002.1',
        event: 'Flash Flood Watch',
        headline: 'Flash Flood Watch remains in effect',
        description: 'Heavy rain continues.',
        instruction: 'Avoid low water crossings.',
        severity: 'Severe',
        urgency: 'Future',
        certainty: 'Possible',
        areaDesc: 'Santa Fe County',
        sent: '2026-08-12T22:14:00-06:00',
        effective: '2026-08-12T22:10:00-06:00',
        onset: '2026-08-13T06:00:00-06:00',
        ends: '2026-08-13T18:00:00-06:00',
        expires: '2026-08-13T10:14:00-06:00',
        status: 'Actual',
        messageType: 'Update',
        references: [
          {
            '@id': 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.update.001.1',
            identifier: 'urn:oid:2.49.0.1.840.0.update.001.1',
            sender: 'w-nws.webmaster@noaa.gov',
            sent: '2026-08-12T21:54:00-06:00',
          },
          {
            '@id': 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.update.000.1',
            identifier: 'urn:oid:2.49.0.1.840.0.update.000.1',
            sender: 'w-nws.webmaster@noaa.gov',
            sent: '2026-08-12T18:30:00-06:00',
          },
        ],
        senderName: 'NWS Albuquerque NM',
        affectedZones: ['https://api.weather.gov/zones/county/NMC049'],
      },
    },
  ],
};

/** One upstream CAP reference entry, with the `@id` and `sender` keys NWS also sends. */
export function capReference(identifier: string, sent: string) {
  return {
    '@id': `https://api.weather.gov/alerts/${identifier}`,
    identifier,
    sender: 'w-nws.webmaster@noaa.gov',
    sent,
  };
}

/** Mock /alerts/active response for a single CAP Update carrying the given references. */
export function updateAlertWithReferences(references: ReturnType<typeof capReference>[]) {
  const base = updateAlertsResponse.features[0]!.properties;
  return { features: [{ properties: { ...base, references } }] };
}

/**
 * A CAP Update whose references NWS listed oldest first — upstream gives an update's
 * references in no fixed order (ascending, descending, and mixed all occur).
 */
export const ascendingReferencesAlertsResponse = updateAlertWithReferences([
  capReference('urn:oid:2.49.0.1.840.0.asc.001.1', '2026-10-16T00:15:00-05:00'),
  capReference('urn:oid:2.49.0.1.840.0.asc.002.1', '2026-10-16T00:33:00-05:00'),
  capReference('urn:oid:2.49.0.1.840.0.asc.003.1', '2026-10-16T01:08:00-05:00'),
]);

/** Empty alerts response */
export const emptyAlertsResponse = {
  features: [],
};

/** A current Freeze Warning Update, live on /alerts/active when captured (2026-10-16). */
export const CURRENT_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1';

/** The Freeze Warning message CURRENT_ALERT_ID superseded — its newest reference. */
export const SUPERSEDED_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.6f3f632c6cfd4c413dc7cc0b4f52b89a2535dc40.002.1';

/** A `Test`-status heartbeat NWS lists among active alerts, in its non-hash ID shape. */
export const KEEPALIVE_ALERT_ID = 'urn:oid:2.49.0.1.840.0-KEEPALIVE-29289';

/** Shared properties of the two Freeze Warning messages below. */
const freezeWarningBase = {
  areaDesc: 'Divide; Burke; Renville',
  affectedZones: [
    'https://api.weather.gov/zones/forecast/NDZ001',
    'https://api.weather.gov/zones/forecast/NDZ002',
    'https://api.weather.gov/zones/forecast/NDZ003',
  ],
  status: 'Actual',
  messageType: 'Update',
  category: 'Met',
  severity: 'Severe',
  certainty: 'Likely',
  urgency: 'Expected',
  event: 'Freeze Warning',
  sender: 'w-nws.webmaster@noaa.gov',
  senderName: 'NWS Bismarck ND',
  instruction: 'Take steps now to protect sensitive outdoor plants from the cold.',
  response: 'Execute',
  note: null,
  scope: 'Public',
  code: 'IPAWSv1.0',
  language: 'en-US',
  web: 'http://www.weather.gov',
  eventCode: { SAME: ['NWS'], NationalWeatherService: ['FZW'] },
};

/**
 * `/alerts/{CURRENT_ALERT_ID}` — the single GeoJSON Feature NWS answers with, trimmed
 * to three zones. Its references arrive oldest first, as captured.
 */
export const currentAlertFeature = {
  id: `https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`,
  type: 'Feature',
  geometry: null,
  properties: {
    ...freezeWarningBase,
    '@id': `https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`,
    '@type': 'wx:Alert',
    id: CURRENT_ALERT_ID,
    references: [
      capReference(
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.001.2',
        '2026-10-15T23:43:00-05:00',
      ),
      capReference(
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.002.1',
        '2026-10-15T23:43:00-05:00',
      ),
      capReference(SUPERSEDED_ALERT_ID, '2026-10-16T01:14:00-05:00'),
    ],
    sent: '2026-10-16T07:15:00-05:00',
    effective: '2026-10-16T07:15:00-05:00',
    onset: '2026-10-16T07:15:00-05:00',
    expires: '2026-10-16T10:00:00-05:00',
    ends: '2026-10-16T10:00:00-05:00',
    headline:
      'Freeze Warning issued October 16 at 7:15AM CDT until October 16 at 10:00AM CDT by NWS Bismarck ND',
    description:
      '* WHAT...Sub-freezing temperatures as low as 25 expected.\n\n* WHERE...Western and much of central North Dakota.\n\n* WHEN...Until 10 AM CDT /9 AM MDT/ this morning.',
  },
};

/**
 * `/alerts/{SUPERSEDED_ALERT_ID}` — a message no longer active, which NWS still
 * serves with `replacedBy`/`replacedAt` naming its successor.
 */
export const supersededAlertFeature = {
  id: `https://api.weather.gov/alerts/${SUPERSEDED_ALERT_ID}`,
  type: 'Feature',
  geometry: null,
  properties: {
    ...freezeWarningBase,
    '@id': `https://api.weather.gov/alerts/${SUPERSEDED_ALERT_ID}`,
    '@type': 'wx:Alert',
    id: SUPERSEDED_ALERT_ID,
    references: [
      capReference(
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.001.2',
        '2026-10-15T23:43:00-05:00',
      ),
      capReference(
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.002.1',
        '2026-10-15T23:43:00-05:00',
      ),
    ],
    replacedBy: `https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`,
    replacedAt: '2026-10-16T07:15:00-05:00',
    sent: '2026-10-16T01:14:00-05:00',
    effective: '2026-10-16T01:14:00-05:00',
    onset: '2026-10-16T01:14:00-05:00',
    expires: '2026-10-16T08:00:00-05:00',
    ends: '2026-10-16T08:00:00-05:00',
    headline:
      'Freeze Warning issued October 16 at 1:14AM CDT until October 16 at 8:00AM CDT by NWS Bismarck ND',
    description:
      '* WHAT...Sub-freezing temperatures as low as 27.\n\n* WHERE...Western and much of central North Dakota.\n\n* WHEN...Until 8 AM CDT /7 AM MDT/ this morning.',
  },
};

/** `/alerts/{KEEPALIVE_ALERT_ID}` — sparse: null headline, onset, and ends; no references. */
export const keepaliveAlertFeature = {
  id: `https://api.weather.gov/alerts/${KEEPALIVE_ALERT_ID}`,
  type: 'Feature',
  geometry: null,
  properties: {
    '@id': `https://api.weather.gov/alerts/${KEEPALIVE_ALERT_ID}`,
    '@type': 'wx:Alert',
    id: KEEPALIVE_ALERT_ID,
    areaDesc: 'Montgomery',
    geocode: { SAME: ['024031'], UGC: ['MDC031'] },
    affectedZones: ['https://api.weather.gov/zones/county/MDC031'],
    references: [],
    sent: '2026-10-16T13:35:14+00:00',
    effective: '2026-10-16T13:35:14+00:00',
    onset: null,
    expires: '2026-10-16T13:45:14+00:00',
    ends: null,
    status: 'Test',
    messageType: 'Alert',
    category: 'Met',
    severity: 'Unknown',
    certainty: 'Unknown',
    urgency: 'Unknown',
    event: 'Test Message',
    sender: 'w-nws.webmaster@noaa.gov',
    senderName: 'NWS',
    headline: null,
    description: 'Monitoring message only. Please disregard.',
    instruction: 'Monitoring message only. Please disregard.',
  },
};

/**
 * The 404 `/alerts/{id}` returns, byte for byte, for an ID past NWS retention (this
 * one, sent 2026-08-12); a fabricated or case-changed ID gets the same problem.
 */
export const invalidAlertProblem = {
  correlationId: '3130e4fd',
  title: 'Alert Does Not Exist',
  type: 'https://api.weather.gov/problems/InvalidAlert',
  status: 404,
  detail:
    'Alert urn:oid:2.49.0.1.840.0.bdf719324e5ca7bfb4eaf558f9a6f22ccdc99157.001.1 does not exist',
  instance: 'https://api.weather.gov/requests/3130e4fd',
};

/** The aged-out, well-formed ID `invalidAlertProblem` answers. */
export const AGED_OUT_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.bdf719324e5ca7bfb4eaf558f9a6f22ccdc99157.001.1';

/**
 * `/alerts/active` features carrying the CAP `parameters` block NWS sends, one per
 * issuing-centre case, captured 2026-10-21 to 2026-10-23 and trimmed (zones, long
 * descriptions, area lists). In order: a Los Angeles/Oxnard Severe Thunderstorm
 * Warning update with hazard tags and multi-line text (KLOX), a Riverton Red Flag
 * Warning on a fire zone (KRIW), an Anchorage Gale Warning whose AWIPS suffix
 * (`CWFALU`) is a product location code, not the office (PAFC), a Guam Special
 * Weather Statement with no VTEC (PGUM), a San Juan Rip Current Statement (TJSJ),
 * a National Tsunami Warning Center test warning (PAAQ), and the national
 * heartbeat Test Message (KWBC). Every `parameters` value is an array of strings,
 * as upstream sends it.
 */
export const capParametersAlertsResponse = {
  features: [
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.cab4a344f118cf1e73a7d5d40ac74841f2451c4f.001.1',
        event: 'Severe Thunderstorm Warning',
        headline:
          'Severe Thunderstorm Warning issued October 22 at 10:17AM PDT until October 22 at 10:45AM PDT by NWS Los Angeles/Oxnard CA',
        description:
          'At 1017 AM PDT, a severe thunderstorm was located near Whittier,\nmoving northeast at 15 mph.\n\nHAZARD...60 mph wind gusts.\n\nSOURCE...Radar indicated.\n\nIMPACT...Expect damage to roofs, siding, and trees.\n\nLocations impacted include...\nAlhambra...\nSan Gabriel...\nMontebello...\nEl Monte...\nPico Rivera...\nMonterey Park...\nCommerce...\nand Temple City.',
        instruction:
          'Remain alert for a possible tornado! Tornadoes can develop quickly\nfrom severe thunderstorms. If you spot a tornado go at once into the\nbasement or small central room in a sturdy structure.\n\nFor your protection move to an interior room on the lowest floor of a\nbuilding.\n\nTorrential rainfall is occurring with this storm, and may lead to\nflash flooding. Do not drive your vehicle through flooded roadways.',
        severity: 'Severe',
        urgency: 'Immediate',
        certainty: 'Observed',
        areaDesc: 'Los Angeles, CA',
        sent: '2026-10-22T10:17:00-07:00',
        effective: '2026-10-22T10:17:00-07:00',
        onset: '2026-10-22T10:17:00-07:00',
        ends: '2026-10-22T10:45:00-07:00',
        expires: '2026-10-22T10:45:00-07:00',
        status: 'Actual',
        messageType: 'Update',
        references: [
          capReference(
            'urn:oid:2.49.0.1.840.0.88e383bb920de554bed73480eee0b8130f13d7c3.001.1',
            '2026-10-22T10:00:00-07:00',
          ),
          capReference(
            'urn:oid:2.49.0.1.840.0.59d0e7c6e80c1dede5c0c162ecfce2fea01c2b14.001.1',
            '2026-10-22T10:11:00-07:00',
          ),
        ],
        senderName: 'NWS Los Angeles/Oxnard CA',
        affectedZones: ['https://api.weather.gov/zones/county/CAC037'],
        parameters: {
          AWIPSidentifier: ['SVSLOX'],
          WMOidentifier: ['WWUS56 KLOX 221717'],
          NWSheadline: [
            'A SEVERE THUNDERSTORM WARNING REMAINS IN EFFECT UNTIL 1045 AM PDT FOR CENTRAL LOS ANGELES COUNTY',
          ],
          eventMotionDescription: [
            '2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1',
          ],
          windThreat: ['RADAR INDICATED'],
          maxWindGust: ['60 MPH'],
          hailThreat: ['RADAR INDICATED'],
          maxHailSize: ['Up to .75'],
          tornadoDetection: ['POSSIBLE'],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          'EAS-ORG': ['WXR'],
          VTEC: ['/O.CON.KLOX.SV.W.0012.000000T0000Z-261022T1745Z/'],
          eventEndingTime: ['2026-10-22T10:45:00-07:00'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.2ce4fcc514bec93a5b6624623bc0eb5a6c6c2a88.001.1',
        event: 'Red Flag Warning',
        headline:
          'Red Flag Warning issued October 22 at 10:45PM MDT until October 23 at 8:00PM MDT by NWS Riverton WY',
        description:
          '* IMPACTS: Low Humidities...Unseasonably Warm Temperatures...\nStrong Gusty Winds...and Wind Shift with a Cold Front could\ncause erratic fire behavior.\n\n* AFFECTED AREA:\nIn North Central WY...Fire Weather Zone 281.\n\n* COUNTIES AFFECTED:\nIn North Central WY...Johnson.\n\n* COLD FRONT: Moves in after 6 PM MDT Friday, with northwesterly 20\nto 30 mph winds and gusts up to 40 mph.\n\n* WIND: Southwest 30 to 40 mph with gusts up to 55 mph.\n\n* HUMIDITY: As low as 20 percent.\n\n* TEMPERATURES: Highs in the upper 60s.',
        instruction:
          'A Red Flag Warning means that critical fire weather conditions are\neither occurring now....or will shortly. A combination of strong\nwinds...low relative humidity...and warm temperatures can\ncontribute to extreme fire behavior.',
        severity: 'Severe',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Johnson County/Casper BLM',
        sent: '2026-10-22T22:45:00-06:00',
        effective: '2026-10-22T22:45:00-06:00',
        onset: '2026-10-23T12:00:00-06:00',
        ends: '2026-10-23T20:00:00-06:00',
        expires: '2026-10-23T20:00:00-06:00',
        status: 'Actual',
        messageType: 'Update',
        references: [
          capReference(
            'urn:oid:2.49.0.1.840.0.df4580455977900e0a0e8e0a209e72dc934daefd.001.1',
            '2026-10-22T11:31:00-06:00',
          ),
        ],
        senderName: 'NWS Riverton WY',
        affectedZones: ['https://api.weather.gov/zones/fire/WYZ281'],
        parameters: {
          AWIPSidentifier: ['RFWRIW'],
          WMOidentifier: ['WWUS85 KRIW 230445'],
          NWSheadline: ['RED FLAG WARNING REMAINS IN EFFECT FROM NOON TO 8 PM MDT FRIDAY'],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          VTEC: ['/O.CON.KRIW.FW.W.0031.261023T1800Z-261024T0200Z/'],
          eventEndingTime: ['2026-10-23T20:00:00-06:00'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.2cb28f3aa95880d0ef96dba70f5851dd87ab8d56.007.1',
        event: 'Gale Warning',
        headline:
          'Gale Warning issued October 22 at 4:20PM AKDT until October 24 at 5:00AM AKDT by NWS Anchorage AK',
        description:
          'Coastal Waters Forecast for Southwest Alaska+Bristol Bay+The\nAlaska Peninsula Waters and the Aleutian Islands up to 100 nm out.',
        instruction: null,
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Cape Tolstoi to Unalga Pass from 15 to 100 NM',
        sent: '2026-10-22T16:20:00-08:00',
        effective: '2026-10-22T16:20:00-08:00',
        onset: '2026-10-23T05:00:00-08:00',
        ends: '2026-10-24T05:00:00-08:00',
        expires: '2026-10-23T05:00:00-08:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Anchorage AK',
        affectedZones: ['https://api.weather.gov/zones/forecast/PKZ755'],
        parameters: {
          AWIPSidentifier: ['CWFALU'],
          WMOidentifier: ['FZAK52 PAFC 230020'],
          NWSheadline: ['GALE WARNING FRIDAY AND FRIDAY NIGHT'],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          VTEC: ['/O.NEW.PAFC.GL.W.1538.261023T1300Z-261024T1300Z/'],
          eventEndingTime: ['2026-10-24T05:00:00-08:00'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.9c3310fec5c93b7d3cd8f1a12adeeb235ec92683.001.1',
        event: 'Special Weather Statement',
        headline: 'Special Weather Statement issued October 23 at 12:32PM ChST by NWS Tiyan GU',
        description:
          'Invest 97W continues to develop over the northern Marshall Islands,\ncentered near 11N166E in the vicinity of Bikini and Rongelap Atolls.',
        instruction: null,
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Observed',
        areaDesc: 'Majuro Coastal Waters',
        sent: '2026-10-23T12:32:00+10:00',
        effective: '2026-10-23T12:32:00+10:00',
        onset: '2026-10-23T12:32:00+10:00',
        ends: null,
        expires: '2026-10-24T12:45:00+10:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS Tiyan GU',
        affectedZones: ['https://api.weather.gov/zones/forecast/PMZ181'],
        parameters: {
          AWIPSidentifier: ['SPSPQ1'],
          WMOidentifier: ['WWPQ81 PGUM 230232'],
          NWSheadline: [
            'INVEST 97W DEVELOPING OVER THE NORTHERN MARSHALL ISLANDS, NOW THE SUBJECT OF A TROPICAL CYCLONE FORMATION ALERT... ...LOCALLY HEAVY SHOWERS, SURGING WEST WINDS AND SWELL EXPECTED',
          ],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          'EAS-ORG': ['WXR'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.616e50a11b003bb49e6b0fbe4fd5c3d62207a090.001.2',
        event: 'Rip Current Statement',
        headline:
          'Rip Current Statement issued October 23 at 3:40AM AST until October 24 at 6:00PM AST by NWS San Juan PR',
        description:
          '* WHAT...For the High Surf Advisory, large breaking waves of 8 to\n12 feet. For the HIGH RIP CURRENT RISK, life-threatening rip\ncurrent.',
        instruction:
          'A High Surf Advisory means that high surf will affect beaches in\nthe advisory area, producing localized beach erosion and\ndangerous swimming conditions.',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'San Juan and Vicinity; Northeast',
        sent: '2026-10-23T03:40:00-04:00',
        effective: '2026-10-23T03:40:00-04:00',
        onset: '2026-10-23T03:40:00-04:00',
        ends: '2026-10-24T18:00:00-04:00',
        expires: '2026-10-23T11:45:00-04:00',
        status: 'Actual',
        messageType: 'Update',
        references: [
          capReference(
            'urn:oid:2.49.0.1.840.0.3be72587a8cbc8b9f87ff357b4707721a099222e.001.2',
            '2026-10-22T21:44:00-04:00',
          ),
        ],
        senderName: 'NWS San Juan PR',
        affectedZones: [
          'https://api.weather.gov/zones/forecast/PRZ001',
          'https://api.weather.gov/zones/forecast/PRZ002',
        ],
        parameters: {
          AWIPSidentifier: ['CFWSJU'],
          WMOidentifier: ['WHCA42 TJSJ 230740'],
          NWSheadline: [
            'HIGH RIP CURRENT RISK REMAINS IN EFFECT THROUGH SATURDAY AFTERNOON... ...HIGH SURF ADVISORY REMAINS IN EFFECT UNTIL 6 PM AST THIS EVENING',
          ],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          VTEC: ['/O.CON.TJSJ.RP.S.0023.000000T0000Z-261024T2200Z/'],
          eventEndingTime: ['2026-10-24T18:00:00-04:00'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.e44842d243e6e042fdae8d0d467b041c4c4f98fc.001.1',
        event: 'Tsunami Warning',
        headline:
          'TEST Tsunami Warning issued October 21 at 9:31AM PDT until October 21 at 10:31AM PDT by NWS National Tsunami Warning Center',
        description:
          '/T.NEW.PAAQ.TS.W.9018.261021T1631Z-261021T1731Z/\nAlaska, British Columbia, Washington, Oregon and California\ncoastal areas',
        instruction: null,
        severity: 'Extreme',
        urgency: 'Immediate',
        certainty: 'Likely',
        areaDesc:
          'San Pablo Bay, Suisun Bay, the West Delta and  the San Francisco Bay north of the Bay Bridge; San Francisco Bay South of the Bay Bridge',
        sent: '2026-10-21T09:31:00-07:00',
        effective: '2026-10-21T09:31:00-07:00',
        onset: '2026-10-21T09:31:00-07:00',
        ends: '2026-10-21T10:31:00-07:00',
        expires: '2026-10-21T10:31:00-07:00',
        status: 'Test',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS National Tsunami Warning Center',
        affectedZones: [
          'https://api.weather.gov/zones/forecast/PZZ530',
          'https://api.weather.gov/zones/forecast/PZZ531',
        ],
        parameters: {
          AWIPSidentifier: ['TSUWCA'],
          WMOidentifier: ['WEPA41 PAAQ 211631'],
          BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
          'EAS-ORG': ['WXR'],
          VTEC: ['/T.NEW.PAAQ.TS.W.9018.261021T1631Z-261021T1731Z/'],
          eventEndingTime: ['2026-10-21T10:31:00-07:00'],
        },
      },
    },
    {
      properties: {
        id: 'urn:oid:2.49.0.1.840.0-KEEPALIVE-38770',
        event: 'Test Message',
        headline: null,
        description: 'Monitoring message only. Please disregard.',
        instruction: 'Monitoring message only. Please disregard.',
        severity: 'Unknown',
        urgency: 'Unknown',
        certainty: 'Unknown',
        areaDesc: 'Montgomery',
        sent: '2026-10-23T08:24:58+00:00',
        effective: '2026-10-23T08:24:58+00:00',
        onset: null,
        ends: null,
        expires: '2026-10-23T08:34:58+00:00',
        status: 'Test',
        messageType: 'Alert',
        references: [],
        senderName: 'NWS',
        affectedZones: ['https://api.weather.gov/zones/county/MDC031'],
        parameters: {
          AWIPSidentifier: ['KEPWBC'],
          WMOidentifier: ['NZUS91 KWBC 230824'],
          BLOCKCHANNEL: ['CMAS', 'EAS', 'NWEM'],
        },
      },
    },
  ],
};

/** A Bismarck Red Flag Warning on two fire zones, live on /alerts/active when captured (2026-10-23). */
export const RED_FLAG_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.de4732c59e7bc6d4d632cd8dab12abda0c0ee86b.001.1';

/** `/alerts/{RED_FLAG_ALERT_ID}` — the single GeoJSON Feature, description trimmed. */
export const redFlagAlertFeature = {
  id: `https://api.weather.gov/alerts/${RED_FLAG_ALERT_ID}`,
  type: 'Feature',
  geometry: null,
  properties: {
    id: RED_FLAG_ALERT_ID,
    event: 'Red Flag Warning',
    headline:
      'Red Flag Warning issued October 23 at 1:03AM CDT until October 23 at 9:00PM CDT by NWS Bismarck ND',
    description:
      '...RED FLAG WARNING IN EFFECT FROM NOON TO 8 PM MDT FRIDAY DUE TO\nWIND AND LOW RELATIVE HUMIDITY FOR SLOPE AND BOWMAN COUNTIES...\n\n* AFFECTED AREA...Slope and Bowman.\n\n* TIMING...From noon to 8 PM MDT Friday.',
    instruction:
      'A Red Flag Warning means that critical fire weather conditions are\neither occurring now, or will shortly. A combination of strong winds,\nlow relative humidity and warm temperatures can contribute to extreme\nfire behavior.',
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    areaDesc: 'Slope; Bowman',
    sent: '2026-10-23T01:03:00-05:00',
    effective: '2026-10-23T01:03:00-05:00',
    onset: '2026-10-23T13:00:00-05:00',
    ends: '2026-10-23T21:00:00-05:00',
    expires: '2026-10-23T09:15:00-05:00',
    status: 'Actual',
    messageType: 'Alert',
    references: [],
    senderName: 'NWS Bismarck ND',
    affectedZones: [
      'https://api.weather.gov/zones/fire/NDZ040',
      'https://api.weather.gov/zones/fire/NDZ043',
    ],
    parameters: {
      AWIPSidentifier: ['RFWBIS'],
      WMOidentifier: ['WWUS83 KBIS 230603'],
      NWSheadline: ['RED FLAG WARNING IN EFFECT FROM NOON TO 8 PM MDT FRIDAY'],
      BLOCKCHANNEL: ['EAS', 'NWEM', 'CMAS'],
      VTEC: ['/O.NEW.KBIS.FW.W.0019.261023T1800Z-261024T0200Z/'],
      eventEndingTime: ['2026-10-23T21:00:00-05:00'],
    },
  },
};

/** Mock /alerts/types response */
export const alertTypesResponse = {
  '@context': [],
  eventTypes: [
    'Blizzard Warning',
    'Flash Flood Watch',
    'Severe Thunderstorm Warning',
    'Tornado Warning',
    'Wind Advisory',
    'Winter Storm Watch',
  ],
};

/** The full /alerts/types list, captured 2026-11-11: the names `/alerts` matches `event` against. */
export const alertTypesCatalogResponse = {
  '@context': {},
  eventTypes: [
    '911 Telephone Outage',
    'Administrative Message',
    'Air Quality Alert',
    'Air Stagnation Advisory',
    'Ashfall Advisory',
    'Ashfall Warning',
    'Avalanche Advisory',
    'Avalanche Warning',
    'Avalanche Watch',
    'Beach Hazards Statement',
    'Blizzard Warning',
    'Blowing Dust Advisory',
    'Blowing Dust Warning',
    'Blue Alert',
    'Brisk Wind Advisory',
    'Child Abduction Emergency',
    'Civil Danger Warning',
    'Civil Emergency Message',
    'Coastal Flood Advisory',
    'Coastal Flood Statement',
    'Coastal Flood Warning',
    'Coastal Flood Watch',
    'Cold Weather Advisory',
    'Dense Fog Advisory',
    'Dense Smoke Advisory',
    'Dust Advisory',
    'Dust Storm Warning',
    'Earthquake Warning',
    'Evacuation Immediate',
    'Extreme Heat Warning',
    'Extreme Heat Watch',
    'Extreme Cold Warning',
    'Extreme Cold Watch',
    'Extreme Fire Danger',
    'Extreme Wind Warning',
    'Fire Warning',
    'Fire Weather Watch',
    'Flash Flood Statement',
    'Flash Flood Warning',
    'Flash Flood Watch',
    'Flood Advisory',
    'Flood Statement',
    'Flood Warning',
    'Flood Watch',
    'Freeze Warning',
    'Freeze Watch',
    'Freezing Fog Advisory',
    'Freezing Spray Advisory',
    'Frost Advisory',
    'Gale Warning',
    'Gale Watch',
    'Hazardous Materials Warning',
    'Hazardous Seas Warning',
    'Hazardous Seas Watch',
    'Hazardous Weather Outlook',
    'Heat Advisory',
    'Heavy Freezing Spray Warning',
    'Heavy Freezing Spray Watch',
    'High Surf Advisory',
    'High Surf Warning',
    'High Wind Warning',
    'High Wind Watch',
    'Hurricane Force Wind Warning',
    'Hurricane Force Wind Watch',
    'Hurricane Warning',
    'Hurricane Watch',
    'Hydrologic Outlook',
    'Ice Storm Warning',
    'Lake Effect Snow Warning',
    'Lake Wind Advisory',
    'Lakeshore Flood Advisory',
    'Lakeshore Flood Statement',
    'Lakeshore Flood Warning',
    'Lakeshore Flood Watch',
    'Law Enforcement Warning',
    'Local Area Emergency',
    'Low Water Advisory',
    'Marine Weather Statement',
    'Nuclear Power Plant Warning',
    'Radiological Hazard Warning',
    'Red Flag Warning',
    'Rip Current Statement',
    'Severe Thunderstorm Warning',
    'Severe Thunderstorm Watch',
    'Severe Weather Statement',
    'Shelter In Place Warning',
    'Short Term Forecast',
    'Small Craft Advisory',
    'Snow Squall Warning',
    'Special Marine Warning',
    'Special Weather Statement',
    'Storm Surge Warning',
    'Storm Surge Watch',
    'Storm Warning',
    'Storm Watch',
    'Test',
    'Tornado Warning',
    'Tornado Watch',
    'Tropical Cyclone Local Statement',
    'Tropical Storm Warning',
    'Tropical Storm Watch',
    'Tsunami Advisory',
    'Tsunami Warning',
    'Tsunami Watch',
    'Typhoon Warning',
    'Typhoon Watch',
    'Volcano Warning',
    'Wind Advisory',
    'Winter Storm Warning',
    'Winter Storm Watch',
    'Winter Weather Advisory',
  ],
};

/**
 * The 51 messages `/alerts` served for `start=2026-11-11T02:00:00Z&end=2026-11-11T03:00:00Z`
 * (status actual), newest first, as `[id, sent, event, messageType]`. Three offices sent
 * them under three offsets; 30 share the instant 02:37Z (one Juneau product's segments
 * and versions) and 11 share 02:33Z, so a page boundary lands inside a tie.
 */
export const windowAlertMessages: readonly (readonly [string, string, string, string])[] = [
  [
    'urn:oid:2.49.0.1.840.0.91fcc43d237495b5c2d1b07efb1a3cc41cb4eaa4.001.1',
    '2026-11-10T21:57:00-05:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.cba3a6006f586dc9e22db1ea565b415716887d9c.002.1',
    '2026-11-10T21:51:00-05:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.cba3a6006f586dc9e22db1ea565b415716887d9c.003.1',
    '2026-11-10T21:51:00-05:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.cba3a6006f586dc9e22db1ea565b415716887d9c.001.1',
    '2026-11-10T21:51:00-05:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.0661c42ec6465e3547320c18750c5e69a35c353f.003.1',
    '2026-11-10T21:44:00-05:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.0661c42ec6465e3547320c18750c5e69a35c353f.004.1',
    '2026-11-10T21:44:00-05:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.0661c42ec6465e3547320c18750c5e69a35c353f.002.1',
    '2026-11-10T21:44:00-05:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.0661c42ec6465e3547320c18750c5e69a35c353f.001.1',
    '2026-11-10T21:44:00-05:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.004.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.003.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.001.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.005.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.002.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.007.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.002.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.003.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.001.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Cancel',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.006.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.014.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.012.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.015.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.016.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.010.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.004.2',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.012.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.008.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.011.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.004.3',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.006.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.011.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.010.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.007.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.009.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.013.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.009.1',
    '2026-11-10T17:37:00-09:00',
    'Gale Warning',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.017.1',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.008.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.f4bcc0d7975543a3af2853065b60547e3a99236b.005.2',
    '2026-11-10T17:37:00-09:00',
    'Small Craft Advisory',
    'Update',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.011.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.007.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.012.1',
    '2026-11-10T17:33:00-09:00',
    'Gale Warning',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.004.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.008.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.006.1',
    '2026-11-10T17:33:00-09:00',
    'Gale Warning',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.010.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.002.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.003.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.005.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.c73deb5a8cb86ffaace27e6576331c7beffa3105.009.1',
    '2026-11-10T17:33:00-09:00',
    'Small Craft Advisory',
    'Alert',
  ],
  [
    'urn:oid:2.49.0.1.840.0.052f98cf691caeb7372d829299a35e3ed194768b.001.1',
    '2026-11-10T18:07:00-08:00',
    'Flood Watch',
    'Cancel',
  ],
  [
    'urn:oid:2.49.0.1.840.0.5609965cd082440fb4cc153cfc1f4b8fdc50e756.001.1',
    '2026-11-10T18:05:00-08:00',
    'Flood Warning',
    'Alert',
  ],
];

/** One `/alerts` feature for a message, its other CAP fields filled as an original issuance reads. */
export function alertMessageFeature(id: string, sent: string, event: string, messageType: string) {
  return {
    properties: {
      id,
      event,
      headline: `${event} issued`,
      description: `${event} in effect.`,
      instruction: null,
      severity: 'Moderate',
      urgency: 'Expected',
      certainty: 'Likely',
      areaDesc: 'Coastal waters',
      sent,
      effective: sent,
      onset: sent,
      ends: null,
      expires: sent,
      status: 'Actual',
      messageType,
      references: [],
      senderName: 'NWS',
      affectedZones: [],
    },
  };
}

/**
 * Mock /alerts/active/count response, shaped like the live one: a multi-area
 * alert counts in each area (areas sum past `total`), `land + marine = total`,
 * and region "AL" (Alaska waters) sits beside area "AL" (Alabama). `zones` is
 * the map the tool drops.
 */
export const alertCountsResponse = {
  total: 224,
  land: 124,
  marine: 100,
  regions: { AL: 73, GL: 10, GM: 2, PA: 13, PI: 2 },
  areas: { AK: 40, AL: 3, TX: 17, WA: 5, PZ: 13, LS: 10, GU: 2 },
  zones: { WAZ558: 2, WAC033: 1, AKZ101: 4 },
};

/** A land-only /alerts/active/count response: no marine alert, so `regions` is empty. */
export const landOnlyAlertCountsResponse = {
  total: 3,
  land: 3,
  marine: 0,
  regions: {},
  areas: { OK: 2, KS: 1 },
  zones: { OKZ025: 2, KSZ099: 1 },
};

/** Mock /stations/{id}/observations/latest response */
export const observationResponse = {
  properties: {
    elevation: { value: 131, unitCode: 'wmoUnit:m' },
    timestamp: '2026-04-03T11:53:00+00:00',
    // The hourly METAR the decoded values below come from.
    rawMessage: 'KSEA 031153Z 20010KT 10SM BKN050 14/08 A2992 RMK AO2 SLP132 T01440083',
    textDescription: 'Mostly Cloudy',
    temperature: { value: 14.4, unitCode: 'wmoUnit:degC' },
    dewpoint: { value: 8.3, unitCode: 'wmoUnit:degC' },
    windSpeed: { value: 18.5, unitCode: 'wmoUnit:km_h-1' },
    windDirection: { value: 200, unitCode: 'wmoUnit:degree_(angle)' },
    windGust: { value: null, unitCode: 'wmoUnit:km_h-1' },
    // The altimeter setting (29.92 inHg), and sea-level pressure from an hourly METAR's SLP132.
    barometricPressure: { value: 101325, unitCode: 'wmoUnit:Pa' },
    seaLevelPressure: { value: 101320, unitCode: 'wmoUnit:Pa' },
    visibility: { value: 16093, unitCode: 'wmoUnit:m' },
    relativeHumidity: { value: 65.2, unitCode: 'wmoUnit:percent' },
    heatIndex: { value: null, unitCode: 'wmoUnit:degC' },
    windChill: { value: null, unitCode: 'wmoUnit:degC' },
    cloudLayers: [{ base: { value: 1524, unitCode: 'wmoUnit:m' }, amount: 'BKN' }],
    // A dry hourly METAR carries all three amounts with a null value (no P or 6-group).
    precipitationLastHour: { value: null, unitCode: 'wmoUnit:mm' },
    precipitationLast3Hours: { value: null, unitCode: 'wmoUnit:mm' },
    precipitationLast6Hours: { value: null, unitCode: 'wmoUnit:mm' },
  },
};

/**
 * One feature of a /stations/{id}/observations collection. NWS addresses each
 * observation by station and timestamp, so the timestamp is the collection key.
 */
export function observationFeature(timestamp: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `https://api.weather.gov/stations/KSEA/observations/${timestamp}`,
    properties: { ...observationResponse.properties, timestamp, ...overrides },
  };
}

/** Mock /stations/{id} response (single station info) */
export const stationInfoResponse = {
  properties: {
    stationIdentifier: 'KSEA',
    name: 'Seattle, Seattle-Tacoma International Airport',
    elevation: { value: 131, unitCode: 'wmoUnit:m' },
    timeZone: 'America/Los_Angeles',
  },
};

/** Mock observation stations response */
export const stationsResponse = {
  features: [
    {
      properties: {
        stationIdentifier: 'KSEA',
        name: 'Seattle-Tacoma International Airport',
        elevation: { value: 131, unitCode: 'wmoUnit:m' },
        timeZone: 'America/Los_Angeles',
        county: 'https://api.weather.gov/zones/county/WAC033',
        forecast: 'https://api.weather.gov/zones/forecast/WAZ558',
      },
      geometry: { coordinates: [-122.3088, 47.4444] },
    },
    {
      properties: {
        stationIdentifier: 'KBFI',
        name: 'Seattle Boeing Field',
        elevation: { value: 6, unitCode: 'wmoUnit:m' },
        timeZone: 'America/Los_Angeles',
        county: 'https://api.weather.gov/zones/county/WAC033',
        forecast: 'https://api.weather.gov/zones/forecast/WAZ558',
      },
      geometry: { coordinates: [-122.302, 47.53] },
    },
    {
      properties: {
        stationIdentifier: 'KPAE',
        name: 'Snohomish County Airport',
        elevation: { value: 183, unitCode: 'wmoUnit:m' },
        timeZone: 'America/Los_Angeles',
        county: 'https://api.weather.gov/zones/county/WAC061',
        forecast: 'https://api.weather.gov/zones/forecast/WAZ507',
      },
      geometry: { coordinates: [-122.2815, 47.9063] },
    },
  ],
};

/**
 * Mock /points for a gridded marine cell (46.2,-124.1, Columbia River bar). NWS
 * tags the cell `type: "marine"` yet still hands back grid URLs; the gridpoint
 * forecast then answers 404 `MarineForecastNotSupported`, while stations and
 * observations keep working.
 */
export const griddedMarinePointsResponse = {
  properties: {
    type: 'marine',
    gridId: 'PQR',
    gridX: 74,
    gridY: 145,
    forecast: 'https://api.weather.gov/gridpoints/PQR/74,145/forecast',
    forecastHourly: 'https://api.weather.gov/gridpoints/PQR/74,145/forecast/hourly',
    observationStations: 'https://api.weather.gov/gridpoints/PQR/74,145/stations',
    relativeLocation: {
      properties: {
        city: 'Warrenton',
        state: 'OR',
      },
    },
    timeZone: 'America/Los_Angeles',
    forecastZone: 'https://api.weather.gov/zones/forecast/PZZ251',
    county: null,
  },
};

/**
 * Mock /points for an offshore marine point beyond the forecast grid (28,-90, Gulf).
 * HTTP 200 with every grid field null — there is no gridpoint URL to call.
 */
export const gridlessMarinePointsResponse = {
  properties: {
    cwa: 'NH2',
    type: 'marine',
    gridId: null,
    gridX: null,
    gridY: null,
    forecast: null,
    forecastHourly: null,
    forecastGridData: null,
    observationStations: null,
    relativeLocation: {
      properties: {
        city: 'Grand Isle',
        state: 'LA',
      },
    },
    forecastZone: 'https://api.weather.gov/zones/forecast/GMZ056',
    timeZone: 'America/Chicago',
  },
};

/**
 * Mock /points for a land point NWS serves no forecast grid for (18.1072,145.7669,
 * Pagan, Northern Mariana Islands). HTTP 200, `type: "land"`, every grid field
 * null, and a real forecast zone.
 */
export const gridlessLandPointsResponse = {
  properties: {
    type: 'land',
    gridId: null,
    gridX: null,
    gridY: null,
    forecast: null,
    forecastHourly: null,
    forecastGridData: null,
    observationStations: null,
    relativeLocation: {
      properties: {
        city: 'Pagan',
        state: 'MP',
      },
    },
    forecastZone: 'https://api.weather.gov/zones/forecast/MPZ006',
    county: 'https://api.weather.gov/zones/county/MPC085',
    timeZone: 'Pacific/Saipan',
  },
};

/** Build an NWS RFC 7807 problem document with the given `type` suffix and status. */
export function nwsProblem(type: string, status: number, detail: string) {
  return {
    type: `https://api.weather.gov/problems/${type}`,
    title: type,
    status,
    detail,
    instance: 'https://api.weather.gov/requests/0000abcd',
    correlationId: '0000abcd',
  };
}

/**
 * 404 NWS returns for a marine gridpoint forecast and for an offshore marine zone's
 * forecast. A coastal zone with no zone forecast answers a generic `NotFound` instead.
 */
export const marineForecastNotSupportedProblem = nwsProblem(
  'MarineForecastNotSupported',
  404,
  'Forecasts for marine areas are not yet supported by this API.',
);

/** 404 for a zone code with a known state prefix that does not exist (e.g. WAZ999). */
export const invalidZoneProblem = nwsProblem(
  'InvalidZone',
  404,
  'forecast zone WAZ999 does not exist',
);

/**
 * 404 typed `NotFound`. NWS answers both a valid zone with no text product
 * (PRZ001) and a made-up zone with an unknown prefix (XXZ123) this way, so the
 * type alone cannot tell them apart.
 */
export const notFoundProblem = nwsProblem('NotFound', 404, 'Not Found');

/** 404 for a gridpoint outside the office grid (e.g. PQR/999,999). */
export const invalidGridpointProblem = nwsProblem(
  'InvalidGridpoint',
  404,
  'Requested gridpoint PQR:999,999 does not exist',
);

/** 404 /points returns for coordinates outside NWS coverage. */
export const invalidPointProblem = nwsProblem(
  'InvalidPoint',
  404,
  'Unable to provide data for requested point 51.5,-0.1',
);

/**
 * 400 `/alerts/active?point=` returns for an in-range point outside NWS coverage
 * (e.g. 10,10 or -47.6,-122.3), with the title NWS sends.
 */
export const outOfBoundsPointProblem = {
  ...nwsProblem('InvalidParameter', 400, 'Parameter "point" is invalid: out of bounds'),
  title: 'Invalid Parameter',
};

/**
 * 500 NWS returns on every attempt for some valid zones' forecast (e.g. AKZ829),
 * and for `/points` and `/alerts/active?point=` at some open-ocean points (e.g. 25,-70).
 */
export const unexpectedProblem = nwsProblem(
  'UnexpectedProblem',
  500,
  'An unexpected problem has occurred.',
);

/** Mock /zones/forecast/{id} zone record — the existence probe's 200 body, no geometry. */
export const zoneRecordResponse = {
  properties: {
    id: 'AKZ829',
    type: 'public',
    name: 'Middle Yukon Valley',
    state: 'AK',
  },
};

/** AKZ829's zone record with its real Polygon geometry (coordinates are [lon, lat]). */
export const polygonZoneRecordResponse = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-153.507534, 63.847892],
        [-157.720026, 63.879913],
        [-159.492733, 63.898375],
        [-159.737466, 63.90251],
        [-159.737475, 64.051459],
        [-159.947288, 64.051459],
        [-159.947325, 64.397925],
        [-159.962255, 64.397927],
        [-159.96229, 64.744377],
        [-159.774897, 64.744382],
        [-159.774921, 64.917565],
        [-159.572173, 64.917597],
        [-159.480043, 64.926351],
        [-157.68961, 64.975128],
        [-155.616212, 65.156961],
        [-153.727016, 65.396813],
        [-154.600123, 64.630013],
        [-154.000117, 64.330109],
        [-153.61825, 63.963449],
        [-153.507534, 63.847892],
      ],
    ],
  },
  properties: zoneRecordResponse.properties,
};

/**
 * Synthetic MultiPolygon zone record whose area centroid and bounding-box center
 * both fall outside the zone, as they do for AKZ801 and AKZ787. The large part is
 * a U open to the north (arms at lon -160..-158 and -152..-150, base at lat 60..62);
 * the small part is a square islet to the east.
 */
export const multiPolygonZoneRecordResponse = {
  type: 'Feature',
  geometry: {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [-140, 60],
          [-139, 60],
          [-139, 61],
          [-140, 61],
          [-140, 60],
        ],
      ],
      [
        [
          [-160, 60],
          [-150, 60],
          [-150, 70],
          [-152, 70],
          [-152, 62],
          [-158, 62],
          [-158, 70],
          [-160, 70],
          [-160, 60],
        ],
      ],
    ],
  },
  properties: { id: 'PRZ001', type: 'public', name: 'San Juan and Vicinity', state: 'PR' },
};

/** Zone record NWS serves with `geometry: null`. */
export const nullGeometryZoneRecordResponse = {
  type: 'Feature',
  geometry: null,
  properties: zoneRecordResponse.properties,
};

/**
 * LMZ645's zone record with its real geometry, captured 2026-10-16. Record `type`
 * `coastal` marks a nearshore marine zone; its `/forecast` answers 404 `NotFound`,
 * as every sampled Great Lakes, Guam, Samoa, and most Alaska coastal zones do,
 * while Atlantic, Gulf, Pacific, and Hawaii coastal zones (e.g. PZZ251) serve one.
 * The geometry's interior point is (42.9181, -87.799), in Lake Michigan. It carries
 * no `gridIdentifier`, so nothing routes it to the marine product its text is in.
 */
export const coastalZoneRecordResponse = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-87.783743, 43.052377],
        [-87.787346, 43.038143],
        [-87.791614, 43.031097],
        [-87.788747, 43.027742],
        [-87.783654, 43.018988],
        [-87.77894, 43.012485],
        [-87.768243, 42.993884],
        [-87.763037, 42.975706],
        [-87.762737, 42.973906],
        [-87.761993, 42.964913],
        [-87.761172, 42.961979],
        [-87.760372, 42.956779],
        [-87.759404, 42.944116],
        [-87.760144, 42.937481],
        [-87.756773, 42.924546],
        [-87.756573, 42.922846],
        [-87.756003, 42.913116],
        [-87.757063, 42.907784],
        [-87.75749, 42.901646],
        [-87.756807, 42.90119],
        [-87.75607, 42.900086],
        [-87.75506, 42.89939],
        [-87.729054, 42.871866],
        [-87.726273, 42.869703],
        [-87.723735, 42.868295],
        [-87.701687, 42.852554],
        [-87.699386, 42.850606],
        [-87.69811, 42.849852],
        [-87.695256, 42.847573],
        [-87.688334, 42.841384],
        [-87.670282, 42.814367],
        [-87.665364, 42.789645],
        [-87.747951, 42.78178],
        [-87.747223, 42.782497],
        [-87.750076, 42.784779],
        [-87.772141, 42.800529],
        [-87.781387, 42.806225],
        [-87.792397, 42.817554],
        [-87.815696, 42.842304],
        [-87.82649, 42.842227],
        [-87.827222, 42.843889],
        [-87.827578, 42.845317],
        [-87.824692, 42.846115],
        [-87.826393, 42.849213],
        [-87.829078, 42.848517],
        [-87.829979, 42.849316],
        [-87.834892, 42.856712],
        [-87.836189, 42.860714],
        [-87.837479, 42.864017],
        [-87.841171, 42.872238],
        [-87.843506, 42.877987],
        [-87.844279, 42.880617],
        [-87.845786, 42.883412],
        [-87.84259, 42.885014],
        [-87.842889, 42.888618],
        [-87.84778, 42.889216],
        [-87.848091, 42.893112],
        [-87.84768, 42.898716],
        [-87.846581, 42.900818],
        [-87.84578, 42.903816],
        [-87.844482, 42.905518],
        [-87.842682, 42.906418],
        [-87.840782, 42.906216],
        [-87.84008, 42.912416],
        [-87.83928, 42.913116],
        [-87.83948, 42.914816],
        [-87.84378, 42.921416],
        [-87.84578, 42.927416],
        [-87.845681, 42.930216],
        [-87.844582, 42.937115],
        [-87.843384, 42.941017],
        [-87.842682, 42.944115],
        [-87.843483, 42.949314],
        [-87.843582, 42.951515],
        [-87.845184, 42.954617],
        [-87.845383, 42.956116],
        [-87.844881, 42.957715],
        [-87.844881, 42.960215],
        [-87.845184, 42.962013],
        [-87.848381, 42.966213],
        [-87.855282, 42.976115],
        [-87.854485, 42.976616],
        [-87.855182, 42.977515],
        [-87.857185, 42.978016],
        [-87.862083, 42.981815],
        [-87.868682, 42.986315],
        [-87.871582, 42.987915],
        [-87.878685, 42.992416],
        [-87.882782, 42.996513],
        [-87.882385, 42.997116],
        [-87.882883, 42.997515],
        [-87.884383, 42.997615],
        [-87.887683, 43.000514],
        [-87.887085, 43.001114],
        [-87.888383, 43.002214],
        [-87.887886, 43.002613],
        [-87.888184, 43.002613],
        [-87.888383, 43.004214],
        [-87.889183, 43.004814],
        [-87.890587, 43.004112],
        [-87.895784, 43.015814],
        [-87.893288, 43.017914],
        [-87.894083, 43.019412],
        [-87.896484, 43.017414],
        [-87.896784, 43.018214],
        [-87.894485, 43.020313],
        [-87.894983, 43.021212],
        [-87.897285, 43.019413],
        [-87.897484, 43.020016],
        [-87.895287, 43.021915],
        [-87.895984, 43.024714],
        [-87.899086, 43.024414],
        [-87.899284, 43.025013],
        [-87.899384, 43.025616],
        [-87.896289, 43.025715],
        [-87.896194, 43.028637],
        [-87.894928, 43.029621],
        [-87.894249, 43.031212],
        [-87.894434, 43.032103],
        [-87.894722, 43.032642],
        [-87.896133, 43.033882],
        [-87.896338, 43.033806],
        [-87.896072, 43.033497],
        [-87.897079, 43.032932],
        [-87.89729, 43.032643],
        [-87.897156, 43.031773],
        [-87.896206, 43.031405],
        [-87.895911, 43.031076],
        [-87.895703, 43.030378],
        [-87.895889, 43.02935],
        [-87.896492, 43.0289],
        [-87.897346, 43.028866],
        [-87.898224, 43.029621],
        [-87.89834, 43.030468],
        [-87.897087, 43.036514],
        [-87.895386, 43.036613],
        [-87.895287, 43.038113],
        [-87.896684, 43.038113],
        [-87.896385, 43.039211],
        [-87.895084, 43.042313],
        [-87.890685, 43.042313],
        [-87.887384, 43.043313],
        [-87.884186, 43.045815],
        [-87.881884, 43.045914],
        [-87.881784, 43.046112],
        [-87.886581, 43.046013],
        [-87.888184, 43.044613],
        [-87.890084, 43.045713],
        [-87.888985, 43.046814],
        [-87.888885, 43.047314],
        [-87.889885, 43.048115],
        [-87.887484, 43.050313],
        [-87.887734, 43.050413],
        [-87.886784, 43.051513],
        [-87.885681, 43.051064],
        [-87.885583, 43.050813],
        [-87.883984, 43.051113],
        [-87.883881, 43.050614],
        [-87.882084, 43.051113],
        [-87.882447, 43.0518],
        [-87.783743, 43.052377],
      ],
    ],
  },
  properties: {
    id: 'LMZ645',
    type: 'coastal',
    name: 'North Point Light to Wind Point WI',
    state: null,
  },
};

/**
 * GMZ056's zone record properties, captured 2026-10-16 (geometry omitted). Record
 * `type` `offshore` marks an open-water marine zone; every sampled offshore zone's
 * `/forecast` answers 404 `MarineForecastNotSupported`.
 */
export const offshoreZoneRecordResponse = {
  properties: {
    id: 'GMZ056',
    type: 'offshore',
    name: 'N Central Gulf of America Offshore Waters',
    state: null,
  },
};

/**
 * PKZ750's zone record properties, captured 2026-11-28 (geometry omitted): an Alaska
 * coastal zone whose `/forecast` answers 404 `NotFound`. Its text forecast is a segment
 * of the CWF filed under its `gridIdentifier` (`ALU`); the deprecated `cwa` names `AFC`.
 */
export const alaskaCoastalZoneRecordResponse = {
  properties: {
    id: 'PKZ750',
    type: 'coastal',
    name: 'Sitkinak to Castle Cape out to 15 NM',
    state: null,
    gridIdentifier: 'ALU',
    cwa: ['AFC'],
    forecastOffices: ['https://api.weather.gov/offices/ALU'],
  },
};

/**
 * GMZ040's zone record properties, captured 2026-11-28 (geometry omitted). Its
 * `gridIdentifier` (`NH2`) names the issuing center, not an OFF location (`NT4`).
 */
export const gulfOffshoreZoneRecordResponse = {
  properties: {
    id: 'GMZ040',
    type: 'offshore',
    name: 'NW Gulf of America including Stetson Bank',
    state: null,
    gridIdentifier: 'NH2',
    cwa: ['NH2'],
    forecastOffices: ['https://api.weather.gov/offices/NH2'],
  },
};

/** PZZ251's `/forecast`, captured 2026-10-16 (first two of ten periods): a coastal zone that serves one. */
export const coastalZoneForecastResponse = {
  properties: {
    updated: '2026-10-16T01:33:00-07:00',
    periods: [
      {
        number: 1,
        name: 'Today',
        detailedForecast:
          'W wind around 5 kt. Seas 3 to 5 ft. Wave Detail: W 5 ft at 12 seconds and SW 2 ft at 15 seconds. Areas of dense fog late this morning. Patchy fog early this afternoon.',
      },
      {
        number: 2,
        name: 'Tonight',
        detailedForecast:
          'SW wind 5 to 10 kt, rising to 10 to 15 kt after midnight. Seas 5 to 7 ft. Wave Detail: SW 2 ft at 4 seconds, W 6 ft at 11 seconds and SW 2 ft at 15 seconds. A slight chance of rain in the evening, then rain likely after midnight.',
      },
    ],
  },
};

/** Mock /zones/forecast/{id}/forecast response. */
export const zoneForecastResponse = {
  properties: {
    updated: '2026-09-24T14:36:00-07:00',
    periods: [
      {
        number: 1,
        name: 'Today',
        detailedForecast: 'Mostly cloudy. Highs in the lower 60s.',
      },
      {
        number: 2,
        name: 'Tonight',
        detailedForecast: 'Rain likely. Lows in the upper 40s.',
      },
    ],
  },
};

/**
 * TXZ211's `/forecast`, captured 2026-11-11T13:31Z (first two of fourteen periods). Its
 * HGX ZFP header reads "1222 AM CST Wed Nov 11 2026" (06:22Z), which NWS read as noon:
 * `updated` is 12 hours late, in the future until local noon.
 */
export const midnightHourZoneForecastResponse = {
  properties: {
    updated: '2026-11-11T12:22:00-06:00',
    periods: [
      {
        number: 1,
        name: 'Rest Of Tonight',
        detailedForecast:
          'Showers likely with isolated thunderstorms. Near steady temperature around 60. Northeast winds around 5 mph. Chance of rain 70 percent.',
      },
      {
        number: 2,
        name: 'Wednesday',
        detailedForecast:
          'Partly sunny with a chance of showers with isolated thunderstorms in the morning, then mostly cloudy with a slight chance of showers in the afternoon. Highs in the mid 70s. Northeast winds around 5 mph. Chance of rain 50 percent.',
      },
    ],
  },
};

/**
 * WYZ118's `/forecast`, captured 2026-11-11T13:32Z (first two of eight periods). Its CYS
 * ZFP header reads "1132 PM MST Tue Nov 10 2026", which NWS read correctly.
 */
export const lateEveningZoneForecastResponse = {
  properties: {
    updated: '2026-11-10T23:32:00-07:00',
    periods: [
      {
        number: 1,
        name: 'Rest Of Tonight',
        detailedForecast: 'Mostly clear. Lows in the upper 30s. West winds 10 to 15 mph.',
      },
      {
        number: 2,
        name: 'Veterans Day',
        detailedForecast:
          'Sunny. Highs around 60. Northwest winds 15 to 20 mph with gusts up to 30 mph.',
      },
    ],
  },
};

/**
 * PAZ064's `/forecast`, captured 2026-11-11T17:03Z (first two of thirteen periods). Its
 * CTP ZFP header reads "1200 PM EST Wed Nov 11 2026" (17:00Z), which NWS read correctly:
 * a noon-hour header is not misread the way a midnight-hour one is.
 */
export const noonHourZoneForecastResponse = {
  properties: {
    updated: '2026-11-11T12:00:00-05:00',
    periods: [
      {
        number: 1,
        name: 'Today',
        detailedForecast: 'Mostly sunny. Highs in the mid 60s. Southwest winds around 5 mph.',
      },
      {
        number: 2,
        name: 'Tonight',
        detailedForecast:
          'Mostly cloudy. A slight chance of rain after midnight. Lows in the mid 40s. Southeast winds around 5 mph. Chance of rain 20 percent.',
      },
    ],
  },
};

/**
 * A `getZoneForecast` source check that owes no notice for any `updated` before 2099: the
 * newest product postdates it, and its segment for the zone has not expired.
 */
export const zoneSourceInEffect = {
  status: 'read',
  productType: 'ZFP',
  location: 'SEW',
  issuanceTime: '2099-01-01T00:00:00+00:00',
  expiresAt: Date.UTC(2099, 0, 2),
} as const;

/**
 * A `/zones/forecast?id={id}&include_geometry=false` answer: the zone's record as a
 * one-feature collection with no geometry, `properties` merged over the shape NWS sends.
 */
export function zoneRecordList(properties: Record<string, unknown>) {
  return {
    type: 'FeatureCollection',
    features: [
      {
        id: `https://api.weather.gov/zones/forecast/${String(properties.id)}`,
        type: 'Feature',
        geometry: null,
        properties: { '@type': 'wx:Zone', ...properties },
      },
    ],
  };
}

/** CAZ121's record list entry, captured 2026-11-28T02:12Z (observation stations omitted). */
export const caz121ZoneRecordList = zoneRecordList({
  id: 'CAZ121',
  type: 'public',
  name: 'Western Shasta County Mountains Above 3000 ft',
  state: 'CA',
  forecastOffice: 'https://api.weather.gov/offices/STO',
  gridIdentifier: 'STO',
  awipsLocationIdentifier: 'STO',
  cwa: ['STO'],
  forecastOffices: ['https://api.weather.gov/offices/STO'],
});

/**
 * PZZ135's record, captured 2026-11-28T01:41Z: a `coastal` zone whose `gridIdentifier`
 * SEW files the CWF its zone forecast comes from.
 */
export const pzz135ZoneRecordList = zoneRecordList({
  id: 'PZZ135',
  type: 'coastal',
  name: 'Puget Sound and Hood Canal',
  state: null,
  forecastOffice: 'https://api.weather.gov/offices/SEW',
  gridIdentifier: 'SEW',
  awipsLocationIdentifier: 'SEW',
  cwa: ['SEW'],
  forecastOffices: ['https://api.weather.gov/offices/SEW'],
});

/**
 * CAZ121's `/forecast`, captured 2026-11-28T01:46Z (first two of twelve periods). It comes
 * from STO's ZFP issued 21:02Z (header "101 PM PST Fri Nov 27 2026"), whose `CAZ121-280000-`
 * segment expired at 00:00Z: products/sto-zfp.json.
 */
export const caz121ZoneForecastResponse = {
  properties: {
    zone: 'https://api.weather.gov/zones/forecast/CAZ121',
    updated: '2026-11-27T13:01:00-08:00',
    periods: [
      {
        number: 1,
        name: 'Today',
        detailedForecast: 'Mostly cloudy. Highs 51 to 61. Northwest winds up to 10 mph.',
      },
      {
        number: 2,
        name: 'Tonight',
        detailedForecast: 'Mostly cloudy. Lows 40 to 50. Light winds.',
      },
    ],
  },
};

/**
 * PZZ135's `/forecast`, captured 2026-11-28T01:52Z (first two of eleven periods), from
 * SEW's CWF issued 22:30Z, whose `PZZ135-281130-` segment expires at 11:30Z:
 * products/sew-cwf.json.
 */
export const pzz135ZoneForecastResponse = {
  properties: {
    zone: 'https://api.weather.gov/zones/forecast/PZZ135',
    updated: '2026-11-27T14:30:00-08:00',
    periods: [
      {
        number: 1,
        name: 'Tonight',
        detailedForecast:
          'Light and variable winds, becoming N around 5 kt late. Waves around 2 ft or less. Patchy fog late this evening and overnight.',
      },
      {
        number: 2,
        name: 'Sat',
        detailedForecast:
          'NE wind around 5 kt, backing to N in the afternoon. Waves around 2 ft or less. Patchy dense fog in the morning.',
      },
    ],
  },
};

/** Real captured storm-based Flood Warning ID with a 21-vertex Polygon geometry (issue #95). */
export const FLOOD_WARNING_POLYGON_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.23a89916d514aed952596ed3b2a62e00704955c0.001.1';

/** Real captured `/alerts/{id}` Flood Warning feature (Maricopa, AZ, 2026-12-13) with Polygon geometry. */
export const floodWarningPolygonAlertFeature = {
  id: `https://api.weather.gov/alerts/${FLOOD_WARNING_POLYGON_ALERT_ID}`,
  type: 'Feature',
  geometry: {
    type: 'Polygon' as const,
    coordinates: [
      [
        [-112.26, 33.39],
        [-112.35, 33.39],
        [-112.4, 33.41],
        [-112.55, 33.37],
        [-112.79, 33.32],
        [-112.78, 33.21],
        [-112.74, 33.18],
        [-112.71, 33.05],
        [-112.77, 33.03],
        [-112.85, 33.06],
        [-113.01, 33.08],
        [-113.03, 33.06],
        [-112.98, 33.02],
        [-112.74, 32.97],
        [-112.67, 33],
        [-112.69, 33.2],
        [-112.75, 33.23],
        [-112.74, 33.3],
        [-112.38, 33.37],
        [-112.26, 33.38],
        [-112.26, 33.39],
      ],
    ],
  },
  properties: {
    id: FLOOD_WARNING_POLYGON_ALERT_ID,
    areaDesc: 'Maricopa, AZ',
    affectedZones: ['https://api.weather.gov/zones/county/AZC013'],
    references: [
      capReference(
        'urn:oid:2.49.0.1.840.0.d4b9b70bf170b0dc4ef11ba143e1dca6b3f64c42.001.1',
        '2026-12-10T10:33:00-07:00',
      ),
    ],
    sent: '2026-12-12T08:17:00-07:00',
    effective: '2026-12-12T08:17:00-07:00',
    onset: '2026-12-12T08:17:00-07:00',
    expires: '2026-12-14T11:00:00-07:00',
    ends: '2026-12-14T11:00:00-07:00',
    status: 'Actual',
    messageType: 'Update',
    severity: 'Severe',
    certainty: 'Likely',
    urgency: 'Expected',
    event: 'Flood Warning',
    senderName: 'NWS Phoenix AZ',
    headline:
      'Flood Warning issued December 12 at 8:17AM MST until December 14 at 11:00AM MST by NWS Phoenix AZ',
    description:
      '* WHAT...Flooding caused by upstream dam release continues.\n\n* WHERE...Maricopa County in south central Arizona...',
    instruction:
      "Turn around, don't drown when encountering flooded roads. Most flood deaths occur in vehicles.",
    parameters: {
      WMOidentifier: ['WGUS45 KPSR 121517'],
      NWSheadline: [
        'FLOOD WARNING FOR THE UPSTREAM RELEASE OF GRANITE REEF DAM ON THE SALT AND GILA RIVERS NOW IN EFFECT UNTIL 11 AM MST MONDAY',
      ],
      VTEC: ['/O.EXT.KPSR.FA.W.0056.000000T0000Z-261214T1800Z/'],
    },
  },
};

/** Real captured zone-based Severe Thunderstorm Watch ID with `geometry: null` (issue #95). */
export const THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.7dbed0b703e30b0107c619963ab8b69388f8673a.001.1';

/** Real captured `/alerts/{id}` Severe Thunderstorm Watch feature (2026-12-13) with `geometry: null`. */
export const thunderstormWatchNullGeometryAlertFeature = {
  id: `https://api.weather.gov/alerts/${THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID}`,
  type: 'Feature',
  geometry: null,
  properties: {
    id: THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID,
    areaDesc: 'Angelina, TX; Sabine, TX; San Augustine, TX',
    affectedZones: [
      'https://api.weather.gov/zones/county/TXC005',
      'https://api.weather.gov/zones/county/TXC403',
      'https://api.weather.gov/zones/county/TXC405',
    ],
    references: [],
    sent: '2026-12-13T14:02:00-06:00',
    effective: '2026-12-13T14:02:00-06:00',
    onset: '2026-12-13T14:02:00-06:00',
    expires: '2026-12-13T21:00:00-06:00',
    ends: '2026-12-13T21:00:00-06:00',
    status: 'Actual',
    messageType: 'Alert',
    severity: 'Severe',
    certainty: 'Possible',
    urgency: 'Future',
    event: 'Severe Thunderstorm Watch',
    senderName: 'NWS Shreveport LA',
    headline:
      'Severe Thunderstorm Watch issued December 13 at 2:02PM CST until December 13 at 9:00PM CST by NWS Shreveport LA',
    description:
      'THE NATIONAL WEATHER SERVICE HAS ISSUED SEVERE THUNDERSTORM WATCH 725 IN EFFECT UNTIL 9 PM CST THIS EVENING.',
    instruction: null,
    parameters: {
      WMOidentifier: ['WWUS64 KSHV 132002'],
      VTEC: ['/O.NEW.KSHV.SV.A.0725.261213T2002Z-261214T0300Z/'],
    },
  },
};

/** Alert feature with a two-part GeoJSON MultiPolygon footprint (issue #95). */
export const MULTI_POLYGON_ALERT_ID =
  'urn:oid:2.49.0.1.840.0.1111111111111111111111111111111111111111.001.1';

export const multiPolygonAlertFeature = {
  id: `https://api.weather.gov/alerts/${MULTI_POLYGON_ALERT_ID}`,
  type: 'Feature',
  geometry: {
    type: 'MultiPolygon' as const,
    coordinates: [
      [
        [
          [-122.4, 47.5],
          [-122.3, 47.5],
          [-122.3, 47.6],
          [-122.4, 47.6],
          [-122.4, 47.5],
        ],
      ],
      [
        [
          [-122.2, 47.4],
          [-122.1, 47.4],
          [-122.1, 47.5],
          [-122.2, 47.5],
          [-122.2, 47.4],
        ],
      ],
    ],
  },
  properties: {
    ...floodWarningPolygonAlertFeature.properties,
    id: MULTI_POLYGON_ALERT_ID,
    event: 'Special Marine Warning',
    areaDesc: 'Puget Sound, WA',
    affectedZones: ['https://api.weather.gov/zones/forecast/PZZ135'],
  },
};
