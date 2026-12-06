# Data source

NASA Exoplanet Archive, Planetary Systems Composite Parameters table (pscomppars): one row per confirmed planet.

- Query (TAP, free, no key, no account): https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=select%20pl_name%2Chostname%2Cdisc_year%2Cdisc_pubdate%2Cdiscoverymethod%2Cdisc_facility%20from%20pscomppars%20order%20by%20disc_pubdate&format=csv
- Retrieved: 2026-12-06T13:33:41Z (18:33 PKT, Dec 6, 2026); the archive home page showed "6,476 Confirmed Planets 12/03/2026" the same day
- Rows: 6,476 confirmed planets
- Columns used: disc_pubdate (discovery publication date, YYYY-MM), discoverymethod, disc_facility
- Archive: https://exoplanetarchive.ipac.caltech.edu/ (operated by the California Institute of Technology under contract with NASA, Exoplanet Exploration Program)
- Acknowledgement requested by the archive: "This research has made use of the NASA Exoplanet Archive, which is operated by the California Institute of Technology, under contract with the National Aeronautics and Space Administration under the Exoplanet Exploration Program."

This example keeps three columns of that query (pl_name, disc_pubdate, discoverymethod) to stay small.
