(function (root, factory) {
  const isHolidaySeasonActive = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { isHolidaySeasonActive };
  }
  root.FamHolidaySeason = { isHolidaySeasonActive };
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  // February 1, 2027 at 00:00 in Europe/Moscow (UTC+03:00).
  const cutoff = new Date("2027-01-31T21:00:00.000Z");
  return function isHolidaySeasonActive(now = new Date()) {
    return now.getTime() < cutoff.getTime();
  };
});
