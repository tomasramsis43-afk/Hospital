/**
 * The hospital's business day runs on Cairo time, whatever the clock of the server or of the
 * database session (Render and Neon run in UTC). Finding F-TZ-01 of the forensic audit.
 */
const BUSINESS_TIME_ZONE = 'Africa/Cairo';

/** Today's date in Cairo, as YYYY-MM-DD. */
function businessToday(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: BUSINESS_TIME_ZONE });
}

module.exports = { BUSINESS_TIME_ZONE, businessToday };
