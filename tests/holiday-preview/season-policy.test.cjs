const test = require("node:test");
const assert = require("node:assert/strict");
const { isHolidaySeasonActive } = require("../../holiday-preview/season-policy.js");

test("holiday effects remain available through January 31, 2027", () => {
  assert.equal(isHolidaySeasonActive(new Date("2027-01-31T20:59:59.999Z")), true);
});

test("holiday effects switch off at midnight February 1, 2027 Moscow time", () => {
  assert.equal(isHolidaySeasonActive(new Date("2027-01-31T20:59:59.999Z")), true);
  assert.equal(isHolidaySeasonActive(new Date("2027-01-31T21:00:00.000Z")), false);
});

test("holiday effects stay off after the seasonal cutoff", () => {
  assert.equal(isHolidaySeasonActive(new Date("2027-02-01T00:00:00.000Z")), false);
});
