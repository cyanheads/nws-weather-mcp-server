/**
 * @fileoverview Local Storm Report products as NWS issued them in 2026: captured from
 * api.weather.gov on 2026-12-27, or from an archive of the same text where noted. Three are cut
 * to the entries a test reads.
 * @module tests/fixtures/storm-report-products
 */

/** What the tests read of a product: when NWS received it, and its text. */
export interface CapturedProduct {
  readonly issuanceTime: string;
  readonly productText: string;
}

/** Key West, Dec 25: marine zones in the county column, whole. */
export const keyWestProduct: CapturedProduct = {
  issuanceTime: '2026-12-25T11:38:00+00:00',
  productText: `
000
NWUS52 KKEY 251138
LSRKEY

Preliminary Local Storm Report
National Weather Service Key West FL
638 AM EST Fri Dec 25 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0959 PM     Non-Tstm Wnd Gst Key West International  24.56N 81.76W
12/24/2026  M47 mph          FLC087             FL   Official NWS Obs

            A northwest wind gusts of 41 knots, or 47 mph, was
            recorded by the Key West International Airport (KEYW)
            ASOS station. Observation Site ID: KEYW Data Provider:
            Official NWS observation.

1214 AM     Non-Tstm Wnd Gst Florida Keys Marathon I 24.73N 81.05W
12/25/2026  M44 mph          FLC087             FL   Official NWS Obs

            A northwest wind gust of 38 knots, or 44 mph, was
            recorded by the Florida Keys Marathon International
            Airport.

1009 PM     Non-Tstm Wnd Gst Boca Chica (KNQX)       24.58N 81.69W
12/24/2026  M43 mph          FLC087             FL   Other Federal

            A northwest wind gust of 37 knots, or 43 mph, was
            recorded by the Boca Chica ASOS station.

1140 PM     Non-Tstm Wnd Gst Long Key                24.84N 80.86W
12/24/2026  M40 mph          GMZ032             GM   C-MAN Station

            A northwest wind gust of 35 knots, or 40 mph, was
            recorded by the LONF1 C-MAN station at Long Key.

0120 AM     Non-Tstm Wnd Gst Sombrero Key Light      24.63N 81.11W
12/25/2026  M41 mph          GMZ043             GM   C-MAN Station

            A northwest wind gust of 36 knots, or 41 mph, was
            recorded by the C-MAN station at Sombrero Key Light.

1101 PM     Non-Tstm Wnd Gst 14 NW Key West          24.72N 81.92W
12/24/2026  M43 mph          GMZ033             GM   Mesonet

            Observation Site ID: WFSMS
            Data Provider: Synoptic (WEATHERFLOW)

1210 AM     Non-Tstm Wnd Gst 9 SW Key West           24.46N 81.88W
12/25/2026  M41 mph          GMZ044             GM   Mesonet

            Observation Site ID: SANF1
            Data Provider: Synoptic (MARITIME)

0130 AM     Non-Tstm Wnd Gst 5 S Islamorada          24.85N 80.62W
12/25/2026  M39 mph          GMZ052             GM   Mesonet

            Observation Site ID: WFALG
            Data Provider: Synoptic (WEATHERFLOW)

0243 AM     Non-Tstm Wnd Gst 8 SE Ocean Reef         25.23N 80.21W
12/25/2026  M44 mph          GMZ042             GM   Mesonet

            Observation Site ID: WFCFL
            Data Provider: Synoptic (WEATHERFLOW)

1118 PM     Non-Tstm Wnd Gst 2 W Marathon            24.71N 81.11W
12/24/2026  M36 mph          GMZ032             GM   Mesonet

            Observation Site ID: VCAF1
            Data Provider: Synoptic (NOS-NWLON)

0827 PM     Non-Tstm Wnd Gst Harbor Key Bank Light   24.84N 81.43W
12/24/2026  M45 mph          GMZ035             GM   Mesonet

            A northwest wind gust of 36 knots, or 41 mph, was
            recorded by the XSMS Weatherflow mesonet site at Harbor
            Key Bank Light.

1227 AM     Non-Tstm Wnd Gst 9 S Sugarloaf Key       24.50N 81.53W
12/25/2026  M43 mph          GMZ054             GM   Mesonet

            A northeast wind gust of 37 knots, or 43 mph, was
            recorded by the XASL WeatherFlow mesonet site at American
            Shoal Light. Observation Site ID: WFASL Data Provider:
            Synoptic (WEATHERFLOW).

&&

$$
AJP
`,
};

