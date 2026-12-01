const test = require("node:test");
const assert = require("node:assert/strict");
const { isHolidaySeasonActive } = require("../../holiday-preview/season-policy.js");

test("holiday effects remain available through January 31, 2027", () => {
  assert.equal(isHolidaySeasonActive(new Date(2027, 0, 31, 23, 59, 59, 999)), true);
});

test("holiday effects switch off at local midnight on February 1, 2027", () => {
  assert.equal(isHolidaySeasonActive(new Date(2027, 1, 1, 0, 0, 0, 0)), false);
});

test("holiday effects stay off after the seasonal cutoff", () => {
  assert.equal(isHolidaySeasonActive(new Date(2027, 1, 2, 12, 0, 0, 0)), false);
});
