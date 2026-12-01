(function (root, factory) {
  const isHolidaySeasonActive = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { isHolidaySeasonActive };
  }
  root.FamHolidaySeason = { isHolidaySeasonActive };
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const cutoff = new Date(2027, 1, 1, 0, 0, 0, 0);
  return function isHolidaySeasonActive(now = new Date()) {
    return now.getTime() < cutoff.getTime();
  };
});
