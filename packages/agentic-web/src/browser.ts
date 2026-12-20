import type {
  Adapter,
  ApprovalReference,
  JsonObject,
  Outcome,
} from "@relay/core";
import { interpretActionResult, NSDEPLOY_REVISION } from "./receipt.js";

type BusinessOutcome = Extract<
  Outcome,
  { status: "succeeded" | "failed" | "unknown" }
>;
type Effect = "read" | "write" | "irreversible";

export interface RuntimeCapability {
  action: string;
  effect: Effect;
  decode(
    value: unknown,
    correlation: {
      requestId: string;
      providerRequestId: string;
      purpose: "dispatch" | "compensation";
    },
  ): BusinessOutcome;
}

interface Provider {
  origin: string;
  network: string;
  capabilities: readonly RuntimeCapability[];
  /** Fixed provider transport fields, such as a synthetic session namespace. */
  actionContext?: JsonObject;
}

interface Scope {
  base: string;
  network: string;
}
interface ReviewItem {
  action: string;
  description: string;
  origin: string;
  effect: Effect;
  arguments: JsonObject;
}
interface RuntimeRegistry {
  catalog(scope: Scope): { name: string; ref: string; effect: Effect }[];
  prepare(component: {
    kind: "action";
    action: string;
    arguments: JsonObject;
  }): unknown;
  execute(
    plan: unknown,
    confirm: (items: ReviewItem[]) => Promise<boolean>,
    invocationId: string,
  ): Promise<unknown>;
}

interface Options {
  /** The host serves the checked-out, pinned runtime files on its own origin. */
  runtimeRevision: string;
  runtimePath?: string;
  providers: readonly Provider[];
  /** Obtain the host runtime's consent before the first provider contact. */
  authorizeOrigin(origin: string): Promise<boolean>;
}

