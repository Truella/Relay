import type { JsonObject } from "@relay/core";
import { NSDEPLOY_REVISION } from "./receipt.js";

interface CoordinatorOptions {
  runtimeRevision: string;
  router: string;
  model: string;
  key: string;
}

interface CoordinatorEngine {
  loadTop(): Promise<unknown>;
  top: { llm: { mock: boolean; baseUrl: string } };
  runTurn(message: string): Promise<{ text: string }>;
}

export async function runNsDeployCoordinator(
  task: JsonObject,
  options: CoordinatorOptions,
): Promise<string> {
  if (options.runtimeRevision !== NSDEPLOY_REVISION)
    throw new Error("Unsupported nsDeploy revision");
  const moduleUrl = new URL("/runtime/engine.js", location.origin).href;
  const { Engine } = (await import(/* @vite-ignore */ moduleUrl)) as {
    Engine: new (options: {
      originUrl: string;
      byokKey: string;
      modelOverride: string;
    }) => CoordinatorEngine;
  };
  const engine = new Engine({
    originUrl: location.origin,
    byokKey: options.key,
    modelOverride: options.model,
  });
  await engine.loadTop();
  if (engine.top.llm.mock || engine.top.llm.baseUrl !== options.router)
    throw new Error("Unexpected coordinator model route");
  return (await engine.runTurn(JSON.stringify(task))).text;
}