/** Sacramento, Dec 27: no amounts, wrapped remarks. */
export const sacramentoProduct: CapturedProduct = {
  issuanceTime: '2026-12-27T01:12:00+00:00',
  productText: `
000
NWUS56 KSTO 270112
LSRSTO

Preliminary Local Storm Report
National Weather Service Sacramento CA
512 PM PST Sat Dec 26 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0457 PM     Flood            2 S North Highlands     38.64N 121.39W
12/26/2026                   Sacramento         CA   Law Enforcement

            CHP reported water had accumulated up to the fog line
            between Auburn Blvd Offramp and Business 80 Offramp on
            Eastbound I-80.

0451 PM     Flood            4 S Lincoln             38.84N 121.31W
12/26/2026                   Placer             CA   Law Enforcement

            CHP reported roadway flooding at the intersection of
            Industrial Avenue and Athens Avenue in Placer County.

&&

$$
SP
`,
};

/** Mount Holly, Dec 25: a trace of snow. */
export const traceProduct: CapturedProduct = {
  issuanceTime: '2026-12-25T14:38:00+00:00',
  productText: `
000
NWUS51 KPHI 251438
LSRPHI

Preliminary Local Storm Report
National Weather Service Mount Holly NJ
938 AM EST Fri Dec 25 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0700 AM     Snow             New Castle County Airpo 39.68N 75.61W
12/25/2026  MT inch          New Castle         DE   ASOS/AWOS

            Trace of snow.

&&

$$
MG
`,
};

/** Upton, Dec 26: an injury line, and an event of two days before. */
export const injuryProduct: CapturedProduct = {
  issuanceTime: '2026-12-26T14:05:00+00:00',
  productText: `
000
NWUS51 KOKX 261405
LSROKX

Preliminary Local Storm Report
National Weather Service Upton NY
905 AM EST Sat Dec 26 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0200 PM     Non-Tstm Wnd Dmg Williamsburg            40.71N 73.96W
12/24/2026                   Kings              NY   Newspaper

            *** 1 INJ *** 
            A woman sustained head injuries due to a large fallen
            tree at the intersection of Marcy Avenue and South 9th
            Street in Williamsburg. Time estimated.

&&

$$
DS
`,
};

/** La Crosse, Dec 24: corrected in its title. */
export const correctedProduct: CapturedProduct = {
  issuanceTime: '2026-12-24T18:05:00+00:00',
  productText: `
000
NWUS53 KARX 241805
LSRARX

Preliminary Local Storm Report...Corrected
National Weather Service La Crosse WI
1205 PM CST Thu Dec 24 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

1200 PM     Snow             2 E La Crosse           43.82N 91.19W
12/24/2026  M0.5 inch        La Crosse          WI   Official NWS Obs

&&

$$
AF
`,
};

/** Tampa Bay, Dec 24: a second correction (`CCB`) in capitals, sent at 4:57 PM under its first header time, 3:22 PM. */
export const staleHeaderProduct: CapturedProduct = {
  issuanceTime: '2026-12-24T21:57:00+00:00',
  productText: `
000
NWUS52 KTBW 242157 CCB
LSRTBW

PRELIMINARY LOCAL STORM REPORT
NATIONAL WEATHER SERVICE TAMPA BAY RUSKIN FL
322 PM EST THU DEC 24 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0308 PM     TSTM WND GST     6 N ANNA MARIA ISLAND   27.61N 82.76W 
12/24/2026  M52 MPH          GMZ853             GM   MESONET

                             EGMONT KEY

&&

$$
EO
`,
};

