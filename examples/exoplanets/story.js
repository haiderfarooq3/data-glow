// Planets found around other stars: the playhead follows the narration through the NASA Exoplanet Archive data.
// track(when, date, { cut }): when = seconds or 'line', 'line:word', 'line:end' (+/- seconds); date = 'YYYY-MM', 'start' or 'end'.
const { track, note } = window.DG;

track(0, 'end');                            // the hook shows the whole chart and today's total
track('first', '1992-01', { cut: true });   // ...then cuts back to 1992 on "In 1992"
track('pulsar', '1992-01');
track('pulsar:end', '1994-12');
track('peg:1995', '1995-01');
track('peg:51', '1995-11');                 // 51 Pegasi b lands on "51"
track('slow', '1995-12');
track('slow:end', '2005-12');
track('kepler:end', '2013-12');
track('feb:715-0.15', '2014-02');
track('feb:planets', '2014-03');            // Kepler's 2014 batch: the line jumps on "715 new planets"
track('may:1,284-0.25', '2016-04');
track('may:more+0.1', '2016-05');           // Kepler's 2016 batch
track('tess:end', '2021-12');
track('caveat:checked', '2026-12');         // the end of the data, then the final number holds

note('payoff', '4,801 by dimming, 1,206 by wobble, 99 by picture', { date: 'Found by' });
