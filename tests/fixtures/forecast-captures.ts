/**
 * @fileoverview Live forecast captures from 2026-12-27, trimmed to the periods and grid
 * intervals the tests read: periods NWS sent without a wind or a temperature, and the
 * apparentTemperature and wetBulbGlobeTemperature layers behind two offices' 7-day periods.
 * @module tests/fixtures/forecast-captures
 */

/**
 * `/gridpoints/CYS/29,50/forecast`: the office's wind grid ends at 2027-01-03T01:00Z, where
 * period 14 starts, so that period has no wind.
 */
export const cysDailyResponse = {
  properties: {
    generatedAt: '2026-12-27T13:00:09+00:00',
    updateTime: '2026-12-27T11:06:48+00:00',
    elevation: {
      unitCode: 'wmoUnit:m',
      value: 2072.0304,
    },
    periods: [
      {
        number: 13,
        name: 'Saturday',
        startTime: '2027-01-02T06:00:00-07:00',
        endTime: '2027-01-02T18:00:00-07:00',
        isDaytime: true,
        temperature: 39,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        windSpeed: '5 to 10 mph',
        windDirection: 'WSW',
        shortForecast: 'Chance Snow Showers',
        detailedForecast: 'A chance of snow showers after 11am. Partly sunny, with a high near 39.',
      },
      {
        number: 14,
        name: 'Saturday Night',
        startTime: '2027-01-02T18:00:00-07:00',
        endTime: '2027-01-03T06:00:00-07:00',
        isDaytime: false,
        temperature: 24,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        windSpeed: null,
        windDirection: '',
        shortForecast: 'Mostly Cloudy',
        detailedForecast: 'Mostly cloudy, with a low around 24.',
      },
    ],
  },
};

/** `/gridpoints/CYS/29,50/forecast/hourly`: periods 154 to 156 start after the grid ends. */
export const cysHourlyResponse = {
  properties: {
    generatedAt: '2026-12-27T16:45:03+00:00',
    updateTime: '2026-12-27T11:06:48+00:00',
    elevation: {
      unitCode: 'wmoUnit:m',
      value: 2072.0304,
    },
    periods: [
      {
        number: 153,
        name: '',
        startTime: '2027-01-02T17:00:00-07:00',
        endTime: '2027-01-02T18:00:00-07:00',
        isDaytime: true,
        temperature: 33,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        dewpoint: {
          unitCode: 'wmoUnit:degC',
          value: -4.444444444444445,
        },
        relativeHumidity: {
          unitCode: 'wmoUnit:percent',
          value: 69,
        },
        windSpeed: '10 mph',
        windDirection: 'W',
        shortForecast: 'Chance Snow Showers',
        detailedForecast: '',
      },
      {
        number: 154,
        name: '',
        startTime: '2027-01-02T18:00:00-07:00',
        endTime: '2027-01-02T19:00:00-07:00',
        isDaytime: false,
        temperature: null,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        dewpoint: null,
        relativeHumidity: null,
        windSpeed: null,
        windDirection: '',
        shortForecast: 'Mostly Cloudy',
        detailedForecast: '',
      },
      {
        number: 155,
        name: '',
        startTime: '2027-01-02T19:00:00-07:00',
        endTime: '2027-01-02T20:00:00-07:00',
        isDaytime: false,
        temperature: null,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        dewpoint: null,
        relativeHumidity: null,
        windSpeed: null,
        windDirection: '',
        shortForecast: 'Mostly Cloudy',
        detailedForecast: '',
      },
      {
        number: 156,
        name: '',
        startTime: '2027-01-02T20:00:00-07:00',
        endTime: '2027-01-02T21:00:00-07:00',
        isDaytime: false,
        temperature: null,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 53,
        },
        dewpoint: null,
        relativeHumidity: null,
        windSpeed: null,
        windDirection: '',
        shortForecast: 'Mostly Cloudy',
        detailedForecast: '',
      },
    ],
  },
};

