export type { ClientDiagnosticAttributeValue } from "../lib/clientDiagnostics";
import type { ClientDiagnostic } from "../lib/clientDiagnostics";
// No remote telemetry in the offline plugin. The host owns runtime metadata.
export function reportClientDiagnostic(_input: ClientDiagnostic): void {}
export function createClientDiagnosticId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