/** Upton, Dec 25, two entries of a summary: an ocean's name run into the source. */
export const oceanNameProduct: CapturedProduct = {
  issuanceTime: '2026-12-25T11:38:00+00:00',
  productText: `
000
NWUS51 KOKX 251138
LSROKX

Preliminary Local Storm Report...Summary
National Weather Service Upton NY
638 AM EST Fri Dec 25 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0357 AM     Non-Tstm Wnd Gst Teterboro Airport       40.86N 74.06W
12/24/2026  M67 mph          Bergen             NJ   ASOS/AWOS


0414 AM     Non-Tstm Wnd Gst 1 S Mamaroneck          40.92N 73.73W
12/24/2026  M58 mph                             AtlanMesonet


&&

$$
JE
`,
};

/** Blacksburg, Dec 25, two entries of a summary: a county that fills its column, and station details. */
export const longCountyProduct: CapturedProduct = {
  issuanceTime: '2026-12-25T03:27:00+00:00',
  productText: `
000
NWUS51 KRNK 250327
LSRRNK

Preliminary Local Storm Report
National Weather Service Blacksburg VA
1026 PM EST Thu Dec 24 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0700 AM     Rain             1 SW Cave Spring        37.22N 80.02W
12/24/2026  M2.58 inch       Roanoke            VA   CoCoRaHS

            Observation Site ID: COCOVARN3
            Data Provider: CoCoRaHS

0700 AM     Rain             2 N Martinsville City   36.71N 79.86W
12/24/2026  M2.22 inch       City of MartinsvillVA   Co-Op Observer

            Observation Site ID: COOPMARV2
            Data Provider: Synoptic (COOP)

&&

$$
EB
`,
};

/** Amarillo, Dec 26: a gust of unknown basis. */
export const unknownBasisProduct: CapturedProduct = {
  issuanceTime: '2026-12-26T20:14:00+00:00',
  productText: `
000
NWUS54 KAMA 262014
LSRAMA

Preliminary Local Storm Report...Corrected
National Weather Service Amarillo TX
214 PM CST Sat Dec 26 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

1000 AM     Non-Tstm Wnd Gst 3 SW Dalhart            36.02N 102.55W
12/26/2026  U58 mph          Hartley            TX   ASOS/AWOS

            ASOS measured 58 mph wind gust. This is now under review
            as the sensor may have had a measuring error.

&&

$$
SH
`,
};

/** Hanford, Dec 27: a real zero. */
export const zeroVisibilityProduct: CapturedProduct = {
  issuanceTime: '2026-12-27T16:49:00+00:00',
  productText: `
000
NWUS56 KHNX 271649
LSRHNX

Preliminary Local Storm Report
National Weather Service Hanford CA
849 AM PST Sun Dec 27 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0809 AM     Fog              1 W Chowchilla          37.11N 120.27W
12/27/2026  E0.00 mile       Madera             CA   Public

            Visibility was down to near 0, or 15 feet due to fog.

&&

$$
MC
`,
};

/** Albany, 12:09 AM Dec 25: an event of the evening before. */
export const afterMidnightProduct: CapturedProduct = {
  issuanceTime: '2026-12-25T05:09:00+00:00',
  productText: `
000
NWUS51 KALY 250509
LSRALY

Preliminary Local Storm Report
National Weather Service Albany NY
1209 AM EST Fri Dec 25 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

1039 PM     Rain             3 SE Niskayuna          42.78N 73.87W
12/24/2026  M1.10 inch       Schenectady        NY   CoCoRaHS

&&

$$
KL
`,
};