/** `/gridpoints/MFL/75,60/forecast`: Tonight and Monday. */
export const miamiDailyResponse = {
  properties: {
    generatedAt: '2026-12-27T17:43:31+00:00',
    updateTime: '2026-12-27T17:16:49+00:00',
    elevation: {
      unitCode: 'wmoUnit:m',
      value: 2.1336,
    },
    periods: [
      {
        number: 2,
        name: 'Tonight',
        startTime: '2026-12-27T18:00:00-05:00',
        endTime: '2026-12-28T06:00:00-05:00',
        isDaytime: false,
        temperature: 58,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 18,
        },
        windSpeed: '6 mph',
        windDirection: 'NW',
        shortForecast: 'Slight Chance Rain Showers then Partly Cloudy',
        detailedForecast:
          'A slight chance of rain showers between 7pm and 8pm. Partly cloudy, with a low around 58. Northwest wind around 6 mph. Chance of precipitation is 20%.',
      },
      {
        number: 3,
        name: 'Monday',
        startTime: '2026-12-28T06:00:00-05:00',
        endTime: '2026-12-28T18:00:00-05:00',
        isDaytime: true,
        temperature: 71,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 0,
        },
        windSpeed: '3 to 7 mph',
        windDirection: 'N',
        shortForecast: 'Sunny',
        detailedForecast: 'Sunny, with a high near 71. North wind 3 to 7 mph.',
      },
    ],
  },
};

