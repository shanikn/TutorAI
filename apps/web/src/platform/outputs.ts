/**
 * Pure helpers for listing the outputs a tool already made (shown on the tool's page and in the
 * tools list). No React here, so they can be unit-tested.
 */

/** The saved outputs of one tool, in the order given (the store returns newest first). */
export function toolOutputs<A extends { tool_id: string }>(artifacts: A[], toolId: string): A[] {
  return artifacts.filter((a) => a.tool_id === toolId);
}

/** What an output was made about, from the inputs it was created with (a concept, a focus, an idea). */
export function outputAbout(params: Record<string, unknown>): string {
  return ["concept", "focus", "idea"]
    .map((k) => params[k])
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" · ");
}

/** True for a study plan written by version 0.2.18, whose format this version does not read. */
export const isRemovedPlanFormat = (data: unknown): boolean => (data as { version?: unknown } | null)?.version !== undefined;
