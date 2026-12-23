/** A branching five-step agent with no calls to other agents. */
import { defineAgent, defineStep, goto, terminate } from "@sapiom/agent";

const intake = defineStep({
  name: "intake",
  next: ["classify"],
  async run(input) {
    return goto("classify", { order: input, receivedAt: new Date().toISOString() });
  },
});

const classify = defineStep({
  name: "classify",
  next: ["route"],
  async run(input: { order: { category?: string } }) {
    const category = input.order.category ?? "general";
    return goto("route", { ...input, category });
  },
});

const route = defineStep({
  name: "route",
  next: ["auto_resolve", "escalate"],
  async run(input: { category: string }) {
    const needsHuman = input.category === "billing_dispute";
    return goto(needsHuman ? "escalate" : "auto_resolve", input);
  },
});

const auto_resolve = defineStep({
  name: "auto_resolve",
  next: [],
  terminal: true,
  async run(input: { category: string }) {
    return terminate({ resolved: true, category: input.category });
  },
});

const escalate = defineStep({
  name: "escalate",
  next: [],
  terminal: true,
  async run() {
    return terminate({ resolved: false, escalated: true });
  },
});

export const agent = defineAgent({
  name: "order-triage",
  entry: "intake",
  steps: { intake, classify, route, auto_resolve, escalate },
});