/** `/gridpoints/MFL/75,60`: both layers over those two periods, one hour past each end. */
export const miamiGridResponse = {
  properties: {
    updateTime: '2026-12-27T17:16:49+00:00',
    apparentTemperature: {
      uom: 'wmoUnit:degC',
      values: [
        {
          validTime: '2026-12-27T22:00:00+00:00/PT1H',
          value: 24.444444444444443,
        },
        {
          validTime: '2026-12-27T23:00:00+00:00/PT1H',
          value: 22.77777777777778,
        },
        {
          validTime: '2026-12-28T00:00:00+00:00/PT1H',
          value: 21.11111111111111,
        },
        {
          validTime: '2026-12-28T01:00:00+00:00/PT1H',
          value: 20.555555555555557,
        },
        {
          validTime: '2026-12-28T02:00:00+00:00/PT1H',
          value: 20,
        },
        {
          validTime: '2026-12-28T03:00:00+00:00/PT1H',
          value: 19.444444444444443,
        },
        {
          validTime: '2026-12-28T04:00:00+00:00/PT2H',
          value: 18.88888888888889,
        },
        {
          validTime: '2026-12-28T06:00:00+00:00/PT1H',
          value: 18.333333333333332,
        },
        {
          validTime: '2026-12-28T07:00:00+00:00/PT1H',
          value: 17.77777777777778,
        },
        {
          validTime: '2026-12-28T08:00:00+00:00/PT1H',
          value: 17.22222222222222,
        },
        {
          validTime: '2026-12-28T09:00:00+00:00/PT1H',
          value: 16.11111111111111,
        },
        {
          validTime: '2026-12-28T10:00:00+00:00/PT1H',
          value: 15.555555555555555,
        },
        {
          validTime: '2026-12-28T11:00:00+00:00/PT1H',
          value: 15,
        },
        {
          validTime: '2026-12-28T12:00:00+00:00/PT2H',
          value: 14.444444444444445,
        },
        {
          validTime: '2026-12-28T14:00:00+00:00/PT1H',
          value: 15.555555555555555,
        },
        {
          validTime: '2026-12-28T15:00:00+00:00/PT1H',
          value: 17.22222222222222,
        },
        {
          validTime: '2026-12-28T16:00:00+00:00/PT1H',
          value: 18.88888888888889,
        },
        {
          validTime: '2026-12-28T17:00:00+00:00/PT1H',
          value: 20.555555555555557,
        },
        {
          validTime: '2026-12-28T18:00:00+00:00/PT1H',
          value: 21.666666666666668,
        },
        {
          validTime: '2026-12-28T19:00:00+00:00/PT1H',
          value: 21.11111111111111,
        },
        {
          validTime: '2026-12-28T20:00:00+00:00/PT1H',
          value: 21.666666666666668,
        },
        {
          validTime: '2026-12-28T21:00:00+00:00/PT1H',
          value: 21.11111111111111,
        },
        {
          validTime: '2026-12-28T22:00:00+00:00/PT1H',
          value: 20,
        },
        {
          validTime: '2026-12-28T23:00:00+00:00/PT1H',
          value: 17.77777777777778,
        },
      ],
    },
    wetBulbGlobeTemperature: {
      uom: 'wmoUnit:degC',
      values: [
        {
          validTime: '2026-12-27T22:00:00+00:00/PT1H',
          value: 22.22222222222222,
        },
        {
          validTime: '2026-12-27T23:00:00+00:00/PT1H',
          value: 21.666666666666668,
        },
        {
          validTime: '2026-12-28T00:00:00+00:00/PT1H',
          value: 20.555555555555557,
        },
        {
          validTime: '2026-12-28T01:00:00+00:00/PT1H',
          value: 20,
        },
        {
          validTime: '2026-12-28T02:00:00+00:00/PT1H',
          value: 19.444444444444443,
        },
        {
          validTime: '2026-12-28T03:00:00+00:00/PT2H',
          value: 18.88888888888889,
        },
        {
          validTime: '2026-12-28T05:00:00+00:00/PT1H',
          value: 18.333333333333332,
        },
        {
          validTime: '2026-12-28T06:00:00+00:00/PT1H',
          value: 17.77777777777778,
        },
        {
          validTime: '2026-12-28T07:00:00+00:00/PT1H',
          value: 17.22222222222222,
        },
        {
          validTime: '2026-12-28T08:00:00+00:00/PT1H',
          value: 16.666666666666668,
        },
        {
          validTime: '2026-12-28T09:00:00+00:00/PT2H',
          value: 15.555555555555555,
        },
        {
          validTime: '2026-12-28T11:00:00+00:00/PT1H',
          value: 15,
        },
        {
          validTime: '2026-12-28T12:00:00+00:00/PT2H',
          value: 14.444444444444445,
        },
        {
          validTime: '2026-12-28T14:00:00+00:00/PT1H',
          value: 15.555555555555555,
        },
        {
          validTime: '2026-12-28T15:00:00+00:00/PT1H',
          value: 17.22222222222222,
        },
        {
          validTime: '2026-12-28T16:00:00+00:00/PT1H',
          value: 18.88888888888889,
        },
        {
          validTime: '2026-12-28T17:00:00+00:00/PT1H',
          value: 20,
        },
        {
          validTime: '2026-12-28T18:00:00+00:00/PT1H',
          value: 20.555555555555557,
        },
        {
          validTime: '2026-12-28T19:00:00+00:00/PT2H',
          value: 19.444444444444443,
        },
        {
          validTime: '2026-12-28T21:00:00+00:00/PT1H',
          value: 18.333333333333332,
        },
        {
          validTime: '2026-12-28T22:00:00+00:00/PT1H',
          value: 17.77777777777778,
        },
        {
          validTime: '2026-12-28T23:00:00+00:00/PT1H',
          value: 16.11111111111111,
        },
      ],
    },
  },
};

