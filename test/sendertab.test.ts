import { test } from "node:test";
import assert from "node:assert/strict";
import { senderPlaces, senderTabBody } from "../src/export/sendertab.ts";

test("the Sender tab lists each country's cities from the scraped schools, merged case-blind", () => {
  const places = senderPlaces([
    { country: "China", city: "Beijing" }, { country: "China", city: "wuhan" }, { country: "China", city: "Wuhan" },
    { country: "China", city: "Beijing" }, { country: "China", city: null }, { country: "Japan", city: "" }, { country: null, city: "X" },
  ]);
  assert.deepEqual(places, { China: [["Beijing", 2], ["wuhan", 2]], Japan: [] });
});

test("a school name cannot close the data script tag", () => {
  assert.ok(!senderTabBody({ "</script><b>": [] }).includes("</script><b>"));
});
