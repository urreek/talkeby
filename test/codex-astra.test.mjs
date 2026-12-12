import assert from "node:assert/strict";
import test from "node:test";
import { listProviderCatalog } from "../src/providers/catalog.mjs";
import { resolveProviderReasoningEffort } from "../src/services/provider-reasoning.mjs";

test("Codex offers GPT-6.3 Astra and its effort levels without discovery", () => {
  const providerCatalog = listProviderCatalog();
  const codex = providerCatalog.find((provider) => provider.id === "codex");
  const modelName = "gpt-6.3-astra";
  const astra = codex.models.find((model) => model.value === modelName);
  assert.ok(astra);
  const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
  assert.deepEqual(astra.reasoningEfforts.map(({ value }) => value), levels);
  for (const currentEffort of levels) {
    const input = { providerCatalog, providerId: codex.id, modelName, currentEffort };
    assert.equal(resolveProviderReasoningEffort(input), currentEffort);
  }
});