/** `/gridpoints/MPX/107,71/forecast`: the last two periods. */
export const minneapolisDailyResponse = {
  properties: {
    generatedAt: '2026-12-27T17:11:06+00:00',
    updateTime: '2026-12-27T16:41:19+00:00',
    elevation: {
      unitCode: 'wmoUnit:m',
      value: 269.1384,
    },
    periods: [
      {
        number: 13,
        name: 'Saturday',
        startTime: '2027-01-02T06:00:00-06:00',
        endTime: '2027-01-02T18:00:00-06:00',
        isDaytime: true,
        temperature: 39,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 13,
        },
        windSpeed: '10 to 15 mph',
        windDirection: 'SE',
        shortForecast: 'Mostly Cloudy',
        detailedForecast:
          'Mostly cloudy, with a high near 39. Southeast wind 10 to 15 mph, with gusts as high as 30 mph.',
      },
      {
        number: 14,
        name: 'Saturday Night',
        startTime: '2027-01-02T18:00:00-06:00',
        endTime: '2027-01-03T06:00:00-06:00',
        isDaytime: false,
        temperature: 34,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: {
          unitCode: 'wmoUnit:percent',
          value: 28,
        },
        windSpeed: '10 to 15 mph',
        windDirection: 'SE',
        shortForecast: 'Chance Light Rain',
        detailedForecast:
          'A chance of rain. Mostly cloudy, with a low around 34. Southeast wind 10 to 15 mph. Chance of precipitation is 30%.',
      },
    ],
  },
};

/**
 * `/gridpoints/MPX/107,71`: both layers over those two periods. wetBulbGlobeTemperature ends
 * at 2027-01-03T01:00Z, one hour into Saturday Night.
 */
export const minneapolisGridResponse = {
  properties: {
    updateTime: '2026-12-27T16:41:19+00:00',
    apparentTemperature: {
      uom: 'wmoUnit:degC',
      values: [
        {
          validTime: '2027-01-02T09:00:00+00:00/PT5H',
          value: -5,
        },
        {
          validTime: '2027-01-02T14:00:00+00:00/PT1H',
          value: -5.555555555555555,
        },
        {
          validTime: '2027-01-02T15:00:00+00:00/PT1H',
          value: -4.444444444444445,
        },
        {
          validTime: '2027-01-02T16:00:00+00:00/PT1H',
          value: -3.888888888888889,
        },
        {
          validTime: '2027-01-02T17:00:00+00:00/PT1H',
          value: -2.7777777777777777,
        },
        {
          validTime: '2027-01-02T18:00:00+00:00/PT1H',
          value: -2.2222222222222223,
        },
        {
          validTime: '2027-01-02T19:00:00+00:00/PT1H',
          value: -1.6666666666666667,
        },
        {
          validTime: '2027-01-02T20:00:00+00:00/PT3H',
          value: -1.1111111111111112,
        },
        {
          validTime: '2027-01-02T23:00:00+00:00/PT1H',
          value: -1.6666666666666667,
        },
        {
          validTime: '2027-01-03T00:00:00+00:00/PT1H',
          value: -2.2222222222222223,
        },
        {
          validTime: '2027-01-03T01:00:00+00:00/PT4H',
          value: -3.3333333333333335,
        },
        {
          validTime: '2027-01-03T05:00:00+00:00/PT9H',
          value: -2.2222222222222223,
        },
      ],
    },
    wetBulbGlobeTemperature: {
      uom: 'wmoUnit:degC',
      values: [
        {
          validTime: '2027-01-02T02:00:00+00:00/PT13H',
          value: -0.5555555555555556,
        },
        {
          validTime: '2027-01-02T15:00:00+00:00/PT1H',
          value: 0,
        },
        {
          validTime: '2027-01-02T16:00:00+00:00/PT1H',
          value: 0.5555555555555556,
        },
        {
          validTime: '2027-01-02T17:00:00+00:00/PT1H',
          value: 1.6666666666666667,
        },
        {
          validTime: '2027-01-02T18:00:00+00:00/PT1H',
          value: 2.2222222222222223,
        },
        {
          validTime: '2027-01-02T19:00:00+00:00/PT2H',
          value: 2.7777777777777777,
        },
        {
          validTime: '2027-01-02T21:00:00+00:00/PT2H',
          value: 2.2222222222222223,
        },
        {
          validTime: '2027-01-02T23:00:00+00:00/PT2H',
          value: 1.6666666666666667,
        },
      ],
    },
  },
};
