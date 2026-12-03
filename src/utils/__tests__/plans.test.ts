/**
 * @jest-environment node
 */
import { isCurrentPlan, plans } from "src/utils/plans";

const current = (userPlan: string | null) =>
    plans
        .filter((p) => isCurrentPlan(userPlan, p.plan_name))
        .map((p) => p.name);

describe("isCurrentPlan (pricing page)", () => {
    it("marks only Premium for a growth user", () => {
        expect(current("growth")).toEqual(["Premium"]);
    });

    it("ignores the billing period suffix", () => {
        expect(current("growth_month")).toEqual(["Premium"]);
        expect(current("lite_year")).toEqual(["Starter"]);
    });

    it("marks nothing for plans not on the page or no plan", () => {
        expect(current("scale")).toEqual([]);
        expect(current("trial")).toEqual([]);
        expect(current(null)).toEqual([]);
    });
});