/** San Juan, Dec 26: AST, and an office code that is not in the header line. */
export const sanJuanProduct: CapturedProduct = {
  issuanceTime: '2026-12-26T09:42:00+00:00',
  productText: `
000
NWUS52 TJSJ 260942
LSRSJU

Preliminary Local Storm Report
National Weather Service San Juan PR
542 AM AST Sat Dec 26 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0318 AM     Flood            2 NE San Juan           18.42N 66.04W
12/26/2026                   San Juan           PR   Emergency Mngr

            Emergency Manager reported roadway flooding due to an
            overflowing stream near the San Jose CDT in San Juan.

&&

$$
LI
`,
};

/** Honolulu, Sep 8, two entries (archived): HST, typed by hand with the state a column off. */
export const honoluluTypedProduct: CapturedProduct = {
  issuanceTime: '2026-09-09T04:04:00+00:00',
  productText: `
000
NWHW50 PHFO 090404
LSRHFO

PRELIMINARY LOCAL STORM REPORT
NATIONAL WEATHER SERVICE HONOLULU HI
600 PM HST TUE SEP 8 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0200 AM     STORM SURGE      1 S OF LAHAINA          20.85N 156.66W
09/08/2026                   MAUI              HI    MEDIA           

            COASTAL FLOODING WASHED ROCKS AND HEAVY DEBRIS UP ONTO
            HONOAPIILANI HIGHWAY.  


1145 AM     STORM SURGE      1 S HAPUNA              19.98N 155.83W
09/08/2026                   HAWAII              HI  SOCIAL MEDIA           

            COASTAL WATER INUNDATION FLOODED HOMES. 

&&

$$
`,
};

/** Guam, Aug 6 (archived): ChST, east longitude, lines wrapped at 44. */
export const guamProduct: CapturedProduct = {
  issuanceTime: '2026-08-06T03:50:00+00:00',
  productText: `
000
NWGM59 PGUM 060350
LSRGUM

Preliminary Local Storm Report
National Weather Service Tiyan GU
150 PM ChST Thu Aug 6 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

1230 PM     Landslide        Nimitz Hill             13.46N 144.73E
08/06/2026                   Guam               GU   Public           

            Landslide reported at Nimitz Hill, photo 
            submitted by the public shows debris 
            covering one lane. 


&&

$$

DJD
`,
};

/** Pago Pago, Dec 9 (archived): SST, south latitude. */
export const pagoPagoProduct: CapturedProduct = {
  issuanceTime: '2026-12-09T11:46:00+00:00',
  productText: `
000
NWZS50 NSTU 091146
LSRPPG

Preliminary Local Storm Report
National Weather Service Pago Pago  AS
1245 AM SST Wed Dec 9 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

1240 AM     Rain             Ili'ili                 14.34S 170.74W
12/09/2026  M0.50 Inch       Western            AS   Mesonet

            Rain gauge at Test Unit site in Ili'ili measured around
            half an inch of rainfall during an hour from 11:40 PM to
            12:40 AM.

&&

$$
BB
`,
};

/** Anchorage, Sep 16 (archived): AKDT. */
export const anchorageProduct: CapturedProduct = {
  issuanceTime: '2026-09-16T22:59:00+00:00',
  productText: `
000
NWAK51 PAFC 162259
LSRAFC

Preliminary Local Storm Report
National Weather Service Anchorage AK
259 PM AKDT Wed Sep 16 2026

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

0135 PM     Non-Tstm Wnd Gst Kipnuk                  59.93N 164.03W
09/15/2026  M63 MPH          Bethel             AK   ASOS/AWOS


1205 AM     Non-Tstm Wnd Gst 3 S Saint Paul          57.17N 170.22W
09/15/2026  M62 MPH          Aleutians West     AK   ASOS/AWOS


0740 AM     Non-Tstm Wnd Gst 2 W Bethel              60.78N 161.84W
09/15/2026  M67 MPH          Bethel             AK   ASOS/AWOS

            Bethel ASOS.

&&

$$
`,
};