export async function createNsDeployAdapter(
  options: Options,
): Promise<Adapter> {
  if (options.runtimeRevision !== NSDEPLOY_REVISION)
    throw new Error("Unsupported nsDeploy revision");
  const base = new URL(options.runtimePath ?? "/runtime/", location.origin);
  if (
    base.origin !== location.origin ||
    !base.pathname.endsWith("/") ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      "The pinned runtime must be served from a same-origin directory",
    );
  }
  const providers = new Map(
    options.providers.map((provider) => {
      const origin = new URL(provider.origin);
      if (
        origin.origin !== provider.origin ||
        !["http:", "https:"].includes(origin.protocol)
      ) {
        throw new Error("Expected an exact provider origin");
      }
      const capabilities = new Map(
        provider.capabilities.map((entry) => [entry.action, { ...entry }]),
      );
      if (capabilities.size !== provider.capabilities.length)
        throw new Error("Duplicate provider capability");
      return [
        provider.origin,
        {
          network: provider.network,
          capabilities,
          context: structuredClone(provider.actionContext ?? {}),
        },
      ] as const;
    }),
  );
  if (providers.size !== options.providers.length)
    throw new Error("Duplicate provider origin");

  const actionsUrl = new URL("actions.js", base).href;
  const transportUrl = new URL("action-transport.js", base).href;
  const [{ ActionRegistry }, { registerRemoteActions, reviewActions }] =
    await Promise.all([
      import(/* @vite-ignore */ actionsUrl) as Promise<{
        ActionRegistry: new () => RuntimeRegistry;
      }>,
      import(/* @vite-ignore */ transportUrl) as Promise<{
        registerRemoteActions(
          registry: RuntimeRegistry,
          scope: Scope,
          manifest: unknown,
        ): Promise<void>;
        reviewActions(items: ReviewItem[]): Promise<boolean>;
      }>,
    ]);

  const registry = new ActionRegistry();
  const discovered = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  async function perform(
    origin: string,
    action: string,
    mode: "dispatch" | "read" | "write",
    input: JsonObject,
    invocationId: string,
    originalRequestId: string,
    approval?: ApprovalReference,
    revision?: number,
    purpose: "dispatch" | "compensation" = "dispatch",
  ): Promise<Outcome> {
    const provider = providers.get(origin);
    const capability = provider?.capabilities.get(action);
    if (
      !provider ||
      !capability ||
      (mode !== "dispatch" &&
        (capability.effect === "read") !== (mode === "read"))
    ) {
      return {
        status: "denied",
        reason: "Capability is not configured for this operation",
      };
    }

    const approvalCurrent = () =>
      !approval ||
      (approval.providerOrigin === origin &&
        approval.action === action &&
        approval.revision === revision &&
        Date.parse(approval.expiresAt) > Date.now());
    if (!approvalCurrent())
      return { status: "denied", reason: "Approval scope is stale" };

    const scope = { base: origin, network: provider.network };
    if (!discovered.has(origin)) {
      if (!(await options.authorizeOrigin(origin)))
        return { status: "denied", reason: "Provider contact declined" };
      const response = await fetch(new URL("/agent-manifest.json", origin), {
        credentials: "omit",
        redirect: "error",
      });
      if (!response.ok)
        return { status: "unknown", reason: "Provider registry unavailable" };
      const manifest: unknown = await response.json();
      if (
        !manifest ||
        typeof manifest !== "object" ||
        !("actions" in manifest)
      ) {
        return { status: "denied", reason: "Provider actions are unavailable" };
      }
      await registerRemoteActions(registry, scope, manifest);
      discovered.add(origin);
    }

    const entry = registry.catalog(scope).find(({ name }) => name === action);
    if (!entry || entry.effect !== capability.effect) {
      return {
        status: "denied",
        reason: "Published action does not match its configured effect",
      };
    }
    if (
      Object.keys(provider.context).some((key) => Object.hasOwn(input, key))
    ) {
      return {
        status: "denied",
        reason: "Action input conflicts with its configured context",
      };
    }
    const plan = registry.prepare({
      kind: "action",
      action: entry.ref,
      arguments: { ...input, ...provider.context },
    });
    const receipts = await registry.execute(
      plan,
      async (items) =>
        approvalCurrent() && (await reviewActions(items)) && approvalCurrent(),
      invocationId,
    );
    const expected = { actionRef: entry.ref, requestId: invocationId + ":0" };
    const outcome = interpretActionResult(receipts, expected, (value) => {
      const decoded = capability.decode(value, {
        requestId: originalRequestId,
        providerRequestId: originalRequestId + ":0",
        purpose,
      });
      if (decoded.status !== "succeeded") return decoded;
      if (decoded.receipt.requestId !== originalRequestId) {
        return {
          status: "unknown",
          reason: "Provider receipt did not match the original request",
        };
      }
      // Registry receipt correlation checks the outer invocation. A read's
      // business receipt identifies the original write instead.
      return {
        ...decoded,
        receipt: { ...decoded.receipt, requestId: expected.requestId },
      };
    });
    return outcome.status === "succeeded"
      ? {
          ...outcome,
          receipt: { ...outcome.receipt, requestId: originalRequestId },
        }
      : outcome;
  }

  function invoke(...args: Parameters<typeof perform>): Promise<Outcome> {
    const result = queue
      .then(() => perform(...args))
      .catch(
        (): Outcome => ({
          status: "unknown",
          reason: "Runtime could not return a verified result",
        }),
      );
    queue = result;
    return result;
  }

  return {
    dispatch: (request) =>
      invoke(
        request.providerOrigin,
        request.action,
        "dispatch",
        request.input,
        request.requestId,
        request.requestId,
        request.approval,
        request.revision,
      ),
    verify: (request) =>
      invoke(
        request.providerOrigin,
        request.action,
        "read",
        { [request.lookupField]: request.originalRequestId + ":0" },
        crypto.randomUUID(),
        request.originalRequestId,
        undefined,
        undefined,
        request.purpose,
      ),
    compensate: (request) =>
      invoke(
        request.providerOrigin,
        request.action,
        "write",
        request.input,
        request.requestId,
        request.requestId,
        request.approval,
        request.revision,
        "compensation",
      ),
  };
}
